import { LAST_ANSWER_AFTER_MS } from "../saihm_client/answering.js";
import { SessionClosedError } from "../retrieval/session_closed.js";
import { createHash } from "node:crypto";
import { SupersedeLedger, sharesStatedField, type VersionFloors } from "./supersede.js";
import type { RecalledBody } from "../saihm_client/types.js";
import type { BodyFetchHint, BodySource, ErasableBodySource, ServeStep } from "./types.js";

export interface CachingBodySourceConfig {
  readonly maxEntries: number;
  readonly onEvict?: (cellId: string) => void;
  readonly onServed?: (step: ServeStep, ms: number) => void;
  readonly clock?: () => number;
  readonly floors?: VersionFloors;
  readonly onTextChanged?: (cellId: string) => void;
  readonly onFullText?: (cellId: string, body: RecalledBody) => void;
}

export const DEFAULT_CACHE_CONFIG: CachingBodySourceConfig = { maxEntries: 4096 };

export const PARTIAL_BODY_TTL_MS = 60_000;

export async function unlessOut<T>(p: Promise<T>, out: () => boolean): Promise<T | undefined> {
  let timer: ReturnType<typeof setInterval> | undefined;
  const given = new Promise<undefined>((resolve) => {
    timer = setInterval(() => {
      if (out()) resolve(undefined);
    }, LAST_ANSWER_AFTER_MS / 10);
  });
  return Promise.race([p, given]).finally(() => clearInterval(timer));
}

export interface UnstatedTextBound {
  readonly ms: number;
  listedOf(cellId: string): { readonly seq: string | null; readonly commitment: string } | undefined;
  heldSince?(body: RecalledBody): number | undefined;
  out?(cellId: string): boolean;
  stands?(cellId: string): boolean;
  missed?(cellId: string): void;
}

export interface UnstatedCandidate {
  readonly cellId: string;
  readonly partial?: boolean | undefined;
  readonly seq?: string | undefined;
  readonly commitment?: string | undefined;
}

export function unstatedText(b: UnstatedCandidate, bound: UnstatedTextBound): boolean {
  if (b.partial === true) return false;
  const listed = bound.listedOf(b.cellId);
  return listed === undefined || !sharesStatedField(b, listed);
}

export interface CacheStats {
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly entries: number;
  readonly olderNotCached: number;
  readonly unstatedExpired?: number;
}

export class CachingBodySource implements ErasableBodySource {
  private fenced = false;
  private readonly cache = new Map<string, RecalledBody>();
  private readonly partialAt = new Map<string, number>();
  private readonly fullAt = new Map<string, number>();
  private readonly stoodAt = new WeakMap<RecalledBody, number>();
  private bound: UnstatedTextBound | undefined;
  private unstatedExpired = 0;
  private readonly erased = new Map<string, number>();
  private eraseCount = 0;
  private readonly superseded = new SupersedeLedger();
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private olderNotCached = 0;

  constructor(
    private readonly inner: BodySource,
    private readonly cfg: CachingBodySourceConfig = DEFAULT_CACHE_CONFIG,
  ) {}

