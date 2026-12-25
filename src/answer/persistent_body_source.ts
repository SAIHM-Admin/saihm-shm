import type { RecalledBody } from "../saihm_client/types.js";
import type { BodyStore } from "../store/body_store.js";
import { SessionClosedError } from "../retrieval/session_closed.js";
import { SupersedeLedger, listedDiffers, matchesListed, sharesStatedField, type VersionFloors } from "./supersede.js";
import { PARTIAL_BODY_TTL_MS, unlessOut, unstatedText, type UnstatedCandidate, type UnstatedTextBound } from "./caching_body_source.js";
import type { BodyFetchHint, BodySource, ErasableBodySource, ServeStep } from "./types.js";

export interface VersionTie {
  readonly labelHash: string;
  readonly epoch: number;
  readonly byteSize: number;
}

export interface VersionView {
  tieOf(cellId: string): VersionTie | undefined;
  listedOf?(cellId: string): { readonly seq: string | null; readonly commitment: string } | undefined;
}

export { listedDiffers };

function listingRefuses(copy: { readonly seq?: string | undefined; readonly commitment?: string | undefined }, listed: { readonly seq: string | null; readonly commitment: string } | undefined): boolean {
  if (listed === undefined) return false;
  return !matchesListed(copy, listed);
}

export function sameTie(a: VersionTie | undefined, b: VersionTie | undefined): boolean {
  return a !== undefined && b !== undefined && a.labelHash === b.labelHash && a.epoch === b.epoch && a.byteSize === b.byteSize;
}

const TIE_MARK = "\u0000SHM-AT-REST-TIE-1\u0000";
const HEX64 = /^[0-9a-f]{64}$/;
const DECIMAL = /^\d+$/;

function wrapTied(tie: VersionTie, body: RecalledBody): string {
  const head = {
    l: tie.labelHash, e: tie.epoch, b: tie.byteSize,
    ...(body.seq !== undefined && DECIMAL.test(body.seq) ? { s: body.seq } : {}),
    ...(body.commitment !== undefined && HEX64.test(body.commitment) ? { c: body.commitment } : {}),
  };
  return `${TIE_MARK}${JSON.stringify(head)}\n${body.plaintext}`;
}

function unwrapTied(stored: string): { readonly tie: VersionTie; readonly seq?: string; readonly commitment?: string; readonly plaintext: string } | { readonly untied: string } {
  if (!stored.startsWith(TIE_MARK)) return { untied: stored };
  const nl = stored.indexOf("\n", TIE_MARK.length);
  if (nl === -1) return { untied: stored };
  let head: unknown;
  try {
    head = JSON.parse(stored.slice(TIE_MARK.length, nl));
  } catch {
    return { untied: stored };
  }
  const h = head as { l?: unknown; e?: unknown; b?: unknown; s?: unknown; c?: unknown } | null;
  if (h === null || typeof h !== "object" || typeof h.l !== "string" || !HEX64.test(h.l) || typeof h.e !== "number" || !Number.isFinite(h.e) || typeof h.b !== "number" || !Number.isFinite(h.b)) return { untied: stored };
  if (h.s !== undefined && (typeof h.s !== "string" || !DECIMAL.test(h.s))) return { untied: stored };
  if (h.c !== undefined && (typeof h.c !== "string" || !HEX64.test(h.c))) return { untied: stored };
  return {
    tie: { labelHash: h.l, epoch: h.e, byteSize: h.b },
    ...(typeof h.s === "string" ? { seq: h.s } : {}),
    ...(typeof h.c === "string" ? { commitment: h.c } : {}),
    plaintext: stored.slice(nl + 1),
  };
}

function versionOf(v: { readonly seq?: string | undefined; readonly commitment?: string | undefined }): { seq?: string; commitment?: string } {
  return {
    ...(v.seq !== undefined && DECIMAL.test(v.seq) ? { seq: v.seq } : {}),
    ...(v.commitment !== undefined && HEX64.test(v.commitment) ? { commitment: v.commitment } : {}),
  };
}

