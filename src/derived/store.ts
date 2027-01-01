import { AsyncLocalStorage } from "node:async_hooks";
import type { IndexEntry, OwnCellRead, RecalledBody, SaihmPort, ShareRecipient, ShareScope } from "../saihm_client/types.js";
import type { ErasureListener } from "../erasure/bus.js";
import { verifyStandingAnswer, type EvidenceRef, type FingerprintLookup, type StandingVerdict } from "../standing/standing_answers.js";
import { contentFingerprint } from "../standing/content_fingerprint.js";
import { encodeDerivedCell, isDerivedLabel, parseDerivedCell, type DerivedItem, type DerivedKind, type DerivedOwnership } from "./codec.js";
import { FileMintedLedger, InMemoryMintedLedger, LOST, lostAtSaihm, NOT_HELD, onlyMissed, type DestructionAttestation, type DeveloperErase, type ForgottenByRule, type FoundGone, type LastAnswer, type MintedLedger, type MintedRecord } from "./ledger.js";
import { BRAKE_ORIGINALS, BRAKE_WINDOW_MS, refusedBySaihm, rowEffect, rowReason, ruleRow, type ByIdSays, type ListSays, type Row } from "./erase_rule.js";
import { assertWriteAllowed, type ResolvedPolicy } from "../policy/store_policy.js";

export interface CommitInput {
  readonly kind: DerivedKind;
  readonly label: string;
  readonly text: string;
  readonly sources: readonly string[];
  readonly nowEpoch: number;
  readonly supersedesDerived?: readonly string[];
  readonly threads?: readonly string[];
  readonly retire?: boolean;
  readonly versions?: Readonly<Record<string, string>>;
}

export interface CommitReceipt {
  readonly cellId: string;
  readonly item: DerivedItem;
  readonly shared?: boolean;
  readonly shareError?: string;
}

export interface CascadeReport {
  readonly erased: string;
  readonly forgotten: readonly string[];
  readonly refused: readonly { readonly cellId: string; readonly reason: string }[];
  readonly failed: readonly { readonly cellId: string; readonly error: string }[];
  readonly notAttested: readonly string[];
  readonly because?: Readonly<Record<string, string>>;
  readonly meanwhile?: readonly string[];
  readonly notHeld?: readonly string[];
}

export interface AttestationRetryReport {
  readonly attested: readonly string[];
  readonly pending: readonly { readonly cellId: string; readonly reason: string }[];
  readonly notFound: readonly string[];
  readonly failed: readonly { readonly cellId: string; readonly error: string }[];
  readonly refused: readonly { readonly cellId: string; readonly reason: string }[];
}

export interface SaihmDerivedStoreOptions {
  readonly issuer: string;
  readonly fingerprintOf: FingerprintLookup;
  readonly organization?: { readonly recipient: ShareRecipient; readonly scope?: ShareScope };
  readonly onCascade?: (report: CascadeReport) => void;
  readonly policy?: () => ResolvedPolicy;
}

export class SaihmDerivedStore {
  private readonly issuer: string;
  private readonly fingerprintOf: FingerprintLookup;
  private readonly org: SaihmDerivedStoreOptions["organization"];
  private readonly onCascadeObs: ((r: CascadeReport) => void) | undefined;
  private readonly policyOf: (() => ResolvedPolicy) | undefined;
  lastCascade: CascadeReport | undefined;
  lastRetry: AttestationRetryReport | undefined;
  private retryChain: Promise<unknown> = Promise.resolve();
  private readonly erasing = new Map<string, { readonly since: number; readonly ended: Promise<void> }>();
  private readonly erasedAt = new Map<string, number>();

  constructor(
    readonly port: SaihmPort,
    private readonly ledger: MintedLedger,
    opts: SaihmDerivedStoreOptions,
  ) {
    if (!/^[0-9a-f]{64}$/.test(opts.issuer)) throw new Error("SaihmDerivedStore: issuer must be a 64-hex agentIdHash");
    this.issuer = opts.issuer;
    this.fingerprintOf = opts.fingerprintOf;
    this.org = opts.organization;
    this.onCascadeObs = opts.onCascade;
    this.policyOf = opts.policy;
    this.ledger = stepLedger(oneCallAtATime(ledger));
  }

  async load(): Promise<void> {
    await this.ledger.all();
  }
  get ledgerSetAside(): MintedLedger["setAside"] {
    return this.ledger.setAside;
  }

  async commit(input: CommitInput): Promise<CommitReceipt> {
    if (this.policyOf !== undefined) assertWriteAllowed(this.policyOf(), this.org !== undefined ? "central" : "saihm", "commit");
    if (input.sources.length === 0) throw new Error("commit refused: no original named — an erasure could never reach what is built from it");
    const index = await this.port.readIndex();
    const live = new Map(index.filter((e) => !e.forgotten).map((e) => [e.cellId, e]));
    const sources: EvidenceRef[] = [];
    for (const cellId of input.sources) {
      const minted = await this.ledger.get(cellId);
      if (minted !== undefined && minted.forgotten !== undefined) throw new Error(`commit refused: source ${cellId.slice(0, 12)}… is a derived cell that has been erased`);
      if (this.hiddenNow.has(cellId) || (minted !== undefined && (minted.sources.some((src) => src.order !== undefined) || (await this.verify(cellId))?.status === "stale"))) {
        throw new Error(`commit refused: source ${cellId.slice(0, 12)}… is a summary SHM hides — nothing new is built from it`);
      }
      if (!live.has(cellId)) throw new Error(`commit refused: source ${cellId.slice(0, 12)}… is not a live cell in this port's index`);
      let fp: string | undefined;
      try {
        fp = this.fingerprintOf(cellId);
      } catch {
        fp = undefined;
      }
      if (fp === undefined) throw new Error(`commit refused: source ${cellId.slice(0, 12)}… cannot be fingerprinted now — an item that cannot be verified later must not be minted`);
      let version: string | undefined;
      if (this.port.recallOwn !== undefined) {
        const a = await this.readOwn(cellId, COMMIT_READ_MS);
        if (a.found === null) throw new Error(`commit refused: SAIHM does not show source ${cellId.slice(0, 12)}… as a memory of this account — it could not vouch for it`);
        const said = input.versions?.[cellId];
        if (said !== undefined && said !== a.found.commitment) throw new Error(`commit refused: source ${cellId.slice(0, 12)}… has a newer text in SAIHM than the one the code read`);
        if (said === undefined && this.sameText(fp, a.found.plaintext, live.get(cellId)!.label) === false) throw new Error(`commit refused: source ${cellId.slice(0, 12)}… has another text in SAIHM than the one SHM holds`);
        version = a.found.commitment;
      }
      sources.push({ cellId, fingerprint: fp, ...(version !== undefined ? { version } : {}) });
    }
    const ownership: DerivedOwnership = this.org !== undefined ? "org-shared" : "agent";
    const item: DerivedItem = {
      kind: input.kind,
      issuer: this.issuer,
      sources,
      derivedAtEpoch: input.nowEpoch,
      ownership,
      ...(input.supersedesDerived !== undefined ? { supersedesDerived: input.supersedesDerived } : {}),
      ...(input.threads !== undefined ? { threads: input.threads } : {}),
      ...(input.retire === true && sources.length > 0 ? { retires: sources.map((s) => s.cellId) } : {}),
      label: input.label,
      text: input.text,
    };
    const content = encodeDerivedCell(item);
    const receipt = await this.port.remember(content);
    const rec: MintedRecord = {
      ...(input.threads !== undefined && input.threads.length > 0 ? { threads: input.threads } : {}),
      cellId: receipt.cellId, kind: item.kind, sources, derivedAtEpoch: input.nowEpoch, ownership,
      ...(item.retires !== undefined ? { retires: item.retires } : {}),
      ...(this.ledger.setJudged !== undefined && sources.every((s) => s.version !== undefined) ? { judged: { effect: "serve" as const, at: new Date().toISOString() } } : {}),
    };
    this.committed.add(rec.cellId);
    await this.ledger.add(rec);
    if (this.org === undefined) return { cellId: receipt.cellId, item };
    const shared = await this.shareToOrg(receipt.cellId);
    return { cellId: receipt.cellId, item, shared: shared.ok, ...(shared.ok ? {} : { shareError: shared.error }) };
  }

