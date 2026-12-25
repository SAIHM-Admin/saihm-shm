import { WRONG_KEY_REASON, type EncryptedIndexStore } from "../store/encrypted_store.js";
import { MAX_FLOOR_COMMITMENTS } from "../answer/supersede.js";

export const MAX_ERASED_CELLS = 20_000;
export const ERASED_PAYLOAD_VERSION = 2;
export const ERASED_PART_NAME = "erased.record";
export const MAX_ERASED_PAYLOAD_BYTES = 12 * 1024 * 1024;
export const MAX_NAMED_PAYLOAD_BYTES = 3 * 1024 * 1024;
export const MAX_ABSENT_PAYLOAD_BYTES = 512 * 1024;
const namedBytes = (cellId: string): number => Buffer.byteLength(JSON.stringify(cellId), "utf8") + 1;
const MAX_FLOOR_DIGITS = 40;
const CELL_OVERHEAD_BYTES = 160 + MAX_FLOOR_COMMITMENTS * 67 + 2;
const cellBytes = (cellId: string): number => Buffer.byteLength(JSON.stringify(cellId), "utf8") + CELL_OVERHEAD_BYTES;

const HEX64 = /^[0-9a-f]{64}$/;
const DECIMAL = /^\d+$/;

export interface EntryTie {
  readonly labelHash: string;
  readonly epoch: number;
  readonly byteSize: number;
}

interface CellRecord {
  floor: string | undefined;
  proven: EntryTie | undefined;
  floorCommitments: string[] | null;
}

export type ErasedBlock = "erased" | "unknown";

export type ErasedRecordState =
  | { readonly state: "absent" }
  | { readonly state: "loaded" }
  | { readonly state: "unreadable"; readonly reason: string; readonly newerFormat?: string; readonly foreignTenant?: true }
  | { readonly state: "restarted"; readonly reason: string };

const sameTie = (a: EntryTie, b: EntryTie): boolean => a.labelHash === b.labelHash && a.epoch === b.epoch && a.byteSize === b.byteSize;

export interface NamedSet {
  readonly of: string | null;
  readonly ids: ReadonlySet<string>;
  readonly absent?: ReadonlySet<string>;
}

function decodeNamed(nm: unknown): NamedSet | undefined | string {
  if (nm === undefined) return undefined;
  if (typeof nm !== "object" || nm === null || Array.isArray(nm)) return "named is not an object";
  const n = nm as Record<string, unknown>;
  const of = n["of"];
  if (of !== null && (typeof of !== "string" || !HEX64.test(of))) return "named.of is not null or 64 lowercase hex";
  const list = n["ids"];
  if (!Array.isArray(list)) return "named.ids is not an array";
  const ids = new Set<string>();
  let bytes = 0;
  for (const x of list as unknown[]) {
    if (typeof x !== "string" || x === "" || Buffer.byteLength(x, "utf8") > 0xffff) return "a named id is empty or too long";
    if (ids.has(x)) return "a named id repeats";
    ids.add(x);
    bytes += namedBytes(x);
  }
  if (bytes > MAX_NAMED_PAYLOAD_BYTES) return `the named ids are more than ${MAX_NAMED_PAYLOAD_BYTES} bytes`;
  const gone = n["absent"];
  if (gone === undefined) return { of: of as string | null, ids };
  if (!Array.isArray(gone)) return "named.absent is not an array";
  const absent = new Set<string>();
  for (const x of gone as unknown[]) {
    if (typeof x !== "string" || !ids.has(x) || absent.has(x)) return "an absent id is not a named one, or repeats";
    absent.add(x);
  }
  return { of: of as string | null, ids, absent };
}