export interface AtRestReconcile {
  readonly listed: number;
  readonly kept: number;
  readonly notLive: number;
  readonly untied: number;
  readonly stale: number;
  readonly distrusted: number;
  readonly unverified: number;
  readonly errors: number;
  readonly deleteFailures: number;
  readonly listFailed: boolean;
  readonly unprovable: number;
  readonly untold?: { readonly count: number; readonly reason: string };
}

export interface PersistentBodySourceOptions {
  readonly onServed?: (step: ServeStep, ms: number) => void;
  readonly clock?: () => number;
  readonly versions?: VersionView;
  readonly floors?: VersionFloors;
  readonly onTextChanged?: (cellId: string) => void;
}

export interface PersistentBodyStats {
  readonly atRestHits: number;
  readonly misses: number;
  readonly filled: number;
  readonly skippedPartial: number;
  readonly storeErrors: number;
  readonly unmappable: number;
  readonly olderNotWritten: number;
  readonly versionRefused: number;
  readonly untiedNotWritten: number;
  readonly orphanTempsRemoved: number;
  readonly orphanTempFailures: number;
  readonly unstatedExpired?: number;
  readonly closedNotWritten?: number;
  readonly writesAfterClose?: number;
}

export interface WarmFillResult {
  readonly attempted: number;
  readonly filled: number;
  readonly skippedPartial: number;
  readonly errors: number;
}

export type PersistOutcome = "filled" | "partial" | "erased" | "error" | "unmappable" | "superseded" | "untied" | "closed";
type FillOutcome = PersistOutcome;

interface FetchMark {
  readonly since: number;
  readonly floorSince: number;
  readonly ties: ReadonlyMap<string, VersionTie | undefined> | undefined;
  readonly at?: number;
}

export class PersistentBodySource implements ErasableBodySource {
  private readonly erased = new Set<string>();
  private readonly superseded = new SupersedeLedger();
  private readonly unlinkOwed = new Set<string>();
  private priorHeld = false;
  private readonly writtenHere = new Set<string>();
  private readonly atRest = new Map<string, { readonly seq?: string; readonly commitment?: string }>();
  private atRestHits = 0;
  private misses = 0;
  private filled = 0;
  private skippedPartial = 0;
  private storeErrors = 0;
  private unmappable = 0;
  private olderNotWritten = 0;
  private versionRefused = 0;
  private untiedNotWritten = 0;
  private readonly fetchedAt = new Map<string, number>();
  private readonly servedFetchedAt = new WeakMap<RecalledBody, number>();
  private bound: UnstatedTextBound | undefined;
  private unstatedExpired = 0;

  constructor(
    private readonly inner: BodySource,
    private readonly store: BodyStore,
    private readonly opts: PersistentBodySourceOptions = {},
  ) {}

  private fenced = false;
  private shut = false;
  private readonly writing = new Set<Promise<unknown>>();
  private closedNotWritten = 0;
  private writesAfterClose = 0;

  fence(): void {
    this.fenced = true;
  }

