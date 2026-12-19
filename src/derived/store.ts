import { AsyncLocalStorage } from "node:async_hooks";
import type { IndexEntry, OwnCellRead, RecalledBody, SaihmPort, ShareRecipient, ShareScope } from "../saihm_client/types.js";
import type { ErasureListener } from "../erasure/bus.js";
import { verifyStandingAnswer, type EvidenceRef, type FingerprintLookup, type StandingVerdict } from "../standing/standing_answers.js";
import { contentFingerprint } from "../standing/content_fingerprint.js";
import { encodeDerivedCell, isDerivedLabel, parseDerivedCell, type DerivedItem, type DerivedKind, type DerivedOwnership } from "./codec.js";
import type { DestructionAttestation, DeveloperErase, ForgottenByRule, MintedLedger, MintedRecord } from "./ledger.js";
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
    this.ledger = stepLedger(ledger);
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
    };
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
    const bodies = await this.port.recallByQuery(headOf(entry.label, LABEL_QUERY_UNITS));
    const body = bodies.find((b) => b.cellId === cellId);
    return body === undefined ? undefined : parseDerivedCell(body.plaintext);
  }

  readonly onSourceErased: ErasureListener = async (erased: string): Promise<void> => {
    await this.cascade(erased);
  };

  readonly cascade = async (erased: string, why = "an order: its erasure was reported to SHM", at = new Date().toISOString()): Promise<CascadeReport> => {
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

  async erase(cellId: string, why = "the developer's answer: erase"): Promise<CascadeReport> {
    const rec = await this.ledger.get(cellId);
    if (rec === undefined || rec.forgotten !== undefined) throw new Error(`erase refused: ${cellId.slice(0, 12)}… is not an open summary of this store`);
    await this.recordAnswer(cellId, why);
    const report = await this.eraseReachable([cellId], new Map([[cellId, { why, rule: undefined }]]), cellId, false);
    this.publishReport(report);
    if (report.failed.length > 0) throw new AggregateError(report.failed.map((f) => new Error(`${f.cellId.slice(0, 12)}…: ${f.error}`)), `erase ${cellId.slice(0, 12)}…: ${report.failed.length} forget(s) FAILED`);
    return report;
  }

  async rebuilt(cellId: string, input: CommitInput): Promise<CommitReceipt & { readonly erased: CascadeReport }> {
    const rec = await this.ledger.get(cellId);
    if (rec === undefined || rec.forgotten !== undefined) throw new Error(`rebuilt refused: ${cellId.slice(0, 12)}… is not an open summary of this store`);
    const open = await this.list();
    const replaced = new Set([cellId]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const r of open) if (!replaced.has(r.cellId) && r.sources.some((src) => replaced.has(src.cellId))) replaced.add(r.cellId), (grew = true);
    }
    const from = input.sources.find((id) => replaced.has(id));
    if (from !== undefined) throw new Error(`rebuilt refused: the new summary is built from ${from.slice(0, 12)}…, which the rebuilt summary's erasure erases`);
    const receipt = await this.commit(input);
    const why = `the developer's answer: rebuilt as ${receipt.cellId}`;
    await this.recordAnswer(cellId, why);
    const erased = await this.eraseReachable([cellId], new Map([[cellId, { why, rule: undefined }]]), cellId, false);
    this.publishReport(erased);
    return { ...receipt, erased };
  }

  async deleteRecords(cellIds?: readonly string[]): Promise<{ readonly deleted: readonly string[]; readonly kept: readonly { readonly cellId: string; readonly reason: string }[] }> {
    if (this.ledger.deleteForgotten === undefined) throw new Error("deleteRecords: this ledger cannot delete records (no deleteForgotten)");
    const all = await this.ledger.all();
    const byId = new Map(all.map((r) => [r.cellId, r]));
    const cited = new Set(all.filter((r) => r.forgotten === undefined).flatMap((r) => r.sources.map((src) => src.cellId)));
    const since = Date.now() - BRAKE_WINDOW_MS;
    const deleted: string[] = [];
    const kept: { cellId: string; reason: string }[] = [];
    for (const id of cellIds ?? all.filter((r) => r.forgotten !== undefined).map((r) => r.cellId)) {
      const r = byId.get(id);
      const at = r?.forgotten?.at === undefined ? NaN : Date.parse(r.forgotten.at);
      if (r === undefined) kept.push({ cellId: id, reason: "no record of this store" });
      else if (r.forgotten === undefined) kept.push({ cellId: id, reason: "an open summary: its record is its erasure duty" });
      else if (r.attestation?.state === "pending") kept.push({ cellId: id, reason: "SAIHM has not attested its destruction yet: retried" });
      else if (cited.has(id)) kept.push({ cellId: id, reason: "an open summary is built from it" });
      else if (r.forgotten?.rule?.row === 4 && !(at <= since)) kept.push({ cellId: id, reason: "erased by row 4 less than 24 hours ago: the brake counts it" });
      else deleted.push(id);
    }
    if (deleted.length > 0) await this.ledger.deleteForgotten(deleted);
    return { deleted, kept };
  }

  private async recordAnswer(cellId: string, because: string): Promise<void> {
    const answer: DeveloperErase = { because, at: new Date().toISOString() };
    if (this.ledger.setErase !== undefined) await this.ledger.setErase(cellId, answer);
    else this.answers.set(cellId, answer);
  }

  get hidden(): ReadonlyMap<string, string> {
    return this.hiddenNow;
  }

  foundByMark(index: readonly IndexEntry[]): string[] {
    return this.markedOwn(index).map((e) => e.cellId);
  }

  private get sameAgent(): boolean {
    return this.port.agentIdHash === undefined || this.port.agentIdHash === this.issuer;
  }

  private markedOwn(index: readonly IndexEntry[]): IndexEntry[] {
    return this.sameAgent ? index.filter((e) => !e.forgotten && isDerivedLabel(e.label) && this.notOurs.get(e.cellId) !== versionShown(e)) : [];
  }

  async ruleCheck(input: RuleCheckInput): Promise<RuleCheckResult> {
    const entry = new Map(input.index.map((e) => [e.cellId, e]));
    const isLive = (id: string): boolean => entry.get(id)?.forgotten === false;
    const asks = this.port.recallOwn !== undefined;
    const sameAgent = this.sameAgent;
    const listing = this.port.listVersionsPage !== undefined;
    const canVouch = asks && listing && sameAgent;
    const L = input.listing;
    const seen: string[] = [];
    const unread = sameAgent ? await this.adopt(input.index, input.until, L, seen) : new Map<string, string>();
    const all = await this.ledger.all();
    const recs = all.filter((r) => r.forgotten === undefined);
    const erasedByShm = new Set(all.filter((r) => r.forgotten !== undefined).map((r) => r.cellId));
    const listSays = (src: EvidenceRef): ListSays => {
      if (!listing || !L.complete) return L.refused ? "refuses" : "incomplete";
      const c = L.commitment(src.cellId);
      if (c === undefined) return "omits";
      if (src.version === undefined) return "incomplete";
      return c === src.version ? "names-same" : "names-other";
    };
    const namedUnversioned = (src: EvidenceRef): boolean => src.version === undefined && listing && L.complete && L.commitment(src.cellId) !== undefined;
    const orderOf = (src: EvidenceRef): string | undefined =>
      src.order ?? this.orders.get(src.cellId) ?? (entry.get(src.cellId)?.forgotten === true ? "an order: a forgotten entry in the index" : erasedByShm.has(src.cellId) ? "built from a summary SHM erased" : undefined);
    const toAsk = new Set<string>();
    for (const r of recs) {
      for (const src of r.sources) {
        const ls = listSays(src);
        if (ls === "names-same") continue;
        if (asks && (orderOf(src) !== undefined || (canVouch && (src.version !== undefined || namedUnversioned(src))))) toAsk.add(src.cellId);
      }
    }
    const witnessed = canVouch && L.complete && (recs.some((r) => L.commitment(r.cellId) !== undefined) || recs.some((r) => r.sources.some((src) => src.version !== undefined && L.commitment(src.cellId) === src.version)));
    const selfGone = witnessed ? recs.filter((r) => L.commitment(r.cellId) === undefined).map((r) => r.cellId) : [];
    const answers = await this.askAll([...toAsk, ...selfGone], input.until);
    const byIdSays = (src: EvidenceRef): ByIdSays => {
      const a = answers.get(src.cellId);
      if (a === undefined) return !asks && orderOf(src) !== undefined && !isLive(src.cellId) ? "not-found" : "no-answer";
      if (a.kind !== "found") return a.kind;
      return a.commitment === src.version || this.sameText(src.fingerprint, a.plaintext, entry.get(src.cellId)?.label) === true ? "same" : "new";
    };
    const control = new Map<string, boolean>();
    for (const r of recs) {
      for (const src of r.sources) {
        if (control.has(src.cellId) || !canVouch || listSays(src) !== "omits" || byIdSays(src) !== "not-found") continue;
        const shown = recs.find((x) => x.sources.some((y) => y.cellId === src.cellId) && L.commitment(x.cellId) !== undefined);
        control.set(src.cellId, shown !== undefined && (await this.askAll([shown.cellId], input.until)).get(shown.cellId)?.kind === "found");
      }
    }
    const verdict = new Map<string, { effect: "serve" | "hide" | "erase"; why: string; rule?: ForgottenByRule }>();
    const rank = { serve: 0, hide: 1, erase: 2 } as const;
    const versions = new Map<string, EvidenceRef[]>();
    const missing = new Map<string, string>();
    const rows = new Map<string, Row>();
    for (const r of recs) for (const src of r.sources) rows.set(`${r.cellId}\u0000${src.cellId}`, ruleRow({ list: listSays(src), byId: byIdSays(src), order: orderOf(src) !== undefined, control: control.get(src.cellId) === true, vouch: canVouch && src.version !== undefined, index: isLive(src.cellId) }));
    const row4 = new Set(recs.flatMap((r) => r.sources.filter((src) => rows.get(`${r.cellId}\u0000${src.cellId}`) === 4).map((src) => src.cellId)));
    const since = Date.now() - BRAKE_WINDOW_MS;
    const recent = all.flatMap((r) => (r.forgotten?.rule?.row === 4 && r.forgotten.at !== undefined && Date.parse(r.forgotten.at) > since ? [r.forgotten.rule.original] : []));
    const braked = row4.size > 0 && new Set([...recent, ...row4]).size > BRAKE_ORIGINALS;
    const unprinted = new Map<string, Set<string>>();
    for (const r of recs) {
      let v: { effect: "serve" | "hide" | "erase"; why: string; rule?: ForgottenByRule } = { effect: "serve", why: rowReason(1) };
      const next: EvidenceRef[] = [];
      let changed = false;
      for (const src of r.sources) {
        const key = `${r.cellId}\u0000${src.cellId}`;
        const row = rows.get(key)!;
        let effect = braked && row === 4 ? "hide" : rowEffect(row);
        if (effect === "last") effect = this.lastAnswer.get(key) ?? (isLive(src.cellId) ? "serve" : "hide");
        else if (effect !== "erase") this.lastAnswer.set(key, effect);
        let noPrint = false;
        if (effect === "serve" && !this.printable(src.cellId)) {
          if (row === 1 || (row === 8 && this.unprintedNow.get(r.cellId)?.has(src.cellId) === true)) unprinted.set(r.cellId, (unprinted.get(r.cellId) ?? new Set<string>()).add(src.cellId));
          else {
            effect = "hide";
            noPrint = true;
          }
        }
        if (noPrint) missing.set(src.cellId, NO_PRINT);
        else if (effect !== "serve" && row !== 2 && row !== 10) missing.set(src.cellId, rowReason(row));
        const own = noPrint ? `original ${src.cellId}: ${NO_PRINT}` : braked && row === 4 ? `${BRAKE_HELD} (original ${src.cellId})` : `original ${src.cellId}: ${rowReason(row)}`;
        const parent = verdict.get(src.cellId);
        if (parent !== undefined && rank[parent.effect] > rank[effect]) effect = parent.effect;
        const why = parent !== undefined && parent.effect === effect && effect !== "serve" ? `built from ${src.cellId}, which ${parent.why}` : own;
        if (rank[effect] > rank[v.effect]) v = { effect, why, ...(effect === "erase" ? { rule: { row, original: src.cellId } } : {}) };
        let upd: EvidenceRef = src;
        const a = answers.get(src.cellId);
        if ((row === 1 || row === 2) && src.order !== undefined) {
          const { order: _void, ...rest } = upd;
          upd = rest;
          this.orders.delete(src.cellId);
        }
        if (row === 1 && a?.kind === "found" && byIdSays(src) === "same" && src.version !== a.commitment) upd = { ...upd, version: a.commitment };
        if (upd !== src) changed = true;
        next.push(upd);
      }
      if (changed) versions.set(r.cellId, next);
      const answer = r.erase ?? this.answers.get(r.cellId);
      if (answer !== undefined) v = { effect: "erase", why: answer.because };
      verdict.set(r.cellId, v);
    }
    for (const [id, srcs] of versions) await this.ledger.updateSources?.(id, srcs);
    const held: string[] = braked ? [...row4] : [];
    for (const id of selfGone) if (answers.get(id)?.kind === "not-found" && verdict.get(id)?.effect !== "erase") verdict.set(id, { effect: "erase", why: "SAIHM no longer holds this summary: its listing omits it and a read by id finds nothing" });
    const toErase = recs.filter((r) => verdict.get(r.cellId)?.effect === "erase").map((r) => r.cellId);
    const row4Due = [...new Set([...verdict.values()].flatMap((v) => (v.effect === "erase" && v.rule?.row === 4 ? [v.rule.original] : [])))];
    if (row4Due.length > 0) await this.recordOrders(row4Due, `not found in SAIHM, its listing omits it and a summary built from it is there (${new Date().toISOString()})`);
    const reasons = new Map([...verdict].filter(([, v]) => v.effect === "erase").map(([id, v]) => [id, { why: v.why, rule: v.rule }] as const));
    const report = toErase.length === 0 ? emptyReport("") : await this.eraseReachable(toErase, reasons, "", witnessed, entry);
    if (toErase.length > 0) this.publishReport(report);
    const hidden = new Map<string, string>();
    const served = new Set<string>();
    const forgotten = new Set(report.forgotten);
    for (const [id, v] of verdict) {
      if (forgotten.has(id)) continue;
      if (v.effect === "serve") served.add(id);
      else hidden.set(id, v.effect === "erase" ? `${v.why}; erase not confirmed yet, tried again at the next check` : v.why);
    }
    for (const [id, why] of unread) if (!hidden.has(id) && !served.has(id) && !forgotten.has(id)) hidden.set(id, why);
    this.hiddenNow = hidden;
    this.unprintedNow = unprinted;
    const gone = new Map<string, string>();
    for (const o of row4Due) gone.set(o, rowReason(4));
    const recordedErased = (await this.ledger.all()).filter((r) => r.forgotten !== undefined).map((r) => r.cellId);
    return { hidden, served, forgotten: report.forgotten, gone, missing, failed: report.failed, held, recordedErased, observedErased: seen };
  }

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
  private readonly answers = new Map<string, DeveloperErase>();

  private async recordOrders(originals: readonly string[], why: string): Promise<void> {
    const ids = new Set(originals);
    for (const r of await this.list()) {
      if (!r.sources.some((src) => ids.has(src.cellId) && src.order === undefined)) continue;
      if (this.ledger.updateSources === undefined) {
        for (const id of ids) this.orders.set(id, why);
        continue;
      }
      await this.ledger.updateSources(r.cellId, r.sources.map((src) => (ids.has(src.cellId) && src.order === undefined ? { ...src, order: why } : src)));
    }
  }

  private async adopt(index: readonly IndexEntry[], until: number, listing: RuleListing, seen: string[]): Promise<Map<string, string>> {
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
    if (ask.length === 0) return unread;
    const found: MintedRecord[] = [];
    const recalls: RecallsOfCheck = { asked: new Map(), texts: new Map(), wanted: new Set(ask.map((x) => x.e.cellId)) };
    await eight(ask, async ({ e, closed }) => {
      const r = await this.readMarked(e, until, closed ? listing : undefined, recalls);
      if (r.kind !== "not-ours") this.notOurs.delete(e.cellId);
      if (r.kind === "ours") found.push({ cellId: e.cellId, kind: r.item.kind, sources: r.item.sources, derivedAtEpoch: r.item.derivedAtEpoch, ownership: r.item.ownership, ...(r.item.retires !== undefined ? { retires: r.item.retires } : {}) });
      else if (r.kind === "not-ours") this.notOurs.set(e.cellId, versionShown(e));
      else if (!closed) unread.set(e.cellId, `found by its mark, not judged yet: ${r.kind === "absent" ? "SAIHM does not find it by id" : r.why} — hidden, read again at the next check`);
      else if (r.kind === "unread") unread.set(e.cellId, `${CLOSED_LISTED} (${r.why}) — hidden, asked again at the next check`);
      else if (r.kind === "absent") {
        seen.push(e.cellId);
      }
    });
    for (const rec of found) {
      const was = await this.ledger.get(rec.cellId);
      if (was === undefined) await this.ledger.add(rec);
      else if (was.forgotten !== undefined && !isPending(was)) await this.ledger.reopen!(rec);
    }
    return unread;
  }

  private async readMarked(e: IndexEntry, until: number, closed: RuleListing | undefined, recalls: RecallsOfCheck): Promise<{ readonly kind: "ours"; readonly item: DerivedItem } | { readonly kind: "not-ours" } | { readonly kind: "absent" } | { readonly kind: "unread"; readonly why: string }> {
    const late = (): boolean => performance.now() >= until;
    const asks = this.port.recallOwn !== undefined;
    const originOnly = closed !== undefined;
    let text: string | undefined = asks ? undefined : recalls.texts.get(e.cellId);
    if (text === undefined && late()) return { kind: "unread", why: "the check's time ran out before it was read" };
    const why: string[] = [];
    if (asks) {
      try {
        const a = await this.readOwn(e.cellId, until - performance.now());
        const unvouched = closed !== undefined && a.found !== null && a.servedBy === undefined ? listingDoesNotVouch(closed, this.port.listVersionsPage !== undefined, e.cellId, a.found) : "not asked";
        const origin = originOnly ? a.servedBy === "origin" || unvouched === undefined : (a.servedBy ?? "origin") === "origin";
        const copy = a.servedBy === undefined ? "an answer naming no copy" : "a replica";
        if (a.found === null && origin) return { kind: "absent" };
        if (a.found === null) why.push(`${copy} did not find it by id`);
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
            answer = inTime(this.port.recallByQuery(q), until - performance.now());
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
    if (text === undefined) return { kind: "unread", why: why.join("; ") };
    let item: DerivedItem | undefined;
    try {
      item = parseDerivedCell(text);
    } catch (err) {
      return { kind: "unread", why: `its text carries SHM's mark but does not parse (${(err as Error).message})` };
    }
    return item !== undefined && item.issuer === this.issuer ? { kind: "ours", item } : { kind: "not-ours" };
  }

  private async askAll(ids: readonly string[], until: number): Promise<Map<string, OwnAnswer>> {
    const out = new Map<string, OwnAnswer>();
    if (this.port.recallOwn === undefined) return out;
    let stop: "no-answer" | "refuses" | undefined;
    await eight([...new Set(ids)], async (id) => {
      if (stop !== undefined || performance.now() >= until) return void out.set(id, { kind: stop ?? "no-answer" });
      try {
        const a = await this.readOwn(id, until - performance.now());
        out.set(id, (a.servedBy ?? "origin") !== "origin" ? { kind: "no-answer" } : a.found === null ? { kind: "not-found" } : { kind: "found", commitment: a.found.commitment, plaintext: a.found.plaintext });
      } catch (e) {
        stop = refusedBySaihm(e) ? "refuses" : "no-answer";
        out.set(id, { kind: stop });
      }
    });
    return out;
  }

  private readOwn(id: string, ms: number): ReturnType<NonNullable<SaihmPort["recallOwn"]>> {
    return inTime(this.port.recallOwn!(id), ms);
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
    const citing = (await this.list()).filter((r) => r.sources.some((src) => originals.includes(src.cellId)));
    if (citing.length === 0) return emptyReport(erased);
    const index = await stepBounded(this.port.readIndex(), "the index was not read");
    const entry = new Map(index.map((e) => [e.cellId, e]));
    const answers = await this.askAll(originals, performance.now() + SETTLE_READ_MS);
    const due: string[] = [];
    const waiting: { cellId: string; reason: string }[] = [];
    for (const o of originals) {
      const a = answers.get(o);
      const live = entry.get(o)?.forgotten === false;
      const says = a !== undefined ? a.kind : this.port.recallOwn === undefined ? (live ? "no-answer" : "not-found") : "no-answer";
      if (says === "found") {
        await this.clearOrder(o);
        continue;
      }
      if (says === "not-found") due.push(o);
      else for (const r of citing) if (r.sources.some((src) => src.cellId === o)) waiting.push({ cellId: r.cellId, reason: `its original ${o.slice(0, 12)}… ${live ? "is listed live" : "could not be confirmed erased"}: not forgotten on this order yet — erased once SAIHM confirms` });
    }
    const reasons = new Map<string, { why: string; rule: ForgottenByRule | undefined }>();
    for (const o of due) for (const r of citing) if (r.sources.some((src) => src.cellId === o) && !reasons.has(r.cellId)) reasons.set(r.cellId, { why: `original ${o}: ${rowReason(3)}`, rule: { row: 3, original: o } });
    const report = due.length === 0 ? emptyReport(erased) : await this.eraseReachable([...reasons.keys()], reasons, erased, false, entry);
    return { ...report, refused: [...report.refused, ...waiting] };
  }

  private async clearOrder(original: string): Promise<void> {
    this.orders.delete(original);
    for (const r of await this.list()) {
      if (!r.sources.some((src) => src.cellId === original && src.order !== undefined)) continue;
      await this.ledger.updateSources?.(r.cellId, r.sources.map((src) => (src.cellId === original ? (({ order: _o, ...rest }) => rest)(src) : src)));
    }
  }

  private async eraseReachable(start: readonly string[], reasons: ReadonlyMap<string, { readonly why: string; readonly rule: ForgottenByRule | undefined }>, erased: string, witnessed: boolean, known?: ReadonlyMap<string, IndexEntry>): Promise<CascadeReport> {
    const open = await this.list();
    const reached = new Set(start);
    for (let grew = true; grew; ) {
      grew = false;
      for (const r of open) if (!reached.has(r.cellId) && r.sources.some((src) => reached.has(src.cellId))) reached.add(r.cellId), (grew = true);
    }
    const forgotten: string[] = [];
    const refused: { cellId: string; reason: string }[] = [];
    const failed: { cellId: string; error: string }[] = [];
    const notAttested: string[] = [];
    const usedWhy = new Map<string, string>();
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
    for (const r of [...open].reverse()) {
      const { cellId } = r;
      if (!reached.has(cellId)) continue;
      if (step !== undefined && !step.open()) {
        refused.push({ cellId, reason: STEP_CLOSED });
        continue;
      }
      const why = reasons.get(cellId) ?? { why: `built from ${r.sources.find((src) => reached.has(src.cellId))?.cellId ?? "an erased summary"}, which is erased`, rule: undefined };
      usedWhy.set(cellId, why.why);
      const e = entry.get(cellId);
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
        if (a instanceof Error) {
          failed.push({ cellId, error: `not in this index read, and the read by id failed: ${a.message}` });
          continue;
        }
        if (a.found !== null && parseIssuer(a.found.plaintext) !== this.issuer) {
          refused.push({ cellId, reason: "ledger names it but SAIHM's text of it is not this agent's summary — not forgotten" });
          continue;
        }
      }
      const at = new Date().toISOString();
      try {
        if (step !== undefined && !step.open()) {
          refused.push({ cellId, reason: STEP_CLOSED });
          continue;
        }
        if (step?.forgetOut?.(cellId) === true) {
          refused.push({ cellId, reason: FORGET_STILL_OUT });
          continue;
        }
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
          this.answers.delete(cellId);
          if (unattested) notAttested.push(cellId);
        } else if (notFound && (witnessed || e?.forgotten === true)) {
          await this.ledger.markForgotten(cellId, r.derivedAtEpoch, `${why.why}; SAIHM no longer held it (its forget answered not-found ${said})`, undefined, { at, ...(why.rule !== undefined ? { rule: why.rule } : {}) });
          forgotten.push(cellId);
        } else {
          refused.push({ cellId, reason: `its forget was not answered as erased (${receipt?.reason ?? "no reason stated"}): left open, tried again` });
        }
      } catch (err) {
        failed.push({ cellId, error: (err as Error).message });
      }
    }
    const because: Record<string, string> = {};
    for (const id of forgotten) because[id] = usedWhy.get(id) ?? "built from an erased summary";
    return { erased, forgotten, refused, failed, notAttested, ...(forgotten.length > 0 ? { because } : {}) };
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
}