export function decodeErasedPayload(payload: Uint8Array): { readonly complete: boolean; readonly cells: Map<string, CellRecord>; readonly named?: NamedSet } | string {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).toString("utf8"));
  } catch {
    return "the payload is not JSON";
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "the payload is not an object";
  const o = raw as Record<string, unknown>;
  const v = o["v"];
  if (v !== 1 && v !== 2) return `unsupported payload version ${String(v)}`;
  if (typeof o["complete"] !== "boolean") return "complete is not a boolean";
  const list = o["cells"];
  if (!Array.isArray(list)) return "cells is not an array";
  if (list.length > MAX_ERASED_CELLS) return `more than ${MAX_ERASED_CELLS} cells`;
  const cells = new Map<string, CellRecord>();
  for (const c of list as unknown[]) {
    if (v === 1 && (!Array.isArray(c) || c.length !== 3)) return "a cell entry is not [cellId, floor, proven]";
    if (v === 2 && (!Array.isArray(c) || c.length !== 4)) return "a cell entry is not [cellId, floor, proven, floorCommitments]";
    const [cellId, floor, proven, commitments] = c as unknown[];
    if (typeof cellId !== "string" || cellId === "" || Buffer.byteLength(cellId, "utf8") > 0xffff) return "a cell id is empty or too long";
    if (cells.has(cellId)) return "a cell id repeats";
    if (floor !== null && (typeof floor !== "string" || !DECIMAL.test(floor) || floor.length > MAX_FLOOR_DIGITS)) return "a cell's floor is not a decimal of at most 40 digits";
    let tie: EntryTie | undefined;
    if (proven !== null) {
      if (!Array.isArray(proven) || proven.length !== 3) return "a proven entry is not [labelHash, epoch, byteSize]";
      const [labelHash, epoch, byteSize] = proven as unknown[];
      if (typeof labelHash !== "string" || !HEX64.test(labelHash)) return "a proven entry's label hash is not 64 hex";
      if (typeof epoch !== "number" || !Number.isFinite(epoch)) return "a proven entry's epoch is not finite";
      if (typeof byteSize !== "number" || !Number.isSafeInteger(byteSize) || byteSize < 0) return "a proven entry's byte size is not a whole number";
      tie = { labelHash, epoch, byteSize };
    }
    let floorCommitments: string[] | null = [];
    if (v === 2) {
      if (commitments === null) floorCommitments = null;
      else {
        if (!Array.isArray(commitments) || commitments.length > MAX_FLOOR_COMMITMENTS) return `a cell's floor commitments are not null or an array of at most ${MAX_FLOOR_COMMITMENTS}`;
        for (const x of commitments as unknown[]) if (typeof x !== "string" || !HEX64.test(x)) return "a floor commitment is not 64 lowercase hex";
        if (new Set(commitments).size !== commitments.length) return "a floor commitment repeats";
        floorCommitments = [...(commitments as string[])];
      }
      if (floor === null && (floorCommitments === null || floorCommitments.length > 0)) return "a cell without a floor states floor commitments";
    }
    cells.set(cellId, { floor: floor === null ? undefined : (floor as string), proven: tie, floorCommitments });
  }
  const named = decodeNamed(o["named"]);
  if (typeof named === "string") return named;
  return named === undefined ? { complete: o["complete"], cells } : { complete: o["complete"], cells, named };
}

export function newerErasedPayloadVersion(payload: Uint8Array): number | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).toString("utf8"));
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const v = (raw as Record<string, unknown>)["v"];
  return typeof v === "number" && Number.isSafeInteger(v) && v > ERASED_PAYLOAD_VERSION ? v : undefined;
}

export function encodeErasedPayload(complete: boolean, cells: ReadonlyMap<string, CellRecord>, named?: NamedSet): Uint8Array {
  const list = [...cells].map(([id, r]) => [id, r.floor ?? null, r.proven === undefined ? null : [r.proven.labelHash, r.proven.epoch, r.proven.byteSize], r.floor === undefined ? [] : r.floorCommitments]);
  const kept = named !== undefined && named.ids.size > 0 ? { named: { of: named.of, ids: [...named.ids], ...(named.absent !== undefined && named.absent.size > 0 ? { absent: [...named.absent] } : {}) } } : {};
  return Buffer.from(JSON.stringify({ v: ERASED_PAYLOAD_VERSION, complete, cells: list, ...kept }), "utf8");
}