  async fetchByIds(cellIds: readonly string[], hint?: BodyFetchHint): Promise<RecalledBody[]> {
    if (this.fenced) throw new SessionClosedError("CachingBodySource.fetchByIds");
    const clock = this.cfg.clock ?? (() => performance.now());
    const t0 = clock();
    const floors = this.cfg.floors;
    const floorSince = floors?.stamp() ?? 0;
    const hitSince = this.superseded.stamp();
    const hitIds = new Set<string>();
    const resolved = new Map<string, RecalledBody>();
    const missing: string[] = [];
    const missingSeen = new Set<string>();
    const boundCopies = new Map<string, { readonly copy: RecalledBody; readonly at: number }>();
    const behind: string[] = [];
    for (const id of cellIds) {
      if (resolved.has(id) || missingSeen.has(id)) continue;
      if (floors?.refuses(id) === true) continue;
      let cached = this.cache.get(id);
      if (cached !== undefined && cached.partial === true && !(t0 - (this.partialAt.get(id) ?? Number.NEGATIVE_INFINITY) < PARTIAL_BODY_TTL_MS)) {
        this.cache.delete(id);
        this.partialAt.delete(id);
        cached = undefined;
      }
      if (cached !== undefined && this.pastBound(id, cached, t0) && this.bound?.out?.(id) === true) {
        this.stoodAt.set(cached, t0);
        behind.push(id);
      } else if (cached !== undefined && this.pastBound(id, cached, t0)) {
        this.boundDropped.set(id, digestOf(cached.plaintext));
        boundCopies.set(id, { copy: cached, at: this.fullAt.get(id) ?? Number.NEGATIVE_INFINITY });
        this.cache.delete(id);
        this.fullAt.delete(id);
        this.unstatedExpired++;
        cached = undefined;
      }
      if (cached !== undefined) {
        this.hits++;
        this.touch(id, cached);
        resolved.set(id, cached);
        hitIds.add(id);
      } else {
        this.misses++;
        missingSeen.add(id);
        missing.push(id);
      }
    }

    if (resolved.size > 0) this.served("own", clock() - t0);
    if (behind.length > 0) this.askBehind(behind);

    if (missing.length > 0) {
      const t1 = clock();
      const since = this.superseded.stamp();
      const asking = this.inner.fetchByIds(missing, hint);
      const copiesOnly = hint?.behind !== true && missing.every((id) => boundCopies.has(id));
      const answered = copiesOnly ? await unlessOut(asking, () => missing.every((id) => this.bound?.out?.(id) === true)) : await asking;
      if (answered === undefined) this.landBehind(missing, asking, { t1, floorSince, since, copies: new Map([...boundCopies].map(([id, c]) => [id, c.copy] as const)) });
      const fetched = answered ?? [];
      const innerMs = clock() - t1;
      const putAt = clock();
      for (const b of fetched) {
        if (floors !== undefined) {
          if (!floors.serves(b, floorSince)) continue;
          floors.observe(b.cellId, b.seq);
        }
        const held = this.bound?.heldSince?.(b);
        this.put(b.cellId, b, since, putAt, held !== undefined && held < t1 ? held : t1);
        this.compareRefetch(b, this.cfg.onTextChanged);
        if (b.partial !== true && this.cfg.onFullText !== undefined && this.cache.get(b.cellId) === b) {
          try {
            this.cfg.onFullText(b.cellId, b);
          } catch {
          }
        }
        resolved.set(b.cellId, b);
      }
      if (fetched.length > 0) this.served("inner", innerMs);
      const bound = this.bound;
      if (bound !== undefined) {
        for (const [id, { copy, at }] of boundCopies) {
          const got = resolved.get(id);
          if ((got !== undefined && got.partial !== true) || (answered !== undefined && bound.stands?.(id) !== true) || !this.superseded.admits(copy, hitSince)) continue;
          this.put(id, copy, hitSince, putAt, at);
          resolved.set(id, copy);
          if (answered !== undefined) bound.missed?.(id);
        }
        for (const id of missing) {
          const b = resolved.get(id);
          if (b !== undefined && this.cache.get(id) === b && this.standing(id) && this.pastBound(id, b, putAt)) this.stoodAt.set(b, putAt);
        }
      }
      for (const id of hitIds) {
        const b = resolved.get(id);
        if (b !== undefined && !this.superseded.admits(b, hitSince)) resolved.delete(id);
      }
    }

    if (floors !== undefined) for (const [id, b] of resolved) if (!floors.serves(b, floorSince)) resolved.delete(id);
    if (floors === undefined) for (const id of [...resolved.keys()]) if (this.erased.has(id)) resolved.delete(id);

    return cellIds.map((id) => resolved.get(id)).filter((b): b is RecalledBody => b !== undefined);
  }

  fence(): void {
    this.fenced = true;
  }

  forget(cellId: string): void {
    this.boundDropped.delete(cellId);
    if (this.cfg.floors !== undefined) this.cfg.floors.erase(cellId);
    else this.erased.set(cellId, ++this.eraseCount);
    this.cache.delete(cellId);
    this.partialAt.delete(cellId);
    this.fullAt.delete(cellId);
  }

  supersede(cellId: string, seq?: string): void {
    this.superseded.supersede(cellId, seq);
    this.cache.delete(cellId);
    this.partialAt.delete(cellId);
    this.fullAt.delete(cellId);
  }

  has(cellId: string): boolean {
    return this.cache.has(cellId);
  }

  peek(cellId: string): RecalledBody | undefined {
    if (this.fenced) throw new SessionClosedError("CachingBodySource.peek");
    if (this.cfg.floors?.refuses(cellId) === true) return undefined;
    return this.cache.get(cellId);
  }

  evict(cellId: string): boolean {
    this.partialAt.delete(cellId);
    this.fullAt.delete(cellId);
    return this.cache.delete(cellId);
  }

  invalidate(): void {
    this.cache.clear();
    this.partialAt.clear();
    this.fullAt.clear();
  }

  boundUnstated(bound: UnstatedTextBound | undefined): void {
    this.bound = bound;
  }

  fetchedAtOf(cellId: string): number | undefined {
    return this.cache.has(cellId) ? this.fullAt.get(cellId) : undefined;
  }

  expiredUnderBound(cellId: string): boolean {
    const b = this.cache.get(cellId);
    return b !== undefined && this.pastBound(cellId, b, (this.cfg.clock ?? (() => performance.now()))());
  }

  get stats(): CacheStats {
    return {
      hits: this.hits, misses: this.misses, evictions: this.evictions, entries: this.cache.size, olderNotCached: this.olderNotCached,
      ...(this.bound !== undefined ? { unstatedExpired: this.unstatedExpired } : {}),
    };
  }