export interface RuleListing {
  readonly complete: boolean;
  readonly refused: boolean;
  commitment(cellId: string): string | undefined;
  version?(cellId: string): { readonly seq: string | null; readonly commitment: string } | undefined;
}

export interface RuleCheckResult {
  readonly hidden: ReadonlyMap<string, string>;
  readonly served: ReadonlySet<string>;
  readonly forgotten: readonly string[];
  readonly gone: ReadonlyMap<string, string>;
  readonly missing: ReadonlyMap<string, string>;
  readonly failed: readonly { readonly cellId: string; readonly error: string }[];
  readonly held: readonly string[];
  readonly recordedErased?: readonly string[];
  readonly observedErased?: readonly string[];
}

type OwnAnswer = { readonly kind: "found"; readonly commitment: string; readonly plaintext: string } | { readonly kind: "not-found" | "no-answer" | "refuses" };

export const BRAKE_HELD = "more than 20 originals were not found in SAIHM within 24 hours: hidden, not erased — were they erased? Report each erased (an order), or erase the summary (derivedStore.erase)";

export const NO_PRINT = "SHM has no print of its original to compare with the text the summary was built from, and SAIHM did not vouch for that text in this check: hidden until one of them can (print the originals your summaries cite, or connect with list and read by id)";

const COMMIT_READ_MS = 10_000;
const SETTLE_READ_MS = 10_000;

