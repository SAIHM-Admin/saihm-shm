const DECIMAL = /^\d+$/;

export class SupersedeLedger {
  private clock = 0;
  private readonly cells = new Map<string, { readonly at: number; readonly floor: bigint | undefined }>();

  stamp(): number {
    return this.clock;
  }

  supersede(cellId: string, seq?: string): void {
    const cur = this.cells.get(cellId)?.floor;
    const v = seq !== undefined && DECIMAL.test(seq) ? BigInt(seq) : undefined;
    const floor = cur === undefined ? v : v === undefined || v < cur ? cur : v;
    this.clock++;
    this.cells.set(cellId, { at: this.clock, floor });
  }

  admits(body: { readonly cellId: string; readonly seq?: string }, since: number): boolean {
    const c = this.cells.get(body.cellId);
    if (c === undefined) return true;
    if (c.floor !== undefined && body.seq !== undefined && DECIMAL.test(body.seq)) return BigInt(body.seq) >= c.floor;
    return since >= c.at;
  }

  get size(): number {
    return this.cells.size;
  }
}

export function listedDiffers(copy: { readonly seq?: string | undefined; readonly commitment?: string | undefined }, listed: { readonly seq: string | null; readonly commitment: string }): boolean {
  if (copy.commitment !== undefined && copy.commitment !== listed.commitment) return true;
  if (copy.seq !== undefined && listed.seq !== null && DECIMAL.test(copy.seq) && DECIMAL.test(listed.seq) && BigInt(copy.seq) !== BigInt(listed.seq)) return true;
  return false;
}

export function sharesStatedField(copy: { readonly seq?: string | undefined; readonly commitment?: string | undefined }, listed: { readonly seq: string | null; readonly commitment: string }): boolean {
  if (copy.commitment !== undefined) return true;
  return copy.seq !== undefined && listed.seq !== null && DECIMAL.test(copy.seq) && DECIMAL.test(listed.seq);
}

export function matchesListed(copy: { readonly seq?: string | undefined; readonly commitment?: string | undefined }, listed: { readonly seq: string | null; readonly commitment: string }): boolean {
  return !listedDiffers(copy, listed) && sharesStatedField(copy, listed);
}

export interface ListedFloorVersion {
  readonly seq: string | null;
  readonly commitment: string;
  readonly stamp: number;
}

export type FloorHold = "no-floor-commitment" | "no-listing" | "listed-floor-version";

export const MAX_FLOOR_COMMITMENTS = 4;

const HEX64 = /^[0-9a-f]{64}$/i;
export const floorCommitmentOf = (c: string | undefined): string | undefined => (c !== undefined && HEX64.test(c) ? c.toLowerCase() : undefined);

function withCommitment(set: Set<string> | null | undefined, c: string): Set<string> | null {
  if (set === null) return null;
  const s = set ?? new Set<string>();
  if (s.has(c)) return s;
  if (s.size >= MAX_FLOOR_COMMITMENTS) return null;
  s.add(c);
  return s;
}

export function unionFloorCommitments(a: ReadonlySet<string> | null | undefined, b: ReadonlySet<string> | null | undefined): Set<string> | null {
  if (a === null || b === null) return null;
  let out: Set<string> | null = new Set(a ?? []);
  for (const c of b ?? []) {
    out = withCommitment(out, c);
    if (out === null) return null;
  }
  return out;
}

export class VersionFloors {
  private clock = 0;
  private readonly known = new Map<string, bigint>();
  private readonly atKnown = new Map<string, Set<string> | null>();
  private readonly knownAt = new Map<string, number>();
  private readonly withheldIds = new Set<string>();
  private suppressedIds: ReadonlySet<string> = new Set<string>();
  private readonly unconfirmedIds = new Set<string>();
  private refusedBodies = 0;
  private readonly seeded = new Map<string, { readonly floor: bigint; commitments: Set<string> | null }>();
  private seededRefused = 0;
  private authoritative: (cellId: string) => boolean = () => false;
  private listing: ((cellId: string) => ListedFloorVersion | undefined) | undefined;
  private readonly held = new Map<string, FloorHold>();
  private liftedServed = 0;
  private listingRefused = 0;
  private readonly lastErased = new Map<string, number>();
  private readonly erasures = new Map<string, { readonly erasedAt: number; readonly floor: bigint | undefined; floorCommitments: Set<string> | null; readmittedAt: number | undefined; min: bigint | undefined; readonly by: number | undefined }>();

  stamp(): number {
    return this.clock;
  }