  async settleWrites(): Promise<void> {
    this.fenced = true;
    for (;;) {
      while (this.writing.size > 0) await Promise.allSettled([...this.writing]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (this.writing.size === 0) break;
    }
    this.shut = true;
  }

  private write<T>(op: () => Promise<T>): Promise<T> {
    if (this.shut) {
      this.writesAfterClose++;
      return Promise.reject(new SessionClosedError("PersistentBodySource: a store write after close()"));
    }
    const p = op();
    this.writing.add(p);
    const done = (): void => {
      this.writing.delete(p);
    };
    p.then(done, done);
    return p;
  }

  private refused(cellId: string): boolean {
    return this.opts.floors !== undefined ? this.opts.floors.refuses(cellId) : this.erased.has(cellId);
  }

  private mark(ids: readonly string[]): FetchMark {
    const v = this.opts.versions;
    return {
      since: this.superseded.stamp(),
      floorSince: this.opts.floors?.stamp() ?? 0,
      ties: v === undefined ? undefined : new Map(ids.map((id) => [id, v.tieOf(id)] as const)),
      at: (this.opts.clock ?? (() => performance.now()))(),
    };
  }

  boundUnstated(bound: UnstatedTextBound | undefined): void {
    this.bound = bound;
  }

  fetchedAtOf(cellId: string): number | undefined {
    return this.fetchedAt.get(cellId);
  }

  fetchedAtOfServed(body: RecalledBody): number | undefined {
    return this.servedFetchedAt.get(body);
  }

  private pastBound(cellId: string, copy: RecalledBody, now: number): boolean {
    if (!this.beyondBound(cellId, copy, now)) return false;
    this.unstatedExpired++;
    return true;
  }

  private askBehind(asked: readonly string[], now: number): void {
    for (const id of asked) {
      if (now - (this.behindAt.get(id) ?? Number.NEGATIVE_INFINITY) < PARTIAL_BODY_TTL_MS) continue;
      this.behindAt.set(id, now);
      this.owedAsks.add(id);
    }
    if (this.askingBehind || this.fenced || this.owedAsks.size === 0) return;
    const ids = [...this.owedAsks];
    this.owedAsks.clear();
    this.landBehind(ids, this.inner.fetchByIds(ids), this.mark(ids), now);
  }

  private landBehind(ids: readonly string[], asking: Promise<readonly RecalledBody[]>, m: FetchMark, now: number): void {
    this.askingBehind = true;
    void asking
      .then(async (fetched) => {
        const full = new Map(fetched.filter((b) => b.partial !== true && this.servable(b, m)).map((b) => [b.cellId, b] as const));
        for (const id of ids) {
          if (full.has(id)) continue;
          if (this.bound?.stands?.(id) === true) this.bound.missed?.(id);
          else this.declined.add(id);
        }
        const later = new Set<string>();
        const done = await Promise.all(
          [...full.values()].map(async (b) => {
            const was = await this.readCopy(b.cellId, []).catch(() => undefined);
            const outcome = await this.fill(b, m, later);
            if (outcome === "filled" && was !== undefined && was.partial !== true && was.plaintext !== b.plaintext) {
              try {
                this.opts.onTextChanged?.(b.cellId);
              } catch {
              }
            }
            return [b.cellId, outcome] as const;
          }),
        );
        for (const o of await this.undoAll(later, done)) this.recordFill(o);
      })
      .catch(() => undefined)
      .finally(() => {
        this.askingBehind = false;
        this.askBehind([], now);
      });
  }
  private askingBehind = false;
  private readonly owedAsks = new Set<string>();
  private readonly behindAt = new Map<string, number>();
  private readonly declined = new Set<string>();

  private beyondBound(cellId: string, copy: UnstatedCandidate, now: number): boolean {
    const bound = this.bound;
    if (bound === undefined || !unstatedText(copy, bound)) return false;
    const at = this.fetchedAt.get(cellId);
    return !(at !== undefined && now - at < bound.ms);
  }

  expiredUnderBound(cellId: string): boolean {
    if (this.bound === undefined) return false;
    return this.beyondBound(cellId, { cellId, ...(this.atRest.get(cellId) ?? {}) }, (this.opts.clock ?? (() => performance.now()))());
  }

  private servable(b: RecalledBody, m: FetchMark): boolean {
    const f = this.opts.floors;
    if (f === undefined) return true;
    if (!f.serves(b, m.floorSince)) return false;
    f.observe(b.cellId, b.seq);
    return true;
  }

  private async readCopy(id: string, drops: string[]): Promise<RecalledBody | undefined> {
    const rec = await this.store.get(id);
    if (rec === undefined) return undefined;
    const got = unwrapTied(rec.plaintext);
    const v = this.opts.versions;
    if (v === undefined) {
      return "untied" in got ? rec : { ...rec, plaintext: got.plaintext, ...versionOf(got) };
    }
    if ("untied" in got || !sameTie(got.tie, v.tieOf(id)) || listingRefuses(versionOf(got), v.listedOf?.(id))) {
      this.versionRefused++;
      this.dropRecord(id);
      drops.push(id);
      return undefined;
    }
    this.atRest.set(id, versionOf(got));
    return { cellId: rec.cellId, plaintext: got.plaintext, epoch: rec.epoch, tier: rec.tier, ...versionOf(got) };
  }

  versionsAtRest(): ReadonlyMap<string, { readonly seq?: string; readonly commitment?: string }> {
    return this.atRest;
  }

  async fetchByIds(cellIds: readonly string[], hint?: BodyFetchHint): Promise<RecalledBody[]> {
    const uniq: string[] = [];
    const seen = new Set<string>();
    for (const id of cellIds) {
      if (!seen.has(id)) {
        seen.add(id);
        uniq.push(id);
      }
    }

    const clock = this.opts.clock ?? (() => performance.now());
    const t0 = clock();
    const atRestMark = this.mark([]);
    const drops: string[] = [];
    const stored = await Promise.all(
      uniq.map(async (id) => {
        if (this.refused(id) || this.unlinkOwed.has(id)) return undefined;
        if (this.priorHeld && !this.writtenHere.has(id)) return undefined;
        try {
          return await this.readCopy(id, drops);
        } catch {
          this.storeErrors++;
          return undefined;
        }
      }),
    );
    if (drops.length > 0) this.storeErrors += (await this.deleteAll(drops, (id) => this.writtenHere.has(id))).size;
    const ownMs = clock() - t0;
    const resolved = new Map<string, RecalledBody>();
    const staleCopies = new Map<string, string>();
    const boundCopies = new Map<string, RecalledBody>();
    const behind: string[] = [];
    const markOf = new Map<string, FetchMark>();
    const missing: string[] = [];
    for (let i = 0; i < uniq.length; i++) {
      const id = uniq[i]!;
      if (this.refused(id)) continue;
      const hit = stored[i];
      const past = hit !== undefined && this.pastBound(id, hit, t0);
      const stands = past && hint?.behind !== true && this.bound?.out?.(id) === true && !this.declined.has(id);
      if (hit !== undefined && (!past || stands) && this.servable(hit, atRestMark)) {
        this.atRestHits++;
        resolved.set(id, hit);
        markOf.set(id, atRestMark);
        const at = this.fetchedAt.get(id);
        if (at !== undefined || stands) this.servedFetchedAt.set(hit, at ?? Number.NEGATIVE_INFINITY);
        if (stands) behind.push(id);
      } else {
        this.misses++;
        missing.push(id);
        if (hit !== undefined && hit.partial !== true) staleCopies.set(id, hit.plaintext);
        if (hit !== undefined && past) boundCopies.set(id, hit);
      }
    }

    if (resolved.size > 0) this.served("own", ownMs);
    if (behind.length > 0) this.askBehind(behind, t0);

    if (missing.length > 0) {
      const t1 = clock();
      const m = this.mark(missing);
      const asking = this.inner.fetchByIds(missing, hint);
      const copiesOnly = hint?.behind !== true && missing.every((id) => boundCopies.has(id) && !this.declined.has(id));
      const answered = copiesOnly ? await unlessOut(asking, () => missing.every((id) => this.bound?.out?.(id) === true)) : await asking;
      if (answered === undefined) this.landBehind(missing, asking, m, t0);
      const fetched = answered ?? [];
      if (fetched.length > 0) this.served("inner", clock() - t1);
      const toFill = new Map<string, RecalledBody>();
      for (const b of fetched) {
        if (!this.servable(b, m)) continue;
        const was = staleCopies.get(b.cellId);
        if (was !== undefined && b.partial !== true && was !== b.plaintext) {
          try {
            this.opts.onTextChanged?.(b.cellId);
          } catch {
          }
        }
        resolved.set(b.cellId, b);
        markOf.set(b.cellId, m);
        toFill.set(b.cellId, b);
      }
      if (boundCopies.size > 0 && this.bound?.stands !== undefined) {
        for (const [id, copy] of boundCopies) {
          const got = resolved.get(id);
          if ((got !== undefined && got.partial !== true) || this.declined.has(id)) continue;
          if (answered !== undefined && !this.bound.stands(id)) {
            this.declined.add(id);
            continue;
          }
          if (this.refused(id) || !this.servable(copy, atRestMark)) continue;
          resolved.set(id, copy);
          markOf.set(id, atRestMark);
          this.servedFetchedAt.set(copy, this.fetchedAt.get(id) ?? Number.NEGATIVE_INFINITY);
          if (answered !== undefined) this.bound.missed?.(id);
        }
      }
      const fills: Promise<readonly [string, FillOutcome]>[] = [];
      const later = new Set<string>();
      for (const b of toFill.values()) fills.push(this.fill(b, m, later).then((o) => [b.cellId, o] as const));
      for (const o of await this.undoAll(later, await Promise.all(fills))) this.recordFill(o);
      for (const [id, b] of resolved) if (markOf.get(id) === atRestMark && !this.superseded.admits(b, atRestMark.since)) resolved.delete(id);
    }

    const f = this.opts.floors;
    if (f !== undefined) for (const [id, b] of resolved) if (!f.serves(b, (markOf.get(id) ?? atRestMark).floorSince)) resolved.delete(id);
    if (f === undefined) for (const id of [...resolved.keys()]) if (this.erased.has(id)) resolved.delete(id);

    return cellIds.map((id) => resolved.get(id)).filter((b): b is RecalledBody => b !== undefined);
  }

  async warmFill(cellIds: readonly string[]): Promise<WarmFillResult> {
    const targets = [...new Set(cellIds)].filter((id) => !this.refused(id));
    if (targets.length === 0) return { attempted: 0, filled: 0, skippedPartial: 0, errors: 0 };
    const m = this.mark(targets);
    const fetched = (await this.inner.fetchByIds(targets)).filter((b) => this.servable(b, m));
    const toFill = [...new Map(fetched.map((b) => [b.cellId, b] as const)).values()];
    let filled = 0;
    let skippedPartial = 0;
    let errors = 0;
    const later = new Set<string>();
    for (const o of await this.undoAll(later, await Promise.all(toFill.map((b) => this.fill(b, m, later).then((x) => [b.cellId, x] as const))))) {
      this.recordFill(o);
      if (o === "filled") filled++;
      else if (o === "partial") skippedPartial++;
      else if (o === "error") errors++;
    }
    return { attempted: targets.length, filled, skippedPartial, errors };
  }

  async persist(body: RecalledBody, since: number = this.superseded.stamp(), fetchedAt?: number): Promise<PersistOutcome> {
    const m: FetchMark = {
      since, floorSince: this.opts.floors?.stamp() ?? 0, ties: this.opts.versions === undefined ? undefined : new Map([[body.cellId, this.opts.versions.tieOf(body.cellId)]]),
      ...(fetchedAt !== undefined ? { at: fetchedAt } : {}),
    };
    const o = this.servable(body, m) ? await this.fill(body, m) : "erased";
    this.recordFill(o);
    return o;
  }

  stamp(): number {
    return this.superseded.stamp();
  }

  async supersede(cellId: string, seq?: string): Promise<void> {
    this.superseded.supersede(cellId, seq);
    this.unlinkOwed.add(cellId);
    this.dropRecord(cellId);
    await this.write(() => this.store.delete(cellId));
    this.unlinkOwed.delete(cellId);
  }

  async evict(cellId: string): Promise<void> {
    this.unlinkOwed.add(cellId);
    this.dropRecord(cellId);
    await this.write(() => this.store.delete(cellId));
    this.unlinkOwed.delete(cellId);
  }

  private async undo(cellId: string, later?: Set<string>): Promise<void> {
    this.dropRecord(cellId);
    this.unlinkOwed.add(cellId);
    if (later !== undefined) {
      later.add(cellId);
      return;
    }
    await this.write(() => this.store.delete(cellId));
    this.unlinkOwed.delete(cellId);
  }

  private async undoAll(later: ReadonlySet<string>, fills: readonly (readonly [cellId: string, outcome: FillOutcome])[]): Promise<FillOutcome[]> {
    if (later.size === 0) return fills.map(([, o]) => o);
    const failed = await this.deleteAll([...later]);
    for (const id of later) if (!failed.has(id)) this.unlinkOwed.delete(id);
    return fills.map(([id, o]) => (failed.has(id) && (o === "erased" || o === "superseded" || o === "untied") ? "error" : o));
  }

  private dropRecord(cellId: string): void {
    this.atRest.delete(cellId);
    this.writtenHere.delete(cellId);
    this.fetchedAt.delete(cellId);
  }

  private async fill(b: RecalledBody, m: FetchMark, later?: Set<string>): Promise<FillOutcome> {
    if (this.fenced) return "closed";
    if (b.partial) return "partial";
    const gone = (): boolean => this.refused(b.cellId) || (this.opts.floors !== undefined && !this.opts.floors.serves(b, m.floorSince));
    if (gone()) return "erased";
    if (!this.superseded.admits(b, m.since)) return "superseded";
    const tie = m.ties?.get(b.cellId);
    const moved = (): boolean => m.ties !== undefined && !sameTie(tie, this.opts.versions!.tieOf(b.cellId));
    if (m.ties !== undefined && (tie === undefined || moved())) return "untied";
    if (this.store.accepts?.(b.cellId) === false) return "unmappable";
    try {
      await this.write(() => this.store.put(tie !== undefined ? { cellId: b.cellId, plaintext: wrapTied(tie, b), epoch: b.epoch, tier: b.tier } : b));
      if (gone()) {
        await this.undo(b.cellId, later);
        return "erased";
      }
      if (!this.superseded.admits(b, m.since)) {
        await this.undo(b.cellId, later);
        return "superseded";
      }
      if (moved()) {
        await this.undo(b.cellId, later);
        return "untied";
      }
      this.unlinkOwed.delete(b.cellId);
      this.writtenHere.add(b.cellId);
      this.declined.delete(b.cellId);
      if (tie !== undefined) this.atRest.set(b.cellId, versionOf(b));
      if (m.at !== undefined) this.fetchedAt.set(b.cellId, m.at);
      else this.fetchedAt.delete(b.cellId);
      return "filled";
    } catch {
      return "error";
    }
  }

  async reconcileAtRest(live: (cellId: string) => boolean, onNotLive?: (cellId: string, tie: VersionTie | undefined) => void, opts: { readonly distrustAll?: boolean; readonly onStale?: (cellId: string, plaintext: string) => void; readonly readDistrusted?: (cellId: string) => boolean; readonly onDistrusted?: (cellId: string, plaintext: string | undefined) => void; readonly onUnchanged?: (cellId: string, plaintext: string) => void } = {}): Promise<AtRestReconcile> {
    let ids: string[];
    try {
      ids = await this.listStored();
    } catch {
      return { listed: 0, kept: 0, notLive: 0, untied: 0, stale: 0, distrusted: 0, unverified: 0, errors: 1, deleteFailures: 0, listFailed: true, unprovable: 0 };
    }
    let kept = 0, notLive = 0, untied = 0, stale = 0, distrusted = 0, unverified = 0, errors = 0, deleteFailures = 0, unprovable = 0;
    let untoldCount = 0;
    let untoldReason = "";
    const tell = (fn: () => void): void => {
      try {
        fn();
      } catch (e) {
        untoldCount++;
        untoldReason = e instanceof Error ? e.message : String(e);
      }
    };
    const v = this.opts.versions;
    const drops: (readonly [string, "notLive" | "untied" | "stale" | "distrusted"])[] = [];
    let failed: ReadonlyMap<string, unknown> = new Map();
    try {
      for (const id of ids) {
        let drop: "notLive" | "untied" | "stale" | "distrusted" | undefined;
        if (!live(id)) {
          drop = "notLive";
          onNotLive?.(id, await this.tieAtRest(id));
        } else if (opts.distrustAll === true) {
          drop = "distrusted";
          if (opts.readDistrusted?.(id) === true) {
            let text: string | undefined;
            let sameVersion = false;
            try {
              const rec = await this.store.get(id);
              const got = rec === undefined ? undefined : unwrapTied(rec.plaintext);
              text = got === undefined || "untied" in got ? undefined : got.plaintext;
              sameVersion = got !== undefined && !("untied" in got) && v !== undefined && sameTie(got.tie, v.tieOf(id));
            } catch {
              text = undefined;
            }
            if (sameVersion && text !== undefined && opts.onUnchanged !== undefined) tell(() => opts.onUnchanged?.(id, text));
            else tell(() => opts.onDistrusted?.(id, text));
          }
        } else if (v !== undefined) {
          try {
            const rec = await this.store.get(id);
            if (rec === undefined) {
              unverified++;
              continue;
            }
            const got = unwrapTied(rec.plaintext);
            if ("untied" in got) drop = "untied";
            else if (!sameTie(got.tie, v.tieOf(id)) || listingRefuses(versionOf(got), v.listedOf?.(id))) {
              drop = "stale";
              const lv = v.listedOf?.(id);
              if (lv !== undefined && !sharesStatedField(versionOf(got), lv)) unprovable++;
              tell(() => opts.onStale?.(id, got.plaintext));
            }
            else this.atRest.set(id, versionOf(got));
          } catch {
            errors++;
            unverified++;
            continue;
          }
        }
        if (drop !== undefined) this.dropRecord(id);
        if (drop === undefined) {
          kept++;
          continue;
        }
        this.unlinkOwed.add(id);
        drops.push([id, drop]);
      }
    } finally {
      failed = await this.deleteAll(drops.map(([id]) => id));
      for (const [id] of drops) if (!failed.has(id)) this.unlinkOwed.delete(id);
    }
    for (const [id, drop] of drops) {
      if (failed.has(id)) {
        errors++;
        deleteFailures++;
      } else if (drop === "notLive") notLive++;
      else if (drop === "untied") untied++;
      else if (drop === "distrusted") distrusted++;
      else stale++;
    }
    return { listed: ids.length, kept, notLive, untied, stale, distrusted, unverified, errors, deleteFailures, listFailed: false, unprovable, ...(untoldCount > 0 ? { untold: { count: untoldCount, reason: untoldReason } } : {}) };
  }

  private async deleteAll(ids: readonly string[], keep?: (cellId: string) => boolean): Promise<ReadonlyMap<string, unknown>> {
    if (ids.length === 0) return new Map();
    if (this.store.deleteMany !== undefined) {
      try {
        return await this.write(() => this.store.deleteMany!(ids, keep !== undefined ? { keep } : undefined));
      } catch (e) {
        return new Map(ids.map((id) => [id, e] as const));
      }
    }
    const failed = new Map<string, unknown>();
    for (const id of ids) {
      if (keep?.(id) === true) continue;
      try {
        await this.write(() => this.store.delete(id));
      } catch (e) {
        failed.set(id, e);
      }
    }
    return failed;
  }

  async evictAll(cellIds: readonly string[]): Promise<ReadonlySet<string>> {
    for (const cellId of cellIds) {
      this.unlinkOwed.add(cellId);
      this.dropRecord(cellId);
    }
    const failed = await this.deleteAll(cellIds);
    for (const cellId of cellIds) if (!failed.has(cellId)) this.unlinkOwed.delete(cellId);
    return new Set(failed.keys());
  }

  async supersedeAll(cells: readonly (readonly [cellId: string, seq?: string | undefined])[], onFailed?: (cellId: string, err: unknown) => void): Promise<ReadonlySet<string>> {
    for (const [cellId, seq] of cells) {
      this.superseded.supersede(cellId, seq);
      this.unlinkOwed.add(cellId);
      this.dropRecord(cellId);
    }
    const ids = cells.map(([cellId]) => cellId);
    const failed = await this.deleteAll(ids);
    for (const cellId of ids) if (!failed.has(cellId)) this.unlinkOwed.delete(cellId);
    if (onFailed !== undefined) for (const [cellId, err] of failed) onFailed(cellId, err);
    return new Set(failed.keys());
  }

  private async tieAtRest(id: string): Promise<VersionTie | undefined> {
    try {
      const rec = await this.store.get(id);
      if (rec === undefined) return undefined;
      const got = unwrapTied(rec.plaintext);
      return "untied" in got ? undefined : got.tie;
    } catch {
      return undefined;
    }
  }

  holdPrior(): void {
    this.priorHeld = true;
  }

  releasePrior(): void {
    this.priorHeld = false;
  }

  async distrustPrior(): Promise<{ readonly deleted: number; readonly deleteFailures: number; readonly listFailed: boolean }> {
    this.priorHeld = true;
    let ids: string[];
    try {
      ids = await this.listStored();
    } catch {
      return { deleted: 0, deleteFailures: 0, listFailed: true };
    }
    const drop = ids.filter((id) => !this.writtenHere.has(id));
    for (const id of drop) this.atRest.delete(id);
    const keptNow = new Set<string>();
    const failed = await this.deleteAll(drop, (id) => {
      if (!this.writtenHere.has(id)) return false;
      keptNow.add(id);
      return true;
    });
    const deleted = drop.filter((id) => !failed.has(id) && !keptNow.has(id)).length;
    return { deleted, deleteFailures: failed.size, listFailed: false };
  }

  private async listStored(): Promise<string[]> {
    const s = this.store as BodyStore & { list?: () => Promise<string[]> };
    return s.list !== undefined ? await s.list() : [];
  }

  private served(step: ServeStep, ms: number): void {
    try {
      this.opts.onServed?.(step, ms);
    } catch {
    }
  }

  private recordFill(o: FillOutcome): void {
    if (o === "filled") this.filled++;
    else if (o === "partial") this.skippedPartial++;
    else if (o === "error") this.storeErrors++;
    else if (o === "unmappable") this.unmappable++;
    else if (o === "superseded") this.olderNotWritten++;
    else if (o === "untied") this.untiedNotWritten++;
    else if (o === "closed") this.closedNotWritten++;
  }

  async forget(cellId: string): Promise<void> {
    if (this.opts.floors !== undefined) this.opts.floors.erase(cellId);
    else this.erased.add(cellId);
    this.unlinkOwed.add(cellId);
    this.dropRecord(cellId);
    await this.write(() => this.store.delete(cellId));
    this.unlinkOwed.delete(cellId);
  }

  async forgetAll(cellIds: readonly string[]): Promise<void> {
    const ids = [...new Set(cellIds)];
    for (const cellId of ids) {
      if (this.opts.floors !== undefined) this.opts.floors.erase(cellId);
      else this.erased.add(cellId);
      this.unlinkOwed.add(cellId);
      this.dropRecord(cellId);
    }
    const failed = await this.deleteAll(ids);
    for (const cellId of ids) if (!failed.has(cellId)) this.unlinkOwed.delete(cellId);
    if (failed.size > 0) throw new AggregateError([...failed.values()], `at-rest erasure: ${failed.size} of ${ids.length} deletes not done`);
  }

  get stats(): PersistentBodyStats {
    const sweep = this.storeOrphanSweep();
    return {
      atRestHits: this.atRestHits,
      misses: this.misses,
      filled: this.filled,
      skippedPartial: this.skippedPartial,
      storeErrors: this.storeErrors,
      unmappable: this.unmappable,
      olderNotWritten: this.olderNotWritten,
      versionRefused: this.versionRefused,
      untiedNotWritten: this.untiedNotWritten,
      orphanTempsRemoved: sweep.removed,
      orphanTempFailures: sweep.failures,
      ...(this.bound !== undefined ? { unstatedExpired: this.unstatedExpired } : {}),
      ...(this.closedNotWritten > 0 ? { closedNotWritten: this.closedNotWritten } : {}),
      ...(this.writesAfterClose > 0 ? { writesAfterClose: this.writesAfterClose } : {}),
    };
  }

  private storeOrphanSweep(): { readonly removed: number; readonly failures: number } {
    const s = this.store as BodyStore & { readonly orphanTempSweep?: { readonly removed: number; readonly failures: number } };
    return s.orphanTempSweep ?? { removed: 0, failures: 0 };
  }
}