  async shareToOrg(cellId: string): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.org === undefined) return { ok: false, error: "no organization recipient configured" };
    const rec = await this.ledger.get(cellId);
    if (rec === undefined) return { ok: false, error: "not an own-minted cell" };
    try {
      await this.port.share(cellId, this.org.recipient, this.org.scope ?? "read");
      await this.ledger.setShareError(cellId, undefined);
      return { ok: true };
    } catch (e) {
      const error = (e as Error).message;
      await this.ledger.setShareError(cellId, error);
      return { ok: false, error };
    }
  }

  async verify(cellId: string, fingerprintOf: FingerprintLookup = this.fingerprintOf): Promise<StandingVerdict | undefined> {
    const rec = await this.ledger.get(cellId);
    if (rec === undefined) return undefined;
    if (rec.erase !== undefined || this.ordered.has(cellId)) return { status: "stale", changed: [], unresolved: [] };
    const vouched = this.unprintedNow.get(cellId);
    const lookup: FingerprintLookup =
      vouched === undefined
        ? fingerprintOf
        : (id) => {
            let fp: string | undefined;
            try {
              fp = fingerprintOf(id);
            } catch {
              fp = undefined;
            }
            return fp ?? (vouched.has(id) ? rec.sources.find((src) => src.cellId === id)?.fingerprint : undefined);
          };
    return verifyStandingAnswer({ question: "", answer: "", evidence: rec.sources, writtenAtEpoch: rec.derivedAtEpoch }, lookup);
  }

  async read(cellId: string): Promise<DerivedItem | undefined> {
    const entry = (await this.port.readIndex()).find((e) => e.cellId === cellId && !e.forgotten);
    if (entry === undefined) return undefined;
    const label = headOf(entry.label, LABEL_QUERY_UNITS);
    const bodies = await (this.port.recallOf !== undefined ? this.port.recallOf(cellId, label) : this.port.recallByQuery(label));
    const body = bodies.find((b) => b.cellId === cellId);
    return body === undefined ? undefined : parseDerivedCell(body.plaintext);
  }

  readonly onSourceErased: ErasureListener = async (erased: string): Promise<void> => {
    await this.cascade(erased);
  };

  readonly cascade = async (erased: string, why = ORDERED, at = this.orderTime()): Promise<CascadeReport> => {
    await this.recordOrders([erased], `${why} (${at})`);
    const report = await this.settle([erased], erased);
    this.lastCascade = report;
    try {
      this.onCascadeObs?.(report);
    } catch {
    }
    if (report.failed.length > 0) {
      throw Object.assign(
        new AggregateError(
          report.failed.map((f) => new Error(`${f.cellId.slice(0, 12)}…: ${f.error}`)),
          `derived cascade from ${erased.slice(0, 12)}…: ${report.failed.length} forget(s) FAILED — erasure duty not discharged`,
        ),
        { report },
      );
    }
    return report;
  };

  async erase(cellId: string, why = `${ANSWERED}erase`): Promise<CascadeReport> {
    const missed = await this.answerable(cellId, "erase");
    const report = await this.eraseAnswered(cellId, why);
    if (report.failed.length > 0) throw new AggregateError(report.failed.map((f) => new Error(`${f.cellId.slice(0, 12)}…: ${f.error}`)), `erase ${cellId.slice(0, 12)}…: ${report.failed.length} forget(s) FAILED`);
    return withMissed(withMeanwhile(report), missed);
  }

  private async answerable(cellId: string, call: string): Promise<string | undefined> {
    const rec = await this.ledger.get(cellId);
    if (rec === undefined || (rec.forgotten !== undefined && !onlyMissed(rec))) throw new Error(`${call} refused: ${cellId.slice(0, 12)}… is not an open summary of this store`);
    return rec.forgotten !== undefined ? cellId : undefined;
  }

  async rebuilt(cellId: string, input: CommitInput): Promise<CommitReceipt & { readonly erased: CascadeReport }> {
    const missed = await this.answerable(cellId, "rebuilt");
    const replaced = withBuiltFrom(await this.list(), [cellId]);
    const from = input.sources.find((id) => replaced.has(id));
    if (from !== undefined) throw new Error(`rebuilt refused: the new summary is built from ${from.slice(0, 12)}…, which the rebuilt summary's erasure erases`);
    const receipt = await this.commit(input);
    const why = `${ANSWERED}rebuilt as ${receipt.cellId}`;
    const erased = await this.eraseAnswered(cellId, why);
    return { ...receipt, erased: withMissed(withMeanwhile(erased), missed) };
  }

  async deleteRecords(cellIds?: readonly string[]): Promise<{ readonly deleted: readonly string[]; readonly kept: readonly { readonly cellId: string; readonly reason: string }[] }> {
    if (this.ledger.deleteForgotten === undefined) throw new Error("deleteRecords: this ledger cannot delete records (no deleteForgotten)");
    const all = await this.ledger.all();
    const byId = new Map(all.map((r) => [r.cellId, r]));
    const cited = new Set(all.filter((r) => r.forgotten === undefined).flatMap((r) => r.sources.map((src) => src.cellId)));
    const since = Date.now() - BRAKE_WINDOW_MS;
    const deleted: string[] = [];
    const listed = await this.port.readIndex().then((ix) => new Set(ix.filter((e) => !e.forgotten).map((e) => e.cellId)), (e: unknown) => (e as Error).message);
    const kept: { cellId: string; reason: string }[] = [];
    for (const id of cellIds ?? all.filter((r) => r.forgotten !== undefined).map((r) => r.cellId)) {
      const r = byId.get(id);
      const at = r?.forgotten?.at === undefined ? NaN : Date.parse(r.forgotten.at);
      if (r === undefined) kept.push({ cellId: id, reason: "no record of this store" });
      else if (r.forgotten === undefined) kept.push({ cellId: id, reason: "an open summary: its record is its erasure duty" });
      else if (r.attestation?.state === "pending") kept.push({ cellId: id, reason: "SAIHM has not attested its destruction yet: retried" });
      else if (typeof listed === "string") kept.push({ cellId: id, reason: `SAIHM may still hold it: its index could not be read (${listed})` });
      else if (listed.has(id)) kept.push({ cellId: id, reason: "SAIHM's index still lists it" });
      else if (cited.has(id)) kept.push({ cellId: id, reason: "an open summary is built from it" });
      else if (onlyMissed(r) && Date.parse(this.orderOn(r)?.at ?? "") > since) kept.push({ cellId: id, reason: "ordered erased less than 24 hours ago, while SAIHM did not show it: should SAIHM show it again, the order holds by this record" });
      else if (this.found.has(id)) kept.push({ cellId: id, reason: "SAIHM lost it less than 24 hours ago, or its loss is still asked about: the brake counts it" });
      else if ((r.forgotten?.rule?.row === 4 && !(at <= since)) || r.sources.some((src) => Date.parse(row4Noted(src.order) ?? "") > since)) kept.push({ cellId: id, reason: "erased by row 4 less than 24 hours ago: the brake counts it" });
      else deleted.push(id);
    }
    if (deleted.length > 0) await this.ledger.deleteForgotten(deleted);
    return { deleted, kept };
  }

  private async eraseAnswered(cellId: string, why: string): Promise<CascadeReport> {
    const since = performance.now();
    const reached = withBuiltFrom(await this.list().catch((): MintedRecord[] => []), [cellId]);
    await this.recordAnswer(cellId, why);
    for (const id of reached) this.ordered.add(id);
    this.tell([...reached], false);
    const report = await this.eraseReachable([cellId], new Map([[cellId, { why, rule: undefined }]]), cellId, false);
    for (const id of [...report.forgotten, ...(report.meanwhile ?? []), ...report.refused.map((r) => r.cellId), ...report.failed.map((f) => f.cellId)]) reached.delete(id);
    const byCheck: string[] = [];
    for (const id of reached) {
      const other = this.erasing.get(id);
      if (other !== undefined) await endedWithin(other.ended, FORGET_SHARED_MS);
      if ((this.erasedAt.get(id) ?? -Infinity) >= since) byCheck.push(id);
    }
    const told: CascadeReport = byCheck.length > 0 ? { ...report, meanwhile: [...(report.meanwhile ?? []), ...byCheck] } : report;
    this.tell(withMeanwhile(told).forgotten, true);
    this.publishReport(told);
    return told;
  }

  private tell(cellIds: readonly string[], erased: boolean): void {
    for (const told of this.orderWatchers) {
      try {
        told(cellIds, erased);
      } catch {
      }
    }
  }

  private async recordAnswer(cellId: string, because: string): Promise<void> {
    const answer: DeveloperErase = { because, at: new Date().toISOString() };
    await this.ledger.setErase?.(cellId, answer);
    this.answers.set(cellId, answer);
  }

  watchOrders(watcher: (cellIds: readonly string[], erased: boolean) => void): () => void {
    this.orderWatchers.add(watcher);
    return () => void this.orderWatchers.delete(watcher);
  }

  private orderOn(was: MintedRecord): DeveloperErase | undefined {
    const kept = was.erase ?? this.answers.get(was.cellId);
    if (kept !== undefined || was.forgotten?.because?.startsWith(ANSWERED) !== true) return kept;
    return { because: was.forgotten.because.split(/; (?:erased in SAIHM|SAIHM no longer held it|SHM asked SAIHM) /)[0]!, at: was.forgotten.at ?? new Date().toISOString() };
  }

  get hidden(): ReadonlyMap<string, string> {
    return this.hiddenNow;
  }

  async isHidden(cellId: string): Promise<boolean> {
    const byId = new Map((await this.ledger.all()).map((r) => [r.cellId, r] as const));
    const met = new Set<string>();
    const against = (id: string): boolean => {
      if (this.hiddenNow.has(id) || this.ordered.has(id)) return true;
      const r = byId.get(id);
      if (r === undefined || met.has(id)) return false;
      met.add(id);
      return r.forgotten !== undefined || r.erase !== undefined || r.judged?.effect === "hide" || r.sources.some((src) => src.order !== undefined || this.orders.has(src.cellId) || this.given.has(src.cellId) || this.found.has(src.cellId) || against(src.cellId));
    };
    return against(cellId);
  }

  foundByMark(index: readonly IndexEntry[]): string[] {
    return this.markedOwn(index).map((e) => e.cellId);
  }

  private get sameAgent(): boolean {
    return this.port.agentIdHash === undefined || this.port.agentIdHash === this.issuer;
  }

  private markedOwn(index: readonly IndexEntry[]): IndexEntry[] {
    const marked = index.filter((e) => !e.forgotten && isDerivedLabel(e.label) && this.notOurs.get(e.cellId) !== versionShown(e));
    return this.sameAgent ? [...new Map(marked.map((e) => [e.cellId, e])).values()] : [];
  }

  async ruleCheck(input: RuleCheckInput): Promise<RuleCheckResult> {
    this.checks++;
    const entry = new Map(input.index.map((e) => [e.cellId, e]));
    const isLive = (id: string): boolean => entry.get(id)?.forgotten === false;
    const asks = this.port.recallOwn !== undefined;
    const sameAgent = this.sameAgent;
    const listing = this.port.listVersionsPage !== undefined;
    const canVouch = asks && listing && sameAgent;
    const L = input.listing;
    const readAt = input.readAt ?? performance.now();
    const seen: string[] = [];
    const { unread, found: joined, everyRead, stillHeld } = sameAgent ? await this.adopt(input.index, input.until, L, seen, readAt) : { unread: new Map<string, string>(), found: [], everyRead: false, stillHeld: [] };
    const recordsAt = performance.now();
    const all = await this.placeLooseOrders(await this.ledger.all(), everyRead);
    const recs = parentsFirst([...all.filter((r) => r.forgotten === undefined), ...lostBelow(all)]);
    const kept = new Set(all.map((r) => r.cellId));
    for (const id of joined) if (!kept.has(id)) unread.set(id, "found by its mark, and this store's ledger did not keep its record: hidden, tried again at the next check");
    const told = new Map(this.orders);
    const closedNow = new Set(all.filter((r) => r.forgotten !== undefined).map((r) => r.cellId));
    const erasedByShm = new Set(all.filter((r) => r.forgotten !== undefined && !lostAtSaihm(r)).map((r) => r.cellId));
    const listSays = (src: EvidenceRef): ListSays => {
      if (!listing || !L.complete) return L.refused ? "refuses" : "incomplete";
      const c = L.commitment(src.cellId);
      if (c === undefined) return "omits";
      if (src.version === undefined) return "incomplete";
      return c === src.version ? "names-same" : "names-other";
    };
    const namedUnversioned = (src: EvidenceRef): boolean => src.version === undefined && listing && L.complete && L.commitment(src.cellId) !== undefined;
    const given = (order: string | undefined): string | undefined => (row4Noted(order) === undefined ? order : undefined);
    const since = (id: string): string | undefined => {
      const g = this.given.get(id);
      return g === undefined || (g.recorded ?? Infinity) < recordsAt ? undefined : g.why;
    };
    const orderOf = (src: EvidenceRef): string | undefined =>
      given(src.order) ?? given(told.get(src.cellId)) ?? since(src.cellId) ?? (entry.get(src.cellId)?.forgotten === true ? "an order: a forgotten entry in the index" : erasedByShm.has(src.cellId) ? "built from a summary SHM erased" : undefined);
    const omits = (src: EvidenceRef): boolean => canVouch && src.version !== undefined && L.leavesOut !== true && listSays(src) === "omits" && orderOf(src) === undefined;
    const omitted = new Set<string>(), ordered = new Set<string>();
    const turn = (id: string): number => this.askedAt.get(id) ?? -1;
    const byTurn = (a: string, b: string): number => turn(a) - turn(b);
    const toAsk = new Set<string>();
    for (const r of recs) {
      for (const src of r.sources) {
        const ls = listSays(src);
        if (omits(src)) omitted.add(src.cellId);
        if (orderOf(src) !== undefined) ordered.add(src.cellId);
        if (ls === "names-same") continue;
        if (asks && (orderOf(src) !== undefined || this.found.has(src.cellId) || row4Noted(src.order) !== undefined || (canVouch && (src.version !== undefined || namedUnversioned(src))))) toAsk.add(src.cellId);
      }
    }
    const controlOf = new Map<string, string>();
    for (const r of omitted.size === 0 ? [] : recs) {
      if (L.commitment(r.cellId) === undefined) continue;
      for (const { cellId } of r.sources) {
        const other = controlOf.get(cellId);
        if (omitted.has(cellId) && (other === undefined || byTurn(r.cellId, other) < 0)) controlOf.set(cellId, r.cellId);
      }
    }
    const witnessed = canVouch && L.complete && (recs.some((r) => L.commitment(r.cellId) !== undefined) || recs.some((r) => r.sources.some((src) => src.version !== undefined && L.commitment(src.cellId) === src.version)));
    const selfGone = witnessed ? recs.filter((r) => r.forgotten === undefined && L.commitment(r.cellId) === undefined).map((r) => r.cellId) : [];
    const unanswered = asks && sameAgent ? recs.filter((r) => r.asked !== undefined && !(canVouch && L.complete && L.commitment(r.cellId) !== undefined)).map((r) => r.cellId) : [];
    const named = (id: string): boolean => L.complete && L.commitment(id) !== undefined;
    const waiting = [...toAsk].filter((id) => !ordered.has(id) && !named(id) && this.found.get(id)?.held === true && this.saidGone.has(id)).sort(byTurn);
    for (const id of waiting.slice(HELD_READS)) toAsk.delete(id);
    const due = [...new Set([...toAsk, ...selfGone, ...unanswered])].sort(byTurn);
    const paired = (id: string): string[] => (omitted.has(id) && controlOf.has(id) ? [id, controlOf.get(id)!] : [id]);
    const answers = await this.askAll(omitted.size > BRAKE_ORIGINALS ? due : due.flatMap(paired), input.until);
    if (this.askedAt.size > 0) {
      const known = new Set(recs.flatMap((r) => [r.cellId, ...r.sources.map((src) => src.cellId)]));
      for (const id of this.askedAt.keys()) {
        if (!known.has(id)) this.askedAt.delete(id);
        if (!known.has(id) || named(id)) this.saidGone.delete(id);
      }
    }
    const byIdSays = (src: EvidenceRef): ByIdSays => {
      const a = answers.get(src.cellId);
      if (a === undefined) return !asks && orderOf(src) !== undefined && !isLive(src.cellId) ? "not-found" : "no-answer";
      if (a.kind !== "found") return a.kind;
      return a.commitment === src.version || this.sameText(src.fingerprint, a.plaintext, entry.get(src.cellId)?.label) === true ? "same" : "new";
    };
    const reasonOf = (row: Row): string => (L.leavesOut === true && (row === 5 || row === 6) ? `${rowReason(row)}. ${NEWER_CLIENT}` : rowReason(row));
    const goneById = new Set(unanswered.filter((id) => answers.get(id)?.kind === "not-found"));
    const lost = new Set(selfGone.filter((id) => answers.get(id)?.kind === "not-found" && !goneById.has(id)));
    const says: BrakeSays = {
      ordered: (src) => orderOf(src) !== undefined,
      omitted: omits,
      goneToo: (r, src) => (lost.has(r.cellId) || r.forgotten !== undefined) && listSays(src) === "omits" && byIdSays(src) === "not-found",
      readAt: Date.now() - (performance.now() - readAt),
    };
    const judge = (): { readonly found: ReadonlyMap<string, FoundGone>; readonly tried: (src: EvidenceRef) => boolean; readonly rows: ReadonlyMap<string, Row> } => {
      const found = new Map(this.found);
      for (const r of all) for (const src of r.sources) if (!found.has(src.cellId) && row4Noted(src.order) !== undefined) found.set(src.cellId, { at: row4Noted(src.order)! });
      const tried = (src: EvidenceRef): boolean => orderOf(src) === undefined && !named(src.cellId) && found.get(src.cellId)?.held === undefined && found.has(src.cellId) && byIdSays(src) === "not-found";
      const control = (src: EvidenceRef): boolean => answers.get(controlOf.get(src.cellId) ?? "")?.kind === "found";
      const rows = new Map<string, Row>();
      for (const r of recs) for (const src of r.sources) rows.set(`${r.cellId}\u0000${src.cellId}`, ruleRow({ list: listSays(src), byId: byIdSays(src), order: orderOf(src) !== undefined || tried(src), control: control(src), vouch: canVouch && src.version !== undefined, index: isLive(src.cellId) }));
      return { found, tried, rows };
    };
    let judged = judge();
    const unread4 = new Set(recs.flatMap((r) => r.sources.flatMap((src) => {
      const by = controlOf.get(src.cellId);
      const said = by === undefined ? undefined : answers.get(by)?.kind;
      return by !== undefined && omits(src) && byIdSays(src) === "not-found" && (said === undefined || said === "no-answer") ? [by] : [];
    })));
    if (unread4.size > 0 && !this.tally(recs, all, judged.found, judged.rows, says).over) {
      for (const [id, a] of await this.askAll([...unread4].sort(byTurn), input.until)) answers.set(id, a);
      judged = judge();
    }
    const { found, tried, rows } = judged;
    const verdict = new Map<string, { effect: "serve" | "hide" | "erase"; why: string; rule?: ForgottenByRule }>();
    const rank = { serve: 0, hide: 1, erase: 2 } as const;
    const versions = new Map<string, SourceWrite>();
    const voided = new Set<string>();
    const missing = new Map<string, string>();
    const { held, waiting: unsure, follows } = await this.brake(recs, all, found, rows, says);
    const asking = new Set<string>();
    const askFor = new Set<MintedRecord>(recs.filter((r) => r.forgotten === undefined && !lost.has(r.cellId) && (r.erase ?? this.answers.get(r.cellId)) === undefined));
    for (const r of builtFrom(askFor, new Map(recs.filter((r) => !askFor.has(r)).map((r) => [r.cellId, r] as const)))) askFor.add(r);
    const unprinted = new Map<string, Set<string>>();
    const unlisted = new Map<string, Set<string>>();
    const byOrder = new Set<string>();
    for (const r of recs) {
      let v: { effect: "serve" | "hide" | "erase"; why: string; rule?: ForgottenByRule } = { effect: "serve", why: rowReason(1) };
      const next: EvidenceRef[] = [];
      let changed = false;
      for (const src of r.sources) {
        const key = `${r.cellId}\u0000${src.cellId}`;
        const waits = held.has(src.cellId) && orderOf(src) === undefined && (canVouch || rows.get(key) !== 10);
        if (waits && askFor.has(r) && !follows.has(src.cellId)) asking.add(src.cellId);
        const row = tried(src) && rows.get(key) === 3 ? 4 : rows.get(key)!;
        const later = !waits && unsure.has(src.cellId);
        let effect = waits || later ? "hide" : rowEffect(row);
        let unjudged = false;
        const last = effect === "last";
        if (effect === "last") {
          if (found.has(src.cellId)) this.lastAnswer.set(key, "hide");
          const stood = this.stood(r, src.cellId);
          unjudged = stood === undefined;
          effect = stood ?? "hide";
        }
        const unopened = effect === "serve" && closedNow.has(src.cellId);
        if (unopened) effect = "hide";
        if (!last || unopened) this.lastAnswer.set(key, effect === "serve" ? "serve" : "hide");
        let noPrint = false;
        const closed = r.forgotten !== undefined;
        if (effect === "serve" && !closed && !this.printable(src.cellId)) {
          if (row === 1 || row === 8) unprinted.set(r.cellId, (unprinted.get(r.cellId) ?? new Set<string>()).add(src.cellId));
          else {
            effect = "hide";
            noPrint = true;
            this.lastAnswer.set(key, "hide");
          }
        }
        if (noPrint) missing.set(src.cellId, NO_PRINT);
        else if (waits) missing.set(src.cellId, HELD_ORIGINAL);
        else if (later) missing.set(src.cellId, NOT_SURE);
        else if (unopened) missing.set(src.cellId, NOT_OPENED);
        else if (effect !== "serve" && row !== 2 && row !== 10) missing.set(src.cellId, unjudged ? NOT_JUDGED : reasonOf(row));
        const own = noPrint ? `original ${src.cellId}: ${NO_PRINT}` : unopened ? `original ${src.cellId}: ${NOT_OPENED}` : waits ? `${BRAKE_HELD} (original ${src.cellId})` : `original ${src.cellId}: ${later ? NOT_SURE : unjudged ? NOT_JUDGED : reasonOf(row)}`;
        if (effect === "serve" && !closed && !isLive(src.cellId)) {
          unlisted.set(r.cellId, (unlisted.get(r.cellId) ?? new Set<string>()).add(src.cellId));
          if (row === 8 && !missing.has(src.cellId)) missing.set(src.cellId, UNLISTED_STANDS);
        }
        const parent = verdict.get(src.cellId);
        if (parent !== undefined && rank[parent.effect] > rank[effect]) effect = parent.effect;
        if (closed && effect !== "erase") effect = "serve";
        const why = parent !== undefined && parent.effect === effect && effect !== "serve" ? `built from ${src.cellId}, which ${parent.why}` : own;
        if (rank[effect] > rank[v.effect]) v = { effect, why, ...(effect === "erase" ? { rule: { row, original: src.cellId } } : {}) };
        let upd: EvidenceRef = src;
        const a = answers.get(src.cellId);
        if (row === 1 || row === 2) {
          if (src.order !== undefined) {
            const { order: _void, ...rest } = upd;
            upd = rest;
          }
          if (this.orders.get(src.cellId) === told.get(src.cellId)) this.orders.delete(src.cellId);
          if ((this.given.get(src.cellId)?.at ?? readAt) < readAt) this.given.delete(src.cellId);
          if (this.ledger.looseOrders?.has(src.cellId) === true) voided.add(src.cellId);
        }
        if (row === 1 && a?.kind === "found" && byIdSays(src) === "same" && src.version !== a.commitment) upd = { ...upd, version: a.commitment };
        if (upd !== src) changed = true;
        next.push(upd);
      }
      if (changed) versions.set(r.cellId, { sources: next, read: r.sources });
      const answer = r.erase ?? this.answers.get(r.cellId);
      if (answer !== undefined) v = { effect: "erase", why: answer.because };
      if (answer !== undefined || r.sources.some((src) => byOrder.has(src.cellId) || (rows.get(`${r.cellId}\u0000${src.cellId}`) === 3 && !tried(src)))) byOrder.add(r.cellId);
      verdict.set(r.cellId, v);
    }
    await this.writeSources(versions);
    if (voided.size > 0) await this.ledger.dropOrders?.([...voided]);
    const notKept = await this.keepAnswers(recs.filter((r) => r.forgotten === undefined));
    const lostFailed: { cellId: string; error: string }[] = [];
    await Promise.all(recs.map(async (r) => {
      if (!lost.has(r.cellId) || verdict.get(r.cellId)?.effect === "erase") return;
      const why = `${LOST}: its listing omits it and a read by id finds nothing`;
      try {
        await this.ledger.markForgotten(r.cellId, r.derivedAtEpoch, `${why} (${new Date().toISOString()})`);
        verdict.delete(r.cellId);
        seen.push(r.cellId);
      } catch (e) {
        lostFailed.push({ cellId: r.cellId, error: (e as Error).message });
        verdict.set(r.cellId, { effect: "hide", why });
      }
    }));
    for (const r of recs) if (r.forgotten !== undefined) verdict.delete(r.cellId);
    for (const id of goneById) if (verdict.get(id)?.effect !== "erase") verdict.set(id, { effect: "erase", why: "its erasure was owed" });
    const judgedErased = recs.filter((r) => verdict.get(r.cellId)?.effect === "erase").map((r) => r.cellId);
    const patient = new Set(judgedErased.filter((id) => (this.shownAgain.get(id)?.due ?? 0) > this.checks));
    const toErase = judgedErased.filter((id) => !patient.has(id));
    const reasons = new Map([...verdict].filter(([, v]) => v.effect === "erase").map(([id, v]) => [id, { why: v.why, rule: v.rule }] as const));
    const report = toErase.length === 0 ? emptyReport("") : await this.eraseReachable(toErase, reasons, "", witnessed, entry, goneById);
    if (toErase.length > 0) this.publishReport(report);
    const hidden = new Map<string, string>();
    const served = new Set<string>();
    const forgotten = new Set(report.forgotten);
    for (const [id, v] of verdict) {
      if (forgotten.has(id)) continue;
      if (v.effect === "serve") served.add(id);
      else hidden.set(id, v.effect === "erase" ? `${v.why}; ${patient.has(id) ? "SAIHM answered that it erased it and still shows it, asked again less and less often" : "erase not confirmed yet, tried again at the next check"}` : v.why);
    }
    for (const [id, why] of unread) if (!hidden.has(id) && !served.has(id) && !forgotten.has(id)) hidden.set(id, why);
    this.hiddenNow = hidden;
    this.unprintedNow = unprinted;
    const gone = new Map<string, string>();
    for (const r of recs) for (const src of r.sources) if (rows.get(`${r.cellId}\u0000${src.cellId}`) === 4 || tried(src)) if (!held.has(src.cellId)) gone.set(src.cellId, rowReason(4));
    const recordedErased = (await this.ledger.all()).filter((r) => r.forgotten !== undefined).map((r) => r.cellId);
    const own = new Set(recs.flatMap((r) => r.sources.flatMap((src) => (src.version !== undefined ? [src.cellId] : []))));
    const heard = (kind: OwnAnswer["kind"]): string[] => [...toAsk].filter((id) => own.has(id) && answers.get(id)?.kind === kind);
    const notHeld = (report.notHeld ?? []).filter((id) => !byOrder.has(id));
    const shown = [...new Set([...stillHeld, ...judgedErased.filter((id) => this.shownAgain.has(id))])];
    return { hidden, served, forgotten: report.forgotten, ...(notHeld.length > 0 ? { notHeld } : {}), gone, missing, failed: [...report.failed, ...lostFailed], held: [...asking].filter((id) => since(id) === undefined), recordedErased, observedErased: seen, unlisted, notFound: heard("not-found"), foundById: heard("found"), ...(shown.length > 0 ? { stillHeld: shown } : {}), ...(notKept !== undefined ? { notKept } : {}) };
  }

  private async brake(recs: readonly MintedRecord[], all: readonly MintedRecord[], found: ReadonlyMap<string, FoundGone>, rows: ReadonlyMap<string, Row>, says: BrakeSays): Promise<{ readonly held: ReadonlySet<string>; readonly waiting: ReadonlySet<string>; readonly follows: ReadonlySet<string> }> {
    const now = new Date().toISOString();
    const { fresh, omitted, again, settled, cited, named, follows, byId, lately, over, unsure } = this.tally(recs, all, found, rows, says);
    const notes = new Map<string, FoundGone | undefined>();
    for (const [id, f] of found) if (settled.has(id) || (!lately(f.at) && !(f.held === true ? named : cited).has(id))) notes.set(id, undefined);
    for (const id of unsure ? [] : fresh) notes.set(id, { at: now });
    if (over && !unsure) for (const id of [...fresh, ...omitted, ...again]) notes.set(id, { at: found.get(id)?.at ?? now, held: true });
    const holds = (id: string): boolean => (notes.has(id) ? notes.get(id) : found.get(id))?.held === true;
    for (let grew = true; grew; ) {
      grew = false;
      for (const id of follows) if (!holds(id) && byId.get(id)!.sources.some((src) => !settled.has(src.cellId) && holds(src.cellId))) notes.set(id, { at: (notes.get(id) ?? found.get(id) ?? { at: now }).at, held: true }), (grew = true);
    }
    await this.noteFound(notes);
    if (!over && [...this.found.keys()].some((id) => !found.has(id) && !notes.has(id))) {
      const live = new Map(this.found);
      if (this.tally(recs, all, live, rows, says).over) return this.brake(recs, all, live, rows, says);
    }
    return { held: new Set([...cited].filter((id) => holds(id) || this.found.get(id)?.held === true)), waiting: new Set(unsure ? [...fresh, ...omitted, ...again] : []), follows };
  }

  private tally(recs: readonly MintedRecord[], all: readonly MintedRecord[], found: ReadonlyMap<string, FoundGone>, rows: ReadonlyMap<string, Row>, says: BrakeSays): Tally {
    const since = Date.now() - BRAKE_WINDOW_MS;
    const lately = (at: string | undefined): boolean => at !== undefined && Date.parse(at) > since;
    const fresh = new Set<string>(), again = new Set<string>(), settled = new Set<string>(), cited = new Set<string>(), omitted = new Set<string>(), unread = new Set<string>();
    for (const r of recs) {
      for (const src of r.sources) {
        const { cellId } = src, row = rows.get(`${r.cellId}\u0000${cellId}`)!;
        cited.add(cellId);
        const noted = Date.parse(found.get(cellId)?.at ?? "");
        const there = (row === 1 || row === 2) && !(noted >= says.readAt && noted <= Date.now());
        if (says.ordered(src) || there) settled.add(cellId);
        else {
          if (says.omitted(src)) omitted.add(cellId);
          if (says.omitted(src) && (row === 6 || row === 7) && !found.has(cellId)) unread.add(cellId);
          if (row === 3) again.add(cellId);
          else if (!found.has(cellId) && (row === 4 || says.goneToo(r, src))) fresh.add(cellId);
        }
      }
    }
    const named = new Set(all.flatMap((r) => (r.forgotten === undefined || (lostAtSaihm(r) && this.orderOn(r) === undefined) ? r.sources.map((src) => src.cellId) : [])));
    for (const id of this.given.keys()) if (!cited.has(id)) settled.add(id);
    for (const r of all) {
      const answered = r.forgotten === undefined ? undefined : this.orderOn(r)?.at;
      if (answered !== undefined) for (const { cellId } of r.sources) if (!cited.has(cellId) && !named.has(cellId) && Date.parse(found.get(cellId)?.at ?? "") <= Date.parse(answered)) settled.add(cellId);
    }
    for (const ids of [fresh, omitted, again]) for (const id of ids) if (settled.has(id)) ids.delete(id);
    const reported = (src: EvidenceRef): boolean => (src.order !== undefined && row4Noted(src.order) === undefined) || this.given.has(src.cellId);
    const gone = new Set([...fresh, ...omitted, ...found.keys()].filter((id) => !settled.has(id)));
    const byId = new Map(all.map((r) => [r.cellId, r] as const));
    const follows = new Set([...gone].filter((id) => byId.get(id)?.sources.some((src) => (gone.has(src.cellId) && !unread.has(src.cellId)) || reported(src)) === true));
    const counted = new Set([...fresh, ...[...omitted].filter((id) => !found.has(id)), ...[...found].flatMap(([id, f]) => (lately(f.at) && !settled.has(id) ? [id] : []))]);
    for (const { forgotten, sources } of all) if (forgotten?.rule?.row === 4 && lately(forgotten.at) && !settled.has(forgotten.rule.original) && !sources.some((src) => src.cellId === forgotten.rule!.original && reported(src))) counted.add(forgotten.rule.original);
    for (const id of follows) counted.delete(id);
    const over = counted.size > BRAKE_ORIGINALS;
    const known = [...counted].filter((id) => byId.get(id)?.sources.some((src) => unread.has(src.cellId)) !== true);
    return { fresh, omitted, again, settled, cited, named, follows, byId, lately, over, unsure: over && known.length <= BRAKE_ORIGINALS };
  }

  private stood(r: MintedRecord, original: string): "serve" | "hide" | undefined {
    const now = this.lastAnswer.get(`${r.cellId}\u0000${original}`);
    if (now !== undefined || r.judged === undefined || this.ledger.setJudged === undefined) return now;
    return r.judged.by === undefined ? r.judged.effect : r.judged.by.includes(original) ? "hide" : "serve";
  }

  private async keepAnswers(recs: readonly MintedRecord[]): Promise<string | undefined> {
    if (this.ledger.setJudged === undefined) return undefined;
    const at = new Date().toISOString();
    const changed = new Map<string, LastAnswer>();
    for (const r of recs) {
      const own = r.sources.map((src) => [src.cellId, this.stood(r, src.cellId)] as const);
      if (own.some(([, e]) => e === undefined)) continue;
      const by = [...new Set(own.filter(([, e]) => e === "hide").map(([id]) => id))];
      const was = r.judged;
      if (was !== undefined && was.effect === (by.length === 0 ? "serve" : "hide") && (was.by?.length ?? 0) === by.length && by.every((id) => was.by!.includes(id))) continue;
      changed.set(r.cellId, by.length === 0 ? { effect: "serve", at } : { effect: "hide", at, by });
    }
    if (changed.size === 0) return undefined;
    try {
      await this.ledger.setJudged(changed);
      return undefined;
    } catch (e) {
      return `the erase rule's last answers could not be kept (${changed.size}): ${(e as Error).message}`;
    }
  }

  private readonly askedAt = new Map<string, number>();
  private readonly saidGone = new Set<string>();
  private checks = 0;
  private readonly shownAgain = new Map<string, { readonly times: number; readonly due: number }>();

  private hiddenNow = new Map<string, string>();
  private unprintedNow = new Map<string, ReadonlySet<string>>();

  private printable(cellId: string): boolean {
    try {
      return this.fingerprintOf(cellId) !== undefined;
    } catch {
      return false;
    }
  }
  private readonly lastAnswer = new Map<string, "serve" | "hide">();
  private readonly orders = new Map<string, string>();
  private readonly notOurs = new Map<string, string>();
  private readonly oursUnfound = new Map<string, string>();
  private get found(): ReadonlyMap<string, FoundGone> {
    return this.ledger.noteFound === undefined ? this.foundHere : (this.ledger.foundGone ?? this.foundHere);
  }
  private readonly foundHere = new Map<string, FoundGone>();
  private async noteFound(changes: ReadonlyMap<string, FoundGone | undefined>): Promise<void> {
    const due = new Map([...changes].filter(([id, f]) => f?.at !== this.found.get(id)?.at || f?.held !== this.found.get(id)?.held));
    if (due.size === 0) return;
    if (this.ledger.noteFound !== undefined) return this.ledger.noteFound(due);
    for (const [id, f] of due) if (f === undefined) this.foundHere.delete(id); else this.foundHere.set(id, f);
  }

  private readonly answers = new Map<string, DeveloperErase>();
  private readonly ordered = new Set<string>();
  private readonly orderWatchers = new Set<(cellIds: readonly string[], erased: boolean) => void>();

  private async recordOrders(originals: readonly string[], why: string): Promise<void> {
    const ids = new Set(originals);
    for (const id of ids) this.given.set(id, { why, at: performance.now() });
    const updates = new Map<string, SourceWrite>(), closed = new Map<string, SourceWrite>();
    const due = (src: EvidenceRef): boolean => ids.has(src.cellId) && src.order !== why;
    const all = await this.ledger.all();
    for (const r of all.filter((x) => x.forgotten === undefined || lostAtSaihm(x))) {
      if (!r.sources.some(due)) continue;
      if (this.ledger.updateSources === undefined) {
        for (const id of ids) this.orders.set(id, why);
        continue;
      }
      (r.forgotten === undefined ? updates : closed).set(r.cellId, { sources: r.sources.map((src) => (due(src) ? { ...src, order: why } : src)), read: r.sources });
    }
    const late = this.writeSources(closed).catch(() => undefined);
    await this.writeSources(updates);
    await late;
    const without = new Set((await this.ledger.all()).flatMap((r) => r.sources.flatMap((src) => (ids.has(src.cellId) && (src.order === undefined || row4Noted(src.order) !== undefined) ? [src.cellId] : []))));
    for (const id of ids) if (!without.has(id) && this.given.get(id)?.why === why) this.given.set(id, { ...this.given.get(id)!, recorded: performance.now() });
    await this.noteFound(new Map([...ids].map((id) => [id, undefined]))).catch(() => undefined);
  }

  private readonly given = new Map<string, { readonly why: string; readonly at: number; readonly recorded?: number }>();

  private orderTime(): string {
    this.lastOrderAt = Math.max(Date.now(), this.lastOrderAt + 1);
    return new Date(this.lastOrderAt).toISOString();
  }
  private lastOrderAt = 0;

  private async writeSources(updates: ReadonlyMap<string, SourceWrite>): Promise<void> {
    await allDone([...updates].map(async ([id, { sources, read }]) => this.ledger.updateSources?.(id, sources, read)));
  }

  async noteOrders(erased: readonly string[]): Promise<string> {
    const at = this.orderTime();
    await this.recordOrders(erased, `${ORDERED} (${at})`);
    return at;
  }

  private async placeLooseOrders(all: readonly MintedRecord[], everyRead: boolean): Promise<readonly MintedRecord[]> {
    const loose = this.ledger.looseOrders;
    if (loose === undefined || loose.size === 0) return all;
    if (this.ledger.updateSources === undefined) {
      for (const [original, why] of loose) if (!this.orders.has(original)) this.orders.set(original, why);
      return all;
    }
    const nowHour = Math.floor(Date.now() / 3_600_000);
    const updates = new Map<string, SourceWrite>();
    for (const r of all) {
      if (r.forgotten !== undefined || this.committed.has(r.cellId)) continue;
      const due = (src: EvidenceRef): boolean => {
        const why = loose.get(src.cellId);
        const later = why === undefined ? false : r.derivedAtEpoch > (hourOf(why) ?? Infinity) && r.derivedAtEpoch <= nowHour + 24;
        return why !== undefined && src.order === undefined && !later;
      };
      if (r.sources.some(due)) updates.set(r.cellId, { sources: r.sources.map((src) => (due(src) ? { ...src, order: loose.get(src.cellId)! } : src)), read: r.sources });
    }
    const given = [...loose];
    const written = await this.writeSources(updates).then(() => true, () => false);
    if (everyRead && written) {
      this.allReadChecks++;
      const done = given.filter(([, why]) => this.allReadChecks >= 2 || (hourOf(why) ?? Infinity) < nowHour - 24);
      if (done.length > 0) await this.ledger.dropOrders?.(done.map(([original]) => original));
    }
    return updates.size === 0 ? all : this.ledger.all();
  }
  private allReadChecks = 0;
  private readonly committed = new Set<string>();

  private async adopt(index: readonly IndexEntry[], until: number, listing: RuleListing, seen: string[], readAt: number): Promise<{ readonly unread: Map<string, string>; readonly found: readonly string[]; readonly everyRead: boolean; readonly stillHeld: readonly string[] }> {
    const asks = this.port.recallOwn !== undefined;
    const ask: { readonly e: IndexEntry; readonly closed: boolean }[] = [];
    const unread = new Map<string, string>();
    const marked = this.markedOwn(index);
    const held = marked.length === 0 ? new Map<string, MintedRecord>() : new Map((await this.ledger.all()).map((r) => [r.cellId, r] as const));
    for (const e of marked) {
      const rec = held.get(e.cellId);
      if (rec === undefined) ask.push({ e, closed: false });
      else if (rec.forgotten !== undefined && !isPending(rec) && this.ledger.reopen !== undefined && (asks || rec.forgotten.at === undefined)) {
        if (asks) ask.push({ e, closed: true });
        else unread.set(e.cellId, `${CLOSED_LISTED}; this connection cannot read by id — hidden`);
      }
    }
    if (ask.length === 0) return { unread, found: [], everyRead: true, stillHeld: [] };
    const found: MintedRecord[] = [];
    let everyRead = true;
    const recalls: RecallsOfCheck = { asked: new Map(), texts: new Map(), wanted: new Set(ask.map((x) => x.e.cellId)) };
    await eight(ask, async ({ e, closed }) => {
      const r = await this.readMarked(e, until, closed ? listing : undefined, recalls);
      if (r.kind !== "not-ours") this.notOurs.delete(e.cellId);
      if (r.kind === "unread" && !closed) everyRead = false;
      if (r.kind === "ours") found.push({ cellId: e.cellId, kind: r.item.kind, sources: r.item.sources, derivedAtEpoch: r.item.derivedAtEpoch, ownership: r.item.ownership, ...(r.item.retires !== undefined ? { retires: r.item.retires } : {}), ...(r.item.threads !== undefined ? { threads: r.item.threads } : {}) });
      else if (r.kind === "not-ours") this.notOurs.set(e.cellId, versionShown(e));
      else if (!closed) unread.set(e.cellId, `found by its mark, not judged yet: ${r.kind === "absent" ? `SAIHM does not find it by id, and ${r.why}` : r.why} — hidden, read again at the next check`);
      else if (r.kind === "unread") unread.set(e.cellId, `${CLOSED_LISTED} (${r.why}) — hidden, asked again at the next check`);
      else if (r.kind === "absent") {
        seen.push(e.cellId);
      }
    });
    const ordered = (rec: MintedRecord): MintedRecord => ({
      ...rec,
      sources: rec.sources.map((src) => {
        const o = this.given.get(src.cellId);
        return o !== undefined && o.at >= readAt ? { ...src, order: o.why } : src;
      }),
    });
    const stillHeld: string[] = [];
    await allDone(found.map(async (summary) => {
      const was = await this.ledger.get(summary.cellId);
      const rec = ordered(summary);
      if (was === undefined) await this.ledger.add(rec);
      else if (was.forgotten !== undefined && !isPending(was)) {
        const orders = new Map(was.sources.flatMap((src) => (src.order !== undefined && row4Noted(src.order) === undefined ? [[src.cellId, src.order] as const] : [])));
        if (was.forgotten.at !== undefined && !onlyMissed(was)) {
          stillHeld.push(rec.cellId);
          const times = (this.shownAgain.get(rec.cellId)?.times ?? 0) + 1;
          this.shownAgain.set(rec.cellId, { times, due: this.checks + Math.min(2 ** (times - 1) - 1, SHOWN_AGAIN_CHECKS) });
        }
        const erase = this.orderOn(was);
        if (erase !== undefined) this.answers.set(rec.cellId, erase);
        for (const src of rec.sources) this.lastAnswer.delete(`${rec.cellId}\u0000${src.cellId}`);
        await this.ledger.reopen!({ ...rec, sources: rec.sources.map((src) => (src.order === undefined && orders.has(src.cellId) ? { ...src, order: orders.get(src.cellId)! } : src)), ...(erase !== undefined ? { erase } : {}) });
      }
    }));
    return { unread, found: found.map((rec) => rec.cellId), everyRead, stillHeld };
  }

  private async readMarked(e: IndexEntry, until: number, closed: RuleListing | undefined, recalls: RecallsOfCheck): Promise<{ readonly kind: "ours"; readonly item: DerivedItem } | { readonly kind: "not-ours" } | { readonly kind: "absent"; readonly why: string } | { readonly kind: "unread"; readonly why: string }> {
    const late = (): boolean => performance.now() >= until || stepOver();
    const asks = this.port.recallOwn !== undefined;
    const originOnly = closed !== undefined;
    let text: string | undefined = asks ? undefined : recalls.texts.get(e.cellId);
    if (text === undefined && late()) return { kind: "unread", why: "the check's time ran out before it was read" };
    const why: string[] = [];
    let unfound = false;
    if (asks) {
      try {
        const a = await this.readOwn(e.cellId, until - performance.now());
        const unvouched = closed !== undefined && a.found !== null && a.servedBy === undefined ? listingDoesNotVouch(closed, this.port.listVersionsPage !== undefined, e.cellId, a.found) : "not asked";
        const origin = originOnly ? a.servedBy === "origin" || unvouched === undefined : (a.servedBy ?? "origin") === "origin";
        const copy = a.servedBy === undefined ? "an answer naming no copy" : "a replica";
        if (a.found === null && origin) {
          if (originOnly || this.oursUnfound.get(e.cellId) === versionShown(e)) return { kind: "absent", why: NAMES_US };
          unfound = true;
        } else if (a.found === null) why.push(`${copy} did not find it by id`);
        else if (origin || !originOnly) text = a.found.plaintext;
        else why.push(`only ${copy} answered its read by id${a.servedBy === undefined && unvouched !== undefined ? `, and ${unvouched}` : ""}`);
      } catch (err) {
        why.push(`its read by id failed (${(err as Error).message})`);
      }
    }
    if (text === undefined && !(asks && originOnly)) {
      const held = recalls.texts.get(e.cellId);
      if (held !== undefined) text = held;
      else if (recalls.failed !== undefined) why.push(`not recalled: ${recalls.failed}`);
      else if (late()) why.push("the check's time ran out before its recall");
      else {
        try {
          const q = headOf(e.label, LABEL_QUERY_UNITS);
          let answer = recalls.asked.get(q);
          if (answer === undefined) {
            answer = inTime(this.port.recallByQuery(q), until - performance.now(), "SAIHM did not answer a recall");
            recalls.asked.set(q, answer);
          }
          const bodies = await answer;
          for (const b of bodies) if (b.partial !== true && recalls.wanted.has(b.cellId) && !recalls.texts.has(b.cellId)) recalls.texts.set(b.cellId, b.plaintext);
          text = bodies.find((b) => b.cellId === e.cellId && b.partial !== true)?.plaintext;
          if (text === undefined) why.push("SAIHM's recall did not return its whole text");
        } catch (err) {
          recalls.failed ??= `an earlier recall of this check failed (${(err as Error).message})`;
          why.push(`its recall failed (${(err as Error).message})`);
        }
      }
    }
    const unsaid = (w: string): { readonly kind: "absent" | "unread"; readonly why: string } => (unfound ? { kind: "absent", why: `who saved it could not be read (${w})` } : { kind: "unread", why: w });
    if (text === undefined) return unsaid(why.join("; "));
    let item: DerivedItem | undefined;
    try {
      item = parseDerivedCell(text);
    } catch (err) {
      return unsaid(`its text carries SHM's mark but does not parse (${(err as Error).message})`);
    }
    if (unfound && item === undefined) return unsaid("the text SAIHM's recall returned states no issuer");
    if (unfound && item!.issuer === this.issuer) {
      this.oursUnfound.set(e.cellId, versionShown(e));
      return { kind: "absent", why: NAMES_US };
    }
    return item !== undefined && item.issuer === this.issuer ? { kind: "ours", item } : { kind: "not-ours" };
  }

  private async askAll(ids: readonly string[], until: number): Promise<Map<string, OwnAnswer>> {
    const out = new Map<string, OwnAnswer>();
    if (this.port.recallOwn === undefined) return out;
    let stop: "no-answer" | "refuses" | undefined;
    await eight([...new Set(ids)], async (id) => {
      if (stop !== undefined || performance.now() >= until) return void out.set(id, { kind: stop ?? "no-answer" });
      this.askedAt.set(id, performance.now());
      try {
        const a = await this.readOwn(id, until - performance.now());
        const said: OwnAnswer = (a.servedBy ?? "origin") !== "origin" ? { kind: "no-answer" } : a.found === null ? { kind: "not-found" } : { kind: "found", commitment: a.found.commitment, plaintext: a.found.plaintext };
        if (said.kind === "not-found") this.saidGone.add(id);
        else if (said.kind === "found") this.saidGone.delete(id);
        out.set(id, said);
      } catch (e) {
        stop = refusedBySaihm(e) ? "refuses" : "no-answer";
        out.set(id, { kind: stop });
      }
    });
    return out;
  }

  private readOwn(id: string, ms: number): ReturnType<NonNullable<SaihmPort["recallOwn"]>> {
    if (stepOver()) return Promise.reject(new StepCutError("not asked: the session is closing"));
    return inTime(this.port.recallOwn!(id), ms, "SAIHM did not answer a read by id");
  }

  private sameText(fp: string, plaintext: string, indexLabel: string | undefined): boolean | undefined {
    const tag = fp.split(":")[0];
    const labels = new Set<string>();
    try {
      const l = this.port.labelOfBody?.(plaintext);
      if (typeof l === "string") labels.add(l);
    } catch {
    }
    if (indexLabel !== undefined) labels.add(indexLabel);
    let known = false;
    for (const l of labels) {
      for (const f of [contentFingerprint(l, plaintext), contentFingerprint(l)]) {
        if (f.split(":")[0] !== tag) continue;
        known = true;
        if (f === fp) return true;
      }
    }
    return known ? false : undefined;
  }

  private async settle(originals: readonly string[], erased: string): Promise<CascadeReport> {
    const all = await this.ledger.all();
    const citing = all.filter((r) => (r.forgotten === undefined || lostAtSaihm(r)) && r.sources.some((src) => originals.includes(src.cellId)));
    if (citing.length === 0) return emptyReport(erased);
    const open = all.filter((r) => r.forgotten === undefined);
    const leftOpen = (r: MintedRecord): readonly string[] => (r.forgotten === undefined ? [r.cellId] : [...withBuiltFrom(open, [r.cellId])].filter((id) => id !== r.cellId));
    let index: readonly IndexEntry[];
    try {
      if (stepOver()) throw new StepCutError("not asked: the session is closing");
      index = await stepBounded(this.port.readIndex(), "the index was not read");
    } catch (e) {
      if (!(e instanceof StepCutError) || !this.keepsOrders) throw e;
      return { ...emptyReport(erased), refused: [...new Set(citing.flatMap(leftOpen))].map((cellId) => ({ cellId, reason: STEP_CLOSED })) };
    }
    const entry = new Map(index.map((e) => [e.cellId, e]));
    const told = new Map(this.orders);
    const askedAt = performance.now();
    const answers = await this.askAll(originals, askedAt + SETTLE_READ_MS);
    const due: string[] = [];
    const waiting: { cellId: string; reason: string }[] = [];
    for (const o of originals) {
      const a = answers.get(o);
      const live = entry.get(o)?.forgotten === false;
      const says = a !== undefined ? a.kind : this.port.recallOwn === undefined ? (live ? "no-answer" : "not-found") : "no-answer";
      if (says === "found") {
        await this.clearOrder(o, citing, told.get(o), askedAt);
        continue;
      }
      if (says === "not-found") due.push(o);
      else for (const r of citing) if (r.sources.some((src) => src.cellId === o)) for (const cellId of leftOpen(r)) waiting.push({ cellId, reason: `its original ${o.slice(0, 12)}… ${live ? "is listed live" : "could not be confirmed erased"}: not forgotten on this order yet — erased once SAIHM confirms` });
    }
    const reasons = new Map<string, { why: string; rule: ForgottenByRule | undefined }>();
    for (const o of due) for (const r of citing) if (r.sources.some((src) => src.cellId === o) && !reasons.has(r.cellId)) reasons.set(r.cellId, { why: `original ${o}: ${rowReason(3)}`, rule: { row: 3, original: o } });
    const report = due.length === 0 ? emptyReport(erased) : await this.eraseReachable([...reasons.keys()], reasons, erased, false, entry);
    return { ...report, refused: [...report.refused, ...waiting] };
  }

  get keepsOrders(): boolean {
    return this.ledger.updateSources !== undefined;
  }

  private async clearOrder(original: string, read: readonly MintedRecord[], told: string | undefined, askedAt: number): Promise<void> {
    if (this.orders.get(original) === told) this.orders.delete(original);
    if ((this.given.get(original)?.at ?? askedAt) < askedAt) this.given.delete(original);
    const ordered = read.filter((r) => r.sources.some((src) => src.cellId === original && src.order !== undefined));
    await this.writeSources(new Map(ordered.map((r) => [r.cellId, { sources: r.sources.map((src) => (src.cellId === original ? (({ order: _o, ...rest }) => rest)(src) : src)), read: r.sources }])));
    if (this.ledger.looseOrders?.has(original) === true) await this.ledger.dropOrders?.([original]);
  }

  private async eraseReachable(start: readonly string[], reasons: ReadonlyMap<string, { readonly why: string; readonly rule: ForgottenByRule | undefined }>, erased: string, witnessed: boolean, known?: ReadonlyMap<string, IndexEntry>, goneById?: ReadonlySet<string>): Promise<CascadeReport> {
    const readAt = performance.now();
    const open = await this.list();
    const reached = withBuiltFrom(open, start);
    const forgotten: string[] = [];
    const refused: { cellId: string; reason: string }[] = [];
    const failed: { cellId: string; error: string }[] = [];
    const notAttested: string[] = [];
    const usedWhy = new Map<string, string>();
    const meanwhile: string[] = [];
    const notHeld: string[] = [];
    let entry = known;
    if (entry === undefined) {
      try {
        entry = new Map((await this.port.readIndex()).map((e) => [e.cellId, e]));
      } catch (e) {
        for (const id of reached) failed.push({ cellId: id, error: `the index could not be read, so guard 2 could not be checked: ${(e as Error).message}` });
        return { erased, forgotten, refused, failed, notAttested };
      }
    }
    const step = stepScope.getStore();
    const leaveOpen = (cellId: string, reason: string): void => void (this.keepsOrders ? refused.push({ cellId, reason }) : failed.push({ cellId, error: reason }));
    for (const r of parentsFirst(open).reverse()) {
      const { cellId } = r;
      if (!reached.has(cellId)) continue;
      if (step !== undefined && !step.open()) {
        refused.push({ cellId, reason: STEP_CLOSED });
        continue;
      }
      if (stepOver(step)) {
        leaveOpen(cellId, STEP_CLOSED);
        continue;
      }
      const why = reasons.get(cellId) ?? { why: `built from ${r.sources.find((src) => reached.has(src.cellId))?.cellId ?? "an erased summary"}, which is erased`, rule: undefined };
      usedWhy.set(cellId, why.why);
      const e = entry.get(cellId);
      const closeGone = async (): Promise<void> => {
        const at = new Date().toISOString();
        await this.ledger.markForgotten(cellId, r.derivedAtEpoch, `${why.why}; SHM asked SAIHM to erase it ${r.asked}, no receipt arrived, and SAIHM no longer holds it (read by id ${at})`, undefined, { at, ...(why.rule !== undefined ? { rule: why.rule } : {}) });
        forgotten.push(cellId);
      };
      if (r.asked !== undefined && goneById?.has(cellId) === true) {
        await closeGone().catch((err: unknown) => failed.push({ cellId, error: (err as Error).message }));
        continue;
      }
      if (e !== undefined && !e.forgotten && !isDerivedLabel(e.label)) {
        refused.push({ cellId, reason: "ledger names it but its index label is not SHM-derived — not forgotten" });
        continue;
      }
      if (e === undefined && this.port.recallOwn === undefined) {
        refused.push({ cellId, reason: "not in this index read, and SAIHM cannot be asked for it by id: left open, tried again" });
        continue;
      }
      if (e === undefined) {
        const a = await this.readOwn(cellId, SETTLE_READ_MS).catch((err: unknown) => err as Error);
        if (a instanceof StepCutError) {
          leaveOpen(cellId, STEP_CLOSED);
          continue;
        }
        if (a instanceof Error) {
          failed.push({ cellId, error: `not in this index read, and the read by id failed: ${a.message}` });
          continue;
        }
        if (r.asked !== undefined && this.sameAgent && a.found === null && (a.servedBy ?? "origin") === "origin") {
          await closeGone().catch((err: unknown) => failed.push({ cellId, error: (err as Error).message }));
          continue;
        }
        if (a.found !== null && parseIssuer(a.found.plaintext) !== this.issuer) {
          refused.push({ cellId, reason: "ledger names it but SAIHM's text of it is not this agent's summary — not forgotten" });
          continue;
        }
      }
      const at = new Date().toISOString();
      let done: (() => void) | undefined;
      try {
        if (step !== undefined && !step.open()) {
          refused.push({ cellId, reason: STEP_CLOSED });
          continue;
        }
        if (stepOver(step)) {
          leaveOpen(cellId, STEP_CLOSED);
          continue;
        }
        if (step?.forgetOut?.(cellId) === true) {
          refused.push({ cellId, reason: FORGET_STILL_OUT });
          continue;
        }
        const other = this.erasing.get(cellId);
        const left = other === undefined ? 0 : other.since + FORGET_SHARED_MS - performance.now();
        if (left > 0) await stepBounded(endedWithin(other!.ended, left), "its forget was not answered");
        if ((this.erasedAt.get(cellId) ?? -Infinity) >= readAt) {
          meanwhile.push(cellId);
          continue;
        }
        if (left > 0) {
          refused.push({ cellId, reason: FORGET_SHARED });
          continue;
        }
        let ended!: () => void;
        const mine = { since: performance.now(), ended: new Promise<void>((resolve) => (ended = resolve)) };
        this.erasing.set(cellId, mine);
        done = () => {
          if (this.erasing.get(cellId) === mine) this.erasing.delete(cellId);
          ended();
        };
        const call = this.port.forget(cellId);
        const forgot = stepBounded(call, "its forget was not answered");
        step?.forgetting?.(forgot, cellId, call);
        const receipt = await forgot;
        const complete = receipt === undefined || receipt.complete === true || (receipt.complete === undefined && receipt.reason === undefined);
        const unattested = receipt !== undefined && receipt.complete === false && receipt.reason === "not-attested";
        const notFound = receipt !== undefined && receipt.complete === false && receipt.reason === "not-found";
        const said = `${receipt?.at ?? at}${receipt?.destructionAnchor !== undefined ? `, receipt ${receipt.destructionAnchor}` : ""}`;
        if (complete || unattested) {
          await this.ledger.markForgotten(cellId, r.derivedAtEpoch, `${why.why}; erased in SAIHM ${said}${unattested ? " (destruction not attested yet: retried)" : ""}`, unattested ? { state: "pending", tries: 1 } : undefined, { at, ...(why.rule !== undefined ? { rule: why.rule } : {}) });
          forgotten.push(cellId);
          this.erasedAt.set(cellId, performance.now());
          if (unattested) notAttested.push(cellId);
        } else if (notFound && (witnessed || e?.forgotten === true)) {
          await this.ledger.markForgotten(cellId, r.derivedAtEpoch, `${why.why}; ${NOT_HELD} (its forget answered not-found ${said})`, undefined, { at, ...(why.rule !== undefined ? { rule: why.rule } : {}) });
          forgotten.push(cellId);
          if (e?.forgotten !== true) notHeld.push(cellId);
          this.erasedAt.set(cellId, performance.now());
        } else {
          refused.push({ cellId, reason: `its forget was not answered as erased (${receipt?.reason ?? "no reason stated"}): left open, tried again` });
        }
      } catch (err) {
        const unanswered = err instanceof StepCutError || err instanceof StepLimitError;
        const unnoted = unanswered ? await this.ledger.noteAsked?.(cellId, at).then(() => undefined, (e: unknown) => (e as Error).message) : undefined;
        if (unnoted !== undefined) failed.push({ cellId, error: `${(err as Error).message}; the ledger could not record that it was asked (${unnoted}): the next check asks again` });
        else if (err instanceof StepCutError) leaveOpen(cellId, FORGET_CUT);
        else failed.push({ cellId, error: (err as Error).message });
      } finally {
        done?.();
      }
    }
    const because: Record<string, string> = {};
    for (const id of forgotten) because[id] = usedWhy.get(id) ?? "built from an erased summary";
    return { erased, forgotten, refused, failed, notAttested, ...(forgotten.length > 0 ? { because } : {}), ...(meanwhile.length > 0 ? { meanwhile } : {}), ...(notHeld.length > 0 ? { notHeld } : {}) };
  }

  private publishReport(report: CascadeReport): void {
    this.lastCascade = report;
    try {
      this.onCascadeObs?.(report);
    } catch {
    }
  }

  async retryUnattested(): Promise<AttestationRetryReport> {
    const run = this.retryChain.then(() => this.runRetry());
    this.retryChain = run.catch(() => {});
    return run;
  }

  async pendingAttestation(): Promise<readonly string[]> {
    return (await this.ledger.all()).filter(isPending).map((r) => r.cellId);
  }

  private async runRetry(): Promise<AttestationRetryReport> {
    const attested: string[] = [];
    const pending: { cellId: string; reason: string }[] = [];
    const notFound: string[] = [];
    const failed: { cellId: string; error: string }[] = [];
    const refused: { cellId: string; reason: string }[] = [];
    const records = (await this.ledger.all()).filter(isPending);
    let entryOf: Map<string, { readonly label: string; readonly forgotten: boolean }> | undefined;
    if (records.length > 0) {
      try {
        entryOf = new Map((await this.port.readIndex()).map((e) => [e.cellId, { label: e.label, forgotten: e.forgotten }]));
      } catch (e) {
        const error = `the index could not be read, so guard 2 could not be checked: ${(e as Error).message}`;
        for (const rec of records) failed.push({ cellId: rec.cellId, error });
      }
    }
    for (const rec of entryOf === undefined ? [] : records) {
      const entry = entryOf!.get(rec.cellId);
      if (entry !== undefined && !entry.forgotten && !isDerivedLabel(entry.label)) {
        refused.push({ cellId: rec.cellId, reason: "the ledger names it but its index label is not SHM-derived — not forgotten" });
        continue;
      }
      const tries = rec.attestation!.tries + 1;
      try {
        const receipt = await this.port.forget(rec.cellId);
        let next: DestructionAttestation;
        if (receipt !== undefined && receipt.complete === true) next = { state: "attested", tries };
        else if (receipt !== undefined && receipt.complete === false && receipt.reason === "not-found") next = { state: "not-found", tries };
        else next = { state: "pending", tries };
        await this.ledger.setAttestation(rec.cellId, next);
        if (next.state === "attested") attested.push(rec.cellId);
        else if (next.state === "not-found") notFound.push(rec.cellId);
        else pending.push({ cellId: rec.cellId, reason: receipt?.reason ?? "unstated" });
      } catch (e) {
        failed.push({ cellId: rec.cellId, error: (e as Error).message });
      }
    }
    const report: AttestationRetryReport = { attested, pending, notFound, failed, refused };
    this.lastRetry = report;
    return report;
  }

  readonly lineageOf = (cellId: string): readonly string[] | undefined => this.ledger.lineageOf(cellId);

  readonly retirements = (): ReadonlyMap<string, string> => this.ledger.retirements();

  async list(): Promise<readonly MintedRecord[]> {
    return (await this.ledger.all()).filter((r) => r.forgotten === undefined);
  }
}