  observe(cellId: string, seq?: string, commitment?: string, at: number = Number.NEGATIVE_INFINITY): void {
    if (seq === undefined || !DECIMAL.test(seq)) return;
    const v = BigInt(seq);
    const cur = this.known.get(cellId);
    const c = floorCommitmentOf(commitment);
    if (cur === undefined || v > cur) {
      this.known.set(cellId, v);
      if (c === undefined) this.atKnown.delete(cellId);
      else this.atKnown.set(cellId, new Set([c]));
      this.knownAt.set(cellId, at);
      return;
    }
    if (v === cur && c !== undefined) {
      const was = this.atKnown.get(cellId);
      const before = was === null ? -1 : (was?.size ?? 0);
      const next = withCommitment(was, c);
      this.atKnown.set(cellId, next);
      if ((next === null ? -1 : next.size) !== before) this.knownAt.set(cellId, Math.max(this.knownAt.get(cellId) ?? Number.NEGATIVE_INFINITY, at));
    }
  }

  private seenBefore(cellId: string, by: number | undefined): boolean {
    return by === undefined || (this.knownAt.get(cellId) ?? Number.NEGATIVE_INFINITY) < by;
  }

  highest(cellId: string, by?: number): bigint | undefined {
    return this.seenBefore(cellId, by) ? this.known.get(cellId) : undefined;
  }

  erase(cellId: string, by?: number): void {
    this.clock++;
    this.lastErased.set(cellId, this.clock);
    const cur = this.erasures.get(cellId);
    const known = this.known.get(cellId);
    if (cur !== undefined && cur.readmittedAt === undefined) {
      if (cur.floor !== undefined && known === cur.floor && this.seenBefore(cellId, by ?? cur.by)) cur.floorCommitments = unionFloorCommitments(cur.floorCommitments, this.atKnown.get(cellId));
      return;
    }
    const v = this.atFloor(cellId, false, by);
    this.erasures.set(cellId, { erasedAt: this.clock, floor: v.floor, floorCommitments: v.commitments, readmittedAt: undefined, min: undefined, by });
  }

  erasedVersion(cellId: string, by?: number): { readonly floor: bigint | undefined; readonly commitments: ReadonlySet<string> | null } {
    return this.atFloor(cellId, true, by);
  }

  private atFloor(cellId: string, withErasure: boolean, by?: number): { floor: bigint | undefined; commitments: Set<string> | null } {
    let floor: bigint | undefined;
    let commitments: Set<string> | null = new Set<string>();
    const take = (f: bigint | undefined, c: ReadonlySet<string> | null | undefined): void => {
      if (f === undefined) return;
      if (floor === undefined || f > floor) {
        floor = f;
        commitments = c === null ? null : new Set(c ?? []);
      } else if (f === floor) commitments = unionFloorCommitments(commitments, c);
    };
    if (this.seenBefore(cellId, by)) take(this.known.get(cellId), this.atKnown.get(cellId));
    const s = this.seeded.get(cellId);
    take(s?.floor, s?.commitments);
    if (withErasure) {
      const e = this.erasures.get(cellId);
      take(e?.floor, e?.floorCommitments);
    }
    return { floor, commitments };
  }

  seedFloor(cellId: string, floor: bigint, commitments?: ReadonlySet<string> | null): void {
    const cur = this.seeded.get(cellId);
    const c = commitments === null ? null : unionFloorCommitments(undefined, commitments);
    if (cur === undefined || floor > cur.floor) this.seeded.set(cellId, { floor, commitments: c });
    else if (floor === cur.floor) cur.commitments = unionFloorCommitments(cur.commitments, c);
  }

  get seededRefusals(): number {
    return this.seededRefused;
  }

  setListing(fn: (cellId: string) => ListedFloorVersion | undefined): void {
    this.listing = fn;
  }

  floorLifted(cellId: string): boolean {
    const e = this.erasures.get(cellId);
    if (e !== undefined) return typeof this.lift(cellId, e.floorCommitments, e.erasedAt) !== "string";
    const s = this.seeded.get(cellId);
    return s !== undefined && typeof this.lift(cellId, s.commitments, Number.NEGATIVE_INFINITY) !== "string";
  }

  liftedMatch(cellId: string, body: { readonly seq?: string; readonly commitment?: string }): boolean {
    const s = this.seeded.get(cellId);
    if (s === undefined) return false;
    const l = this.lift(cellId, s.commitments, Number.NEGATIVE_INFINITY);
    return typeof l !== "string" && matchesListed(body, l);
  }

  get floorHolds(): Readonly<Record<FloorHold, number>> {
    const out: Record<FloorHold, number> = { "no-floor-commitment": 0, "no-listing": 0, "listed-floor-version": 0 };
    for (const why of this.held.values()) out[why]++;
    return out;
  }

  get liftedBodies(): number {
    return this.liftedServed;
  }

  get listingRefusals(): number {
    return this.listingRefused;
  }

  erasedAfter(cellId: string, stamp: number): boolean {
    return (this.lastErased.get(cellId) ?? Number.NEGATIVE_INFINITY) > stamp;
  }

  announce(cellId: string, seq?: string): boolean {
    const e = this.erasures.get(cellId);
    if (e === undefined) return false;
    const v = seq !== undefined && DECIMAL.test(seq) ? BigInt(seq) : undefined;
    if (v !== undefined && e.floor !== undefined && v <= e.floor) return false;
    if (v !== undefined) this.observe(cellId, seq);
    if (e.readmittedAt !== undefined) {
      if (v !== undefined && (e.min === undefined || v > e.min)) e.min = v;
      return false;
    }
    this.clock++;
    e.readmittedAt = this.clock;
    e.min = v;
    return true;
  }