function mergeFloorCommitments(cur: readonly string[] | null, add: ReadonlySet<string> | null | undefined): string[] | null {
  if (cur === null || add === null) return null;
  const out = [...cur];
  for (const c of add ?? []) {
    if (!HEX64.test(c) || out.includes(c)) continue;
    if (out.length >= MAX_FLOOR_COMMITMENTS) return null;
    out.push(c);
  }
  return out;
}

export class ErasedRecord {
  private cells = new Map<string, CellRecord>();
  private bytes = 32;
  private completeFlag = true;
  private dirty = false;
  private saving: Promise<void> = Promise.resolve();
  saveFailures = 0;
  lastSaveFailure: string | undefined;
  proofs = 0;
  private leftUntouched = false;
  erasuresNotPersisted = 0;
  legacy: string | undefined;
  private namedOf: string | null = null;
  private named = new Set<string>();
  private namedByteCount = 0;
  namedNotKept = 0;
  private readonly absent = new Set<string>();
  private absentByteCount = 0;
  private readonly absentOver = new Set<string>();
  private rebuildable = false;
  private rebuilt: "owed" | "written" | undefined;
  private heldErasures = 0;

  private constructor(
    private readonly store: EncryptedIndexStore,
    readonly loadState: ErasedRecordState,
  ) {}

  static async load(store: EncryptedIndexStore, opts: { readonly indexUnopened?: () => Promise<boolean> } = {}): Promise<ErasedRecord> {
    let res: Awaited<ReturnType<EncryptedIndexStore["loadErased"]>>;
    try {
      res = await store.loadErased();
    } catch (e) {
      res = { state: "invalid", reason: e instanceof Error ? e.name : "error" };
    }
    if (res.state === "absent") {
      const r = new ErasedRecord(store, { state: "absent" });
      r.legacy = res.legacy;
      return r;
    }
    const d = res.state === "loaded" ? decodeErasedPayload(res.payload) : res.reason;
    if (res.state === "invalid" && res.reason === WRONG_KEY_REASON && opts.indexUnopened !== undefined && (await opts.indexUnopened().catch(() => false))) {
      const r = new ErasedRecord(store, { state: "restarted", reason: "the record on disk and the index both do not open with this store key (a new key): a new record was started" });
      r.legacy = res.legacy;
      return r;
    }
    if (typeof d === "string") {
      const pv = res.state === "loaded" ? newerErasedPayloadVersion(res.payload) : undefined;
      const newer = res.state === "invalid" ? (res.newerFormat !== undefined ? `envelope formatVersion ${res.newerFormat}` : undefined) : pv !== undefined ? `payload v${pv}` : undefined;
      const foreign = res.state === "invalid" && res.foreignTenant === true;
      const r = new ErasedRecord(store, { state: "unreadable", reason: d, ...(newer !== undefined ? { newerFormat: newer } : {}), ...(foreign ? { foreignTenant: true as const } : {}) });
      r.completeFlag = false;
      r.leftUntouched = newer !== undefined || foreign;
      r.rebuildable = !r.leftUntouched && !(res.state === "invalid" && res.mayBeGood === true);
      r.legacy = res.legacy;
      return r;
    }
    const r = new ErasedRecord(store, { state: "loaded" });
    r.legacy = res.legacy;
    r.cells = d.cells;
    for (const id of d.cells.keys()) r.bytes += cellBytes(id);
    r.completeFlag = d.complete;
    if (d.named !== undefined) {
      r.namedOf = d.named.of;
      r.named = new Set(d.named.ids);
      for (const id of r.named) r.namedByteCount += namedBytes(id);
      for (const id of d.named.absent ?? []) r.setAbsent(id, true);
    }
    return r;
  }

  namedOwnedBy(listed: { has(cellId: string): boolean }, identity: string | undefined): boolean {
    if (this.named.size === 0) return true;
    if (this.namedOf !== null && identity !== undefined) return this.namedOf === identity;
    for (const id of this.named) if (listed.has(id)) return true;
    return false;
  }