export interface RuleCheckInput {
  readonly index: readonly IndexEntry[];
  readonly listing: RuleListing;
  readonly until: number;
  readonly readAt?: number;
}

export interface RuleListing {
  readonly complete: boolean;
  readonly refused: boolean;
  readonly leavesOut?: boolean;
  commitment(cellId: string): string | undefined;
  version?(cellId: string): { readonly seq: string | null; readonly commitment: string } | undefined;
}

interface BrakeSays {
  readonly ordered: (src: EvidenceRef) => boolean;
  readonly omitted: (src: EvidenceRef) => boolean;
  readonly goneToo: (r: MintedRecord, src: EvidenceRef) => boolean;
  readonly readAt: number;
}

interface Tally {
  readonly fresh: ReadonlySet<string>;
  readonly omitted: ReadonlySet<string>;
  readonly again: ReadonlySet<string>;
  readonly settled: ReadonlySet<string>;
  readonly cited: ReadonlySet<string>;
  readonly named: ReadonlySet<string>;
  readonly follows: ReadonlySet<string>;
  readonly byId: ReadonlyMap<string, MintedRecord>;
  readonly lately: (at: string | undefined) => boolean;
  readonly over: boolean;
  readonly unsure: boolean;
}

export interface RuleCheckResult {
  readonly hidden: ReadonlyMap<string, string>;
  readonly served: ReadonlySet<string>;
  readonly forgotten: readonly string[];
  readonly notHeld?: readonly string[];
  readonly gone: ReadonlyMap<string, string>;
  readonly missing: ReadonlyMap<string, string>;
  readonly failed: readonly { readonly cellId: string; readonly error: string }[];
  readonly held: readonly string[];
  readonly recordedErased?: readonly string[];
  readonly observedErased?: readonly string[];
  readonly unlisted?: ReadonlyMap<string, ReadonlySet<string>>;
  readonly notFound?: readonly string[];
  readonly foundById?: readonly string[];
  readonly stillHeld?: readonly string[];
  readonly notKept?: string;
}