  refuses(cellId: string): boolean {
    return this.erasedRefuses(cellId) || this.withheldIds.has(cellId) || this.suppressedIds.has(cellId) || this.unconfirmedIds.has(cellId);
  }

  holdUnconfirmed(cellId: string): boolean {
    if (this.unconfirmedIds.has(cellId)) return false;
    this.unconfirmedIds.add(cellId);
    return true;
  }

  dropUnconfirmed(cellId: string): boolean {
    return this.unconfirmedIds.delete(cellId);
  }

  withholds(cellId: string): boolean {
    return this.withheldIds.has(cellId) || this.unconfirmedIds.has(cellId);
  }

  unconfirmed(): readonly string[] {
    return [...this.unconfirmedIds];
  }

  setSuppressed(cellIds: Iterable<string>): void {
    this.suppressedIds = new Set(cellIds);
  }

  suppressed(): readonly string[] {
    return [...this.suppressedIds];
  }

  erasedRefuses(cellId: string): boolean {
    const e = this.erasures.get(cellId);
    return e !== undefined && e.readmittedAt === undefined;
  }

  withhold(cellId: string): boolean {
    if (this.withheldIds.has(cellId)) return false;
    this.withheldIds.add(cellId);
    return true;
  }

  release(cellId: string): boolean {
    return this.withheldIds.delete(cellId);
  }

  withheld(): readonly string[] {
    return [...this.withheldIds];
  }

  setAuthoritative(fn: (cellId: string) => boolean): void {
    this.authoritative = fn;
  }

  erasureFloor(cellId: string): bigint | undefined {
    return this.erasures.get(cellId)?.floor;
  }

  wasErased(cellId: string): boolean {
    return this.erasures.has(cellId);
  }

  serves(body: { readonly cellId: string; readonly seq?: string; readonly commitment?: string }, since: number): boolean {
    const ok = this.judge(body, since);
    if (!ok) this.refusedBodies++;
    else {
      this.held.delete(body.cellId);
      this.observe(body.cellId, body.seq, body.commitment);
    }
    return ok;
  }

  get refusals(): number {
    return this.refusedBodies;
  }

  private judge(body: { readonly cellId: string; readonly seq?: string; readonly commitment?: string }, since: number): boolean {
    if (this.withheldIds.has(body.cellId) || this.suppressedIds.has(body.cellId) || this.unconfirmedIds.has(body.cellId)) return false;
    const e = this.erasures.get(body.cellId);
    if (e === undefined) {
      const seeded = this.seeded.get(body.cellId);
      if (seeded !== undefined && body.seq !== undefined && DECIMAL.test(body.seq) && BigInt(body.seq) <= seeded.floor && !this.liftServes(body, seeded.commitments, Number.NEGATIVE_INFINITY)) {
        this.seededRefused++;
        return false;
      }
      return true;
    }
    if (e.readmittedAt === undefined) return false;
    if (since < e.erasedAt) return false;
    if (body.seq === undefined || !DECIMAL.test(body.seq)) {
      return this.authoritative(body.cellId) && since >= e.readmittedAt;
    }
    const s = BigInt(body.seq);
    if (e.floor !== undefined && s <= e.floor && !this.liftServes(body, e.floorCommitments, e.erasedAt)) return false;
    if (e.min !== undefined && s < e.min) return false;
    if (e.floor !== undefined || e.min !== undefined) return true;
    return since >= e.readmittedAt;
  }

  private liftServes(body: { readonly cellId: string; readonly seq?: string; readonly commitment?: string }, floorCommitments: ReadonlySet<string> | null, after: number): boolean {
    const l = this.lift(body.cellId, floorCommitments, after);
    if (typeof l === "string") return false;
    if (!matchesListed(body, l)) {
      this.listingRefused++;
      return false;
    }
    this.liftedServed++;
    return true;
  }

  private lift(cellId: string, floorCommitments: ReadonlySet<string> | null, after: number): ListedFloorVersion | FloorHold {
    const v = this.liftVerdict(cellId, floorCommitments, after);
    if (typeof v === "string") this.held.set(cellId, v);
    else this.held.delete(cellId);
    return v;
  }

  private liftVerdict(cellId: string, floorCommitments: ReadonlySet<string> | null, after: number): ListedFloorVersion | FloorHold {
    if (floorCommitments === null || floorCommitments.size === 0) return "no-floor-commitment";
    const l = this.listing?.(cellId);
    if (l === undefined || l.stamp < after) return "no-listing";
    const c = floorCommitmentOf(l.commitment);
    if (c === undefined) return "no-listing";
    if (floorCommitments.has(c)) return "listed-floor-version";
    return l;
  }

  get size(): number {
    return this.erasures.size;
  }
}