  get namedUnknown(): boolean {
    return this.loadState.state === "unreadable";
  }

  namedIds(): ReadonlySet<string> {
    return this.named;
  }

  get namedIdentity(): string | null {
    return this.namedOf;
  }

  nameListed(ids: Iterable<string>, identity: string | undefined): number {
    let added = 0;
    let notKept = 0;
    for (const id of ids) {
      if (this.named.has(id)) continue;
      const b = namedBytes(id);
      if (this.namedByteCount + b > MAX_NAMED_PAYLOAD_BYTES) {
        notKept++;
        continue;
      }
      this.named.add(id);
      this.namedByteCount += b;
      added++;
    }
    this.namedNotKept = notKept;
    const tag = identity !== undefined && this.named.size > 0 && this.namedOf !== identity;
    if (tag) this.namedOf = identity;
    if ((added > 0 || tag) && (!this.namedUnknown || this.rebuilt !== undefined)) this.dirty = true;
    return added;
  }

  absentIds(): ReadonlySet<string> {
    return this.absent;
  }

  get absentNotKept(): number {
    return this.absentOver.size;
  }

  noteAnswer(cellIds: Iterable<string>, there: boolean): boolean {
    let changed = false;
    for (const id of cellIds) if (this.setAbsent(id, !there)) changed = true;
    if (changed && (!this.namedUnknown || this.rebuilt !== undefined)) this.dirty = true;
    return changed;
  }

  private setAbsent(id: string, absent: boolean): boolean {
    if (!absent) this.absentOver.delete(id);
    if (absent === this.absent.has(id) || (absent && !this.named.has(id))) return false;
    const b = namedBytes(id);
    if (!absent) {
      this.absent.delete(id);
      this.absentByteCount -= b;
      return true;
    }
    if (this.absentByteCount + b > MAX_ABSENT_PAYLOAD_BYTES) {
      this.absentOver.add(id);
      return false;
    }
    this.absentOver.delete(id);
    this.absent.add(id);
    this.absentByteCount += b;
    return true;
  }

  rebuildFromListing(omitted: Iterable<string>): boolean {
    if (!this.rebuildable) return false;
    let changed = this.rebuilt === undefined;
    if (changed) this.rebuilt = "owed";
    for (const id of omitted) {
      const r = this.cells.get(id);
      if (r !== undefined) {
        if (r.proven !== undefined) changed = true;
        r.proven = undefined;
        continue;
      }
      if (!this.room(id)) continue;
      this.add(id, { floor: undefined, proven: undefined, floorCommitments: [] });
      changed = true;
    }
    if (changed) this.dirty = true;
    return changed;
  }

  writeOnlyRebuilt(): void {
    if (this.rebuildable) this.holdForRebuild = true;
  }
  private holdForRebuild = false;

  get rebuild(): "waiting" | "owed" | "written" | undefined {
    return this.rebuilt ?? (this.holdForRebuild ? "waiting" : undefined);
  }

  get damagedLeftUntouched(): { readonly erasuresNotPersisted: number } | undefined {
    return this.rebuildable && !this.holdForRebuild && this.rebuilt === undefined ? { erasuresNotPersisted: this.heldErasures } : undefined;
  }

  get foreignTenant(): boolean {
    return this.loadState.state === "unreadable" && this.loadState.foreignTenant === true;
  }

  get newerFormat(): string | undefined {
    return this.loadState.state === "unreadable" ? this.loadState.newerFormat : undefined;
  }

  get complete(): boolean {
    return this.completeFlag;
  }

  get cellCount(): number {
    return this.cells.size;
  }

  blocks(cellId: string, tie: EntryTie): ErasedBlock | undefined {
    const r = this.cells.get(cellId);
    if (r !== undefined) return r.proven !== undefined && sameTie(r.proven, tie) ? undefined : "erased";
    return this.completeFlag ? undefined : "unknown";
  }

  floorOf(cellId: string): bigint | undefined {
    const f = this.cells.get(cellId)?.floor;
    return f === undefined ? undefined : BigInt(f);
  }