export type EveryMember<T> = { readonly [K in keyof T]-?: T[K] | undefined };
export const ruleCheckResult = (all: EveryMember<Omit<RuleCheckResult, "recordedErased">>): RuleCheckResult =>
  Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as unknown as RuleCheckResult;

interface SourceWrite {
  readonly sources: readonly EvidenceRef[];
  readonly read: readonly EvidenceRef[];
}

type OwnAnswer = { readonly kind: "found"; readonly commitment: string; readonly plaintext: string } | { readonly kind: "not-found" | "no-answer" | "refuses" };

export const BRAKE_HELD = "more than 20 originals were not found in SAIHM within 24 hours: what was built from them is hidden, not erased — were they erased? Report each one that was, with derivedStore.cascade(its id), or erase what was built from it, with derivedStore.erase(the summary's id)";
export const HELD_ORIGINAL = "one of more than 20 that SAIHM stopped listing within 24 hours: waits for your answer, or for SAIHM to show it again";
const HELD_READS = 8;
const SHOWN_AGAIN_CHECKS = 16;
const ERASED_WHEN_SHOWN = "SAIHM does not show it now: the order is kept, and it is erased as soon as SAIHM shows it again";

export const NO_PRINT = "SHM has no print of its original to compare with the text the summary was built from, and SAIHM did not vouch for that text in this check: hidden until one of them can (print the originals your summaries cite, or connect with list and read by id)";