  private pastBound(cellId: string, b: RecalledBody, now: number): boolean {
    const bound = this.bound;
    if (bound === undefined || b.partial === true) return false;
    if (now - (this.fullAt.get(cellId) ?? Number.NEGATIVE_INFINITY) < bound.ms) return false;
    if (now - (this.stoodAt.get(b) ?? Number.NEGATIVE_INFINITY) < PARTIAL_BODY_TTL_MS && this.standing(cellId)) return false;
    return unstatedText(b, bound);
  }

  private standing(cellId: string): boolean {
    return this.bound?.out?.(cellId) === true || this.bound?.stands?.(cellId) === true;
  }

  private askBehind(asked: readonly string[]): void {
    for (const id of asked) this.owedAsks.add(id);
    if (this.askingBehind || this.fenced || this.owedAsks.size === 0) return;
    const ids = [...this.owedAsks];
    this.owedAsks.clear();
    const marks = { t1: (this.cfg.clock ?? (() => performance.now()))(), floorSince: this.cfg.floors?.stamp() ?? 0, since: this.superseded.stamp(), copies: new Map(ids.map((id) => [id, this.cache.get(id)] as const)) };
    this.landBehind(ids, this.inner.fetchByIds(ids, { behind: true }), marks);
  }

  private landBehind(ids: readonly string[], asking: Promise<readonly RecalledBody[]>, marks: { readonly t1: number; readonly floorSince: number; readonly since: number; readonly copies: ReadonlyMap<string, RecalledBody | undefined> }): void {
    const { t1, floorSince, since, copies } = marks;
    const clock = this.cfg.clock ?? (() => performance.now());
    const floors = this.cfg.floors;
    this.askingBehind = true;
    void asking
      .then((fetched) => {
        if (this.fenced) return;
        const full = new Map(fetched.filter((b) => b.partial !== true).map((b) => [b.cellId, b] as const));
        for (const id of ids) {
          const was = copies.get(id);
          const b = full.get(id);
          if (b === undefined) {
            if (was === undefined || this.cache.get(id) !== was) continue;
            if (this.bound?.stands?.(id) === true) this.bound.missed?.(id);
            else this.evict(id);
            continue;
          }
          if (floors !== undefined) {
            if (!floors.serves(b, floorSince)) continue;
            floors.observe(id, b.seq);
          }
          if (was !== undefined) this.boundDropped.set(id, digestOf(was.plaintext));
          const held = this.bound?.heldSince?.(b);
          this.put(id, b, since, clock(), held !== undefined && held < t1 ? held : t1);
          this.compareRefetch(b, this.cfg.onTextChanged);
          if (this.cache.get(id) === b && this.standing(id) && this.pastBound(id, b, clock())) this.stoodAt.set(b, clock());
        }
      })
      .catch(() => undefined)
      .finally(() => {
        this.askingBehind = false;
        this.askBehind([]);
      });
  }
  private askingBehind = false;
  private readonly owedAsks = new Set<string>();

  private put(cellId: string, body: RecalledBody, since: number, at: number, fetchedAt: number): void {
    if (this.cfg.floors !== undefined ? this.cfg.floors.refuses(cellId) : this.erased.has(cellId)) return;
    if (!this.superseded.admits(body, since)) {
      this.olderNotCached++;
      return;
    }
    const held = this.cache.get(cellId);
    if (body.partial === true && held !== undefined && held.partial !== true) return;
    this.cache.delete(cellId);
    this.cache.set(cellId, body);
    if (body.partial === true) {
      this.partialAt.set(cellId, at);
      this.fullAt.delete(cellId);
    } else {
      this.partialAt.delete(cellId);
      this.fullAt.set(cellId, fetchedAt);
    }
    while (this.cache.size > this.cfg.maxEntries) {
      const oldest = this.cache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
      this.partialAt.delete(oldest);
      this.fullAt.delete(oldest);
      this.evictions++;
      try {
        this.cfg.onEvict?.(oldest);
      } catch {
      }
    }
  }

  private served(step: ServeStep, ms: number): void {
    try {
      this.cfg.onServed?.(step, ms);
    } catch {
    }
  }

  private readonly boundDropped = new Map<string, string>();
  private compareRefetch(b: RecalledBody, told: ((cellId: string) => void) | undefined): void {
    const was = this.boundDropped.get(b.cellId);
    if (was === undefined || b.partial === true) return;
    this.boundDropped.delete(b.cellId);
    if (was === digestOf(b.plaintext)) return;
    try {
      told?.(b.cellId);
    } catch {
    }
  }

  private touch(cellId: string, body: RecalledBody): void {
    this.cache.delete(cellId);
    this.cache.set(cellId, body);
  }
}

function digestOf(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