  has(cellId: string): boolean {
    return this.cells.has(cellId);
  }

  *floors(): IterableIterator<readonly [string, bigint, ReadonlySet<string> | null]> {
    for (const [id, r] of this.cells) if (r.floor !== undefined) yield [id, BigInt(r.floor), r.floorCommitments === null ? null : new Set(r.floorCommitments)];
  }

  private shut = false;
  refusedAfterClose = 0;
  async shutAfterClose(): Promise<void> {
    await this.flush().catch(() => {});
    this.shut = true;
  }

  note(cellId: string, seq?: string, commitments?: ReadonlySet<string> | null): void {
    if (this.shut) {
      this.refusedAfterClose++;
      return;
    }
    if (this.leftUntouched) this.erasuresNotPersisted++;
    if (this.rebuildable && this.rebuilt === undefined) this.heldErasures++;
    let r = this.cells.get(cellId);
    if (r === undefined) {
      if (!this.room(cellId)) {
        if (this.completeFlag) {
          this.completeFlag = false;
          this.dirty = true;
        }
        return;
      }
      r = { floor: undefined, proven: undefined, floorCommitments: [] };
      this.add(cellId, r);
      this.dirty = true;
    }
    if (r.proven !== undefined) {
      r.proven = undefined;
      this.dirty = true;
    }
    if (seq === undefined || !DECIMAL.test(seq) || seq.length > MAX_FLOOR_DIGITS) return;
    if (r.floor === undefined || BigInt(seq) > BigInt(r.floor)) {
      r.floor = seq;
      r.floorCommitments = mergeFloorCommitments([], commitments);
      this.dirty = true;
    } else if (BigInt(seq) === BigInt(r.floor)) {
      const merged = mergeFloorCommitments(r.floorCommitments, commitments);
      if (merged === null ? r.floorCommitments !== null : r.floorCommitments === null || merged.length !== r.floorCommitments.length) {
        r.floorCommitments = merged;
        this.dirty = true;
      }
    }
  }

  prove(cellId: string, tie: EntryTie): void {
    let r = this.cells.get(cellId);
    if (r === undefined) {
      if (this.completeFlag || !this.room(cellId)) return;
      r = { floor: undefined, proven: undefined, floorCommitments: [] };
      this.add(cellId, r);
    }
    if (r.proven !== undefined && sameTie(r.proven, tie)) return;
    r.proven = { labelHash: tie.labelHash, epoch: tie.epoch, byteSize: tie.byteSize };
    this.proofs++;
    this.dirty = true;
  }

  private room(cellId: string): boolean {
    return this.cells.size < MAX_ERASED_CELLS && this.bytes + cellBytes(cellId) <= MAX_ERASED_PAYLOAD_BYTES;
  }

  private add(cellId: string, r: CellRecord): void {
    this.cells.set(cellId, r);
    this.bytes += cellBytes(cellId);
  }

  encode(): Uint8Array {
    return encodeErasedPayload(this.completeFlag, this.cells, { of: this.namedOf, ids: this.named, absent: this.absent });
  }

  flush(): Promise<void> {
    if (this.shut) {
      this.refusedAfterClose++;
      return Promise.resolve();
    }
    const run = this.saving.then(async () => {
      if (this.shut) {
        this.refusedAfterClose++;
        return;
      }
      if (this.leftUntouched) return;
      if (!this.dirty) return;
      if (this.rebuildable && this.rebuilt === undefined) return;
      this.dirty = false;
      const rebuilding = this.rebuilt === "owed";
      try {
        await this.store.saveErased(encodeErasedPayload(this.completeFlag, this.cells, { of: this.namedOf, ids: this.named, absent: this.absent }));
        if (rebuilding) this.rebuilt = "written";
      } catch (e) {
        this.dirty = true;
        this.saveFailures++;
        this.lastSaveFailure = e instanceof Error ? e.message : String(e);
        throw e;
      }
    });
    this.saving = run.catch(() => {});
    return run;
  }
}