const NOT_SURE = "SAIHM no longer shows it, nor more than 20 others, and has not answered yet for one that most of them were built from: asked again at the next check";

const NOT_OPENED = "SAIHM shows this summary again, and SHM has not read it since: what is built from it is hidden until it has";

const NEWER_CLIENT = "SAIHM's listing leaves out memories that only a newer SAIHM client can read, and it may be one of them: update that client";
const NOT_JUDGED = "SAIHM cannot be reached, and no check has judged this summary yet: hidden until one does";

const UNLISTED_STANDS = "the index no longer lists it and SAIHM could not be reached about it: its summary is served on SAIHM's last answer";

const COMMIT_READ_MS = 10_000;
const SETTLE_READ_MS = 10_000;

function emptyReport(erased: string): CascadeReport {
  return { erased, forgotten: [], refused: [], failed: [], notAttested: [] };
}

function withMissed(report: CascadeReport, missed: string | undefined): CascadeReport {
  if (missed === undefined || report.forgotten.includes(missed)) return report;
  return { ...report, refused: [...report.refused, { cellId: missed, reason: ERASED_WHEN_SHOWN }] };
}

function parseIssuer(text: string): string | undefined {
  try {
    return parseDerivedCell(text)?.issuer;
  } catch {
    return undefined;
  }
}