function emptyReport(erased: string): CascadeReport {
  return { erased, forgotten: [], refused: [], failed: [], notAttested: [] };
}

function parseIssuer(text: string): string | undefined {
  try {
    return parseDerivedCell(text)?.issuer;
  } catch {
    return undefined;
  }
}

function inTime<T>(answer: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("SAIHM did not answer in time")), Math.max(1, ms));
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

export interface StepBounds {
  readonly limitMs: number;
  open(): boolean;
  write<T>(op: () => Promise<T>): Promise<T>;
  forgetting?(p: Promise<unknown>, cellId?: string, call?: Promise<unknown>): void;
  forgetOut?(cellId: string): boolean;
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

export class StepLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StepLimitError";
  }
}

export function stepBounded<T>(p: Promise<T>, why: string): Promise<T> {
  const step = stepScope.getStore();
  if (step === undefined) return p;
  const began = performance.now();
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = (): void => {
      const limitMs = step.limitMs;
      const left = limitMs - (performance.now() - began);
      if (left <= 0) return reject(new StepLimitError(`${why} within ${limitMs} ms`));
      timer = setTimeout(check, left);
    };
    check();
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

const STEP_CLOSED = "the session closed before it was forgotten: left open, tried again at the next open";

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

async function eight<T>(items: readonly T[], f: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += 8) await Promise.all(items.slice(i, i + 8).map(f));
}

const CLOSED_LISTED = "closed earlier while SAIHM's index still lists it: opened again only when a read by id says it came from SAIHM's origin, or returns the version SAIHM's complete listing names";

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