function inTime<T>(answer: Promise<T>, ms: number, why: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let withdraw: (() => void) | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${why} in time`)), Math.max(1, ms));
    withdraw = stepScope.getStore()?.onCut?.(() => reject(new StepCutError(`${why} before the session closed`)));
  });
  return Promise.race([answer, late]).finally(() => {
    clearTimeout(timer);
    withdraw?.();
  });
}

export interface StepBounds {
  readonly limitMs: number;
  open(): boolean;
  write<T>(op: () => Promise<T>): Promise<T>;
  over?(): boolean;
  beat?(): void;
  forgetting?(p: Promise<unknown>, cellId?: string, call?: Promise<unknown>): void;
  forgetOut?(cellId: string): boolean;
  cut?(): boolean;
  onCut?(end: () => void): () => void;
}

const stepScope = new AsyncLocalStorage<StepBounds | undefined>();

export function currentStep(): StepBounds | undefined {
  return stepScope.getStore();
}

export function withinStep<T>(bounds: StepBounds, fn: () => T): T {
  return stepScope.run(bounds, fn);
}

export function stepClosed(): boolean {
  const b = stepScope.getStore();
  return b !== undefined && !b.open();
}

function stepOver(step: StepBounds | undefined = stepScope.getStore()): boolean {
  return step !== undefined && (!step.open() || step.cut?.() === true);
}

export class StepCutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StepCutError";
  }
}

export class StepLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StepLimitError";
  }
}

export function stepBounded<T>(p: Promise<T>, why: string): Promise<T> {
  const step = stepScope.getStore();
  return step === undefined ? p : waitWithin(p, why, step, () => step.limitMs);
}

function waitWithin<T>(p: Promise<T>, why: string, step: StepBounds, limit: () => number): Promise<T> {
  const began = performance.now();
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let withdraw: (() => void) | undefined;
    const end = (): void => {
      clearTimeout(timer);
      withdraw?.();
    };
    const check = (): void => {
      const limitMs = limit();
      if (limitMs === Infinity) return;
      const left = limitMs - (performance.now() - began);
      if (left <= 0) {
        end();
        return reject(new StepLimitError(`${why} within ${limitMs} ms`));
      }
      timer = setTimeout(check, left);
    };
    check();
    withdraw = step.onCut?.(() => {
      clearTimeout(timer);
      reject(new StepCutError(`${why} before the session closed`));
    });
    p.then(
      (v) => {
        end();
        resolve(v);
      },
      (e: unknown) => {
        end();
        reject(e);
      },
    );
  });
}

const STEP_CLOSED = "the session closed before it was forgotten: left open, tried again at the next open";

const FORGET_CUT = "SAIHM had not answered its forget when the session closed: left open, settled at the next open";

const ORDERED = "an order: its erasure was reported to SHM";

const ROW4_NOTED = "not found in SAIHM, its listing omits it and a summary built from it is there (";
const row4Noted = (order: string | undefined): string | undefined => (order?.startsWith(ROW4_NOTED) === true ? order.slice(ROW4_NOTED.length, -1) : undefined);

const ANSWERED = "the developer's answer: ";

const FORGET_SHARED_MS = 2_000;
const FORGET_SHARED = "another order's forget of it did not erase it: left open, tried again at the next check";

async function endedWithin(ended: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([ended.then(() => true), new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), ms)))]).finally(() => clearTimeout(timer));
}

const FORGET_STILL_OUT = "its earlier forget has not been answered by SAIHM yet: no second one begins — left open, tried again at the next check";

const LEDGER_READS: ReadonlySet<PropertyKey> = new Set(["get", "all", "citing", "lineageOf", "retirements"]);

function stepLedger(ledger: MintedLedger): MintedLedger {
  return new Proxy(ledger, {
    get(target, key) {
      const v: unknown = Reflect.get(target, key, target);
      if (typeof v !== "function") return v;
      const f = v as (...a: unknown[]) => unknown;
      if (LEDGER_READS.has(key)) return (...a: unknown[]) => f.apply(target, a);
      return (...a: unknown[]) => {
        const b = stepScope.getStore();
        if (b === undefined) return f.apply(target, a);
        if (!b.open()) return Promise.reject(new Error(STEP_CLOSED));
        return b.write(async () => f.apply(target, a));
      };
    },
  });
}

const LEDGER_CALLS = ["add", "get", "all", "citing", "markForgotten", "updateSources", "dropOrders", "noteFound", "setErase", "noteAsked", "setJudged", "deleteForgotten", "reopen", "setAttestation", "setShareError"];
const LEDGER_TURN_MS = 5_000;
const ledgerScope = new AsyncLocalStorage<{ readonly ledger: MintedLedger; running: boolean }>();

function oneCallAtATime(ledger: MintedLedger): MintedLedger {
  const calls = [...LEDGER_CALLS, "persist"];
  if ([InMemoryMintedLedger, FileMintedLedger].some((own) => ledger instanceof own && calls.every((k) => Reflect.get(ledger, k) === Reflect.get(own.prototype, k)))) return ledger;
  let last: Promise<boolean> = Promise.resolve(true);
  const inTurn = <T>(call: () => Promise<T>): Promise<T> => {
    const within = ledgerScope.getStore();
    if (within?.ledger === ledger && within.running) return call();
    let over!: (ended: boolean) => void;
    const before = last;
    last = new Promise<boolean>((resolve) => (over = resolve));
    return before.then((ended) => {
      const step = stepScope.getStore();
      if (step?.over?.() === true) {
        over(ended);
        throw new Error(STEP_CLOSED);
      }
      const mine = { ledger, running: true };
      if (ended) step?.beat?.();
      const answer = ledgerScope.run(mine, call);
      const done = (): void => void (mine.running = false);
      void endedWithin(answer.then(done, done), LEDGER_TURN_MS).then(over);
      return answer;
    });
  };
  return new Proxy(ledger, {
    get(target, key) {
      const v: unknown = Reflect.get(target, key, target);
      if (typeof v !== "function") return v;
      const f = v as (...a: unknown[]) => Promise<unknown>;
      return LEDGER_CALLS.includes(key as string) ? (...a: unknown[]) => inTurn(async () => f.apply(target, a)) : (...a: unknown[]) => f.apply(target, a);
    },
  });
}

function parentsFirst(recs: readonly MintedRecord[]): MintedRecord[] {
  const byId = new Map(recs.map((r) => [r.cellId, r]));
  const out = new Set<MintedRecord>();
  const met = new Set<MintedRecord>();
  for (const from of recs) {
    const path = [from];
    for (let r = path.at(-1); r !== undefined; r = path.at(-1)) {
      met.add(r);
      const parent = r.sources.map((src) => byId.get(src.cellId)).find((p) => p !== undefined && !met.has(p));
      if (parent !== undefined) path.push(parent);
      else out.add(path.pop()!);
    }
  }
  return [...out];
}

function hourOf(order: string): number | undefined {
  const t = Date.parse(/\d{4}-\d\d-\d\dT[\d:.]+Z/.exec(order)?.[0] ?? "");
  return Number.isNaN(t) ? undefined : Math.floor(t / 3_600_000);
}

function withBuiltFrom(open: readonly MintedRecord[], start: readonly string[]): Set<string> {
  const reached = new Set(start);
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of open) if (!reached.has(r.cellId) && r.sources.some((src) => reached.has(src.cellId))) reached.add(r.cellId), (grew = true);
  }
  return reached;
}

function builtFrom(from: Iterable<MintedRecord>, of: ReadonlyMap<string, MintedRecord>): MintedRecord[] {
  const out = new Set<MintedRecord>(), due = of.size === 0 ? [] : [...from];
  for (let r = due.pop(); r !== undefined; r = due.pop()) {
    for (const src of r.sources) {
      const below = of.get(src.cellId);
      if (below !== undefined && !out.has(below)) out.add(below), due.push(below);
    }
  }
  return [...out];
}

const lostBelow = (all: readonly MintedRecord[]): MintedRecord[] => builtFrom(all.filter((r) => r.forgotten === undefined), new Map(all.filter(lostAtSaihm).map((r) => [r.cellId, r] as const)));

const withMeanwhile = (r: CascadeReport): CascadeReport => (r.meanwhile === undefined ? r : { ...r, forgotten: [...r.meanwhile, ...r.forgotten] });

async function allDone(runs: readonly Promise<unknown>[]): Promise<void> {
  const failed = (await Promise.allSettled(runs)).find((r) => r.status === "rejected");
  if (failed !== undefined) throw failed.reason;
}

async function eight<T>(items: readonly T[], f: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += 8) await Promise.all(items.slice(i, i + 8).map(f));
}

const CLOSED_LISTED = "closed earlier while SAIHM's index still lists it: opened again only when a read by id says it came from SAIHM's origin, or returns the version SAIHM's complete listing names";

const NAMES_US = "it names this agent as the one that saved it";

const DECIMAL_SEQ = /^\d+$/;

function listingDoesNotVouch(L: RuleListing, lists: boolean, cellId: string, read: OwnCellRead): string | undefined {
  if (!lists) return "this connection lists no versions to compare it with";
  if (!L.complete) return "this check's version listing did not complete";
  const v = L.version?.(cellId);
  if (v === undefined) return L.commitment(cellId) === undefined ? "this check's complete version listing does not name it" : "this check's version listing states no version to compare it with";
  if (v.seq === null || !DECIMAL_SEQ.test(v.seq)) return "this check's complete version listing names it with no seq";
  const same = DECIMAL_SEQ.test(read.seq) && BigInt(read.seq) === BigInt(v.seq) && read.commitment === v.commitment;
  return same ? undefined : "it holds another version than the one this check's complete version listing names";
}

const LABEL_QUERY_UNITS = 80;

function versionShown(e: IndexEntry): string {
  return `${e.epoch}|${e.byteSize}|${e.label}`;
}

function headOf(s: string, n: number): string {
  if (s.length <= n) return s;
  const last = s.charCodeAt(n - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? n - 1 : n);
}

interface RecallsOfCheck {
  readonly asked: Map<string, Promise<RecalledBody[]>>;
  readonly texts: Map<string, string>;
  readonly wanted: ReadonlySet<string>;
  failed?: string;
}

function isPending(r: MintedRecord): boolean {
  return r.forgotten !== undefined && r.attestation?.state === "pending";
}
