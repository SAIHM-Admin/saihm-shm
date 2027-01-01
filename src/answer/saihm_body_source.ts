import { PartialAnswerError, nothingInAPart, type IndexEntry, type RecallFailing, type RecallOptions, type RecalledBody, type SaihmReadPort } from "../saihm_client/types.js";
import { Answering } from "../saihm_client/answering.js";
import { mapWithConcurrency } from "../util/concurrency.js";
import type { VersionFloors } from "./supersede.js";
import type { BodyFetchHint, BodySource } from "./types.js";

export interface SaihmBodySourceConfig {
  readonly recallTimeoutMs?: number;
  readonly recallConcurrency?: number;
}

export interface SaihmBodySourceWiring {
  readonly floors?: VersionFloors;
  readonly refusePreview?: (entry: IndexEntry) => boolean;
  readonly readsCurrent?: (cellId: string) => boolean;
}

const DEFAULT_RECALL_CONCURRENCY = 4;

export const RECALL_FAILURES_STOP = 3;
export const SLOW_FAILURE_MS = 1_000;

export class SaihmBodySource implements BodySource {
  private index: Map<string, IndexEntry> | undefined;
  private forgotten: Set<string> | undefined;
  private readonly erased = new Set<string>();
  private readonly concurrency: number;
  private recallFailures = 0;
  private readonly answering = new Answering();
  private indexHung: RecallFailing | undefined;
  private lastEntries: readonly IndexEntry[] | undefined;
  private tier3Fallbacks = 0;
  private refusedPreviews = 0;
  private generation = 0;
  private installedGeneration = 0;
  private readonly erasedAt = new Map<string, number>();
  private droppedIndexReads = 0;

  constructor(
    private readonly port: SaihmReadPort,
    private readonly cfg: SaihmBodySourceConfig = {},
    private readonly wiring: SaihmBodySourceWiring = {},
  ) {
    const rc = cfg.recallConcurrency;
    this.concurrency =
      typeof rc === "number" && Number.isInteger(rc) && rc >= 1 ? rc : DEFAULT_RECALL_CONCURRENCY;
  }

  forget(cellId: string): void {
    if (this.wiring.floors !== undefined) this.wiring.floors.erase(cellId);
    else this.erased.add(cellId);
    this.index?.delete(cellId);
    this.forgotten?.add(cellId);
    this.erasedAt.set(cellId, this.generation);
    this.generation++;
  }

  private refused(cellId: string): boolean {
    return this.wiring.floors !== undefined ? this.wiring.floors.refuses(cellId) : this.erased.has(cellId);
  }

  async fetchByIds(cellIds: readonly string[], hint?: BodyFetchHint): Promise<RecalledBody[]> {
    const floors = this.wiring.floors;
    const since = floors?.stamp() ?? 0;
    const began = performance.now();
    const { index: idx, forgotten, generation: snapshotGen, hung } = await this.ensureIndex();
    const direct = (id: string): boolean => this.wiring.readsCurrent?.(id) === true;
    const stop = (id: string): boolean => {
      const f = this.answering.failures ?? this.portFailing(id);
      return (hung && !direct(id)) || (f !== undefined && f.waiting !== true && f.at >= began && (f.inARow >= RECALL_FAILURES_STOP || f.ms >= SLOW_FAILURE_MS));
    };
    const found = new Map<string, RecalledBody>();
    const want = new Set(cellIds.filter((id) => !forgotten.has(id) && !this.refused(id)));

    const q = hint?.query?.trim();
    if (q && (!hung || [...want].some(direct))) {
      for (const b of await this.safeRecall(q)) {
        if (want.has(b.cellId) && !found.has(b.cellId)) found.set(b.cellId, b);
      }
    }

    const misses = [...want].filter((id) => !found.has(id));
    const recalled = await mapWithConcurrency(misses, this.concurrency, async (id) => {
      const label = idx.get(id)?.label?.trim();
      if (!label || stop(id)) return undefined;
      return (await this.safeRecall(label, id)).find((b) => b.cellId === id);
    });
    for (let i = 0; i < misses.length; i++) {
      const hit = recalled[i];
      if (hit) found.set(misses[i]!, hit);
    }

    for (const id of want) {
      if (found.has(id)) continue;
      const e = idx.get(id);
      if (!e || !e.label) continue;
      if ((this.erasedAt.get(id) ?? -1) >= snapshotGen || this.wiring.refusePreview?.(e) === true) {
        this.refusedPreviews++;
        continue;
      }
      found.set(id, { cellId: id, plaintext: e.label, epoch: e.epoch, tier: e.tier, partial: true });
      this.tier3Fallbacks++;
    }

    for (const [id, b] of found) {
      if (floors !== undefined) {
        if (!floors.serves(b, since)) found.delete(id);
        else floors.observe(id, b.seq);
      } else if (this.erased.has(id)) found.delete(id);
    }

    return cellIds.map((id) => found.get(id)).filter((b): b is RecalledBody => b !== undefined);
  }

  invalidate(): void {
    this.index = undefined;
    this.forgotten = undefined;
    this.generation++;
  }

  private async ensureIndex(): Promise<{ readonly index: Map<string, IndexEntry>; readonly forgotten: Set<string>; readonly generation: number; readonly hung: boolean }> {
    if (this.index !== undefined && this.forgotten !== undefined) return { index: this.index, forgotten: this.forgotten, generation: this.installedGeneration, hung: false };
    const began = this.generation;
    const t0 = performance.now();
    let entries: readonly IndexEntry[];
    try {
      entries = await this.answering.wait(() => this.port.readIndex());
      this.indexHung = undefined;
      this.lastEntries = entries;
    } catch (e) {
      const at = performance.now();
      const hung = at - t0 >= SLOW_FAILURE_MS && this.port.recallFailing === undefined;
      this.indexHung = hung ? { at, ms: at - t0, inARow: 1 } : undefined;
      this.recallFailures++;
      if (this.lastEntries === undefined) throw e;
      return { ...this.snapshotOf(this.lastEntries), generation: 0, hung };
    }
    const { index, forgotten } = this.snapshotOf(entries);
    if (began !== this.generation) {
      this.droppedIndexReads++;
      return { index, forgotten, generation: began, hung: false };
    }
    this.index = index;
    this.forgotten = forgotten;
    this.installedGeneration = began;
    return { index, forgotten, generation: began, hung: false };
  }

  private snapshotOf(entries: readonly IndexEntry[]): { readonly index: Map<string, IndexEntry>; readonly forgotten: Set<string> } {
    const index = new Map(entries.filter((e) => !e.forgotten).map((e) => [e.cellId, e]));
    const forgotten = new Set(entries.filter((e) => e.forgotten).map((e) => e.cellId));
    const floors = this.wiring.floors;
    const erasedNow = floors !== undefined ? [...index.keys()].filter((id) => floors.refuses(id)) : [...this.erased];
    for (const id of erasedNow) {
      index.delete(id);
      forgotten.add(id);
    }
    return { index, forgotten };
  }

  noteIndex(entries: readonly IndexEntry[]): void {
    this.lastEntries = entries;
    this.indexHung = undefined;
  }

  private async safeRecall(query: string, cellId?: string): Promise<RecalledBody[]> {
    try {
      const opts =
        this.cfg.recallTimeoutMs !== undefined ? { timeoutMs: this.cfg.recallTimeoutMs } : undefined;
      const got = await this.answering.recall(() => this.ask(query, cellId, opts));
      this.indexHung = undefined;
      return got;
    } catch {
      this.recallFailures++;
      return [];
    }
  }

  private async ask(query: string, cellId: string | undefined, opts: RecallOptions | undefined): Promise<RecalledBody[]> {
    const { port } = this;
    if (cellId !== undefined && port.recallOf !== undefined) return port.recallOf(cellId, query, opts);
    if (port.recallByQueryWithMeta !== undefined) {
      const { bodies, complete } = await port.recallByQueryWithMeta(query, opts);
      if (complete === false && port.recallOf === undefined && !bodies.some((b) => cellId === undefined || b.cellId === cellId)) throw new PartialAnswerError("SAIHM did not find it in the memories it looked at, and did not look at all of them");
      return bodies;
    }
    try {
      return await port.recallByQuery(query, opts);
    } catch (e) {
      if (port.recallOf === undefined) throw e;
      return nothingInAPart(e);
    }
  }

  recallFailing(cellId: string): RecallFailing | undefined {
    const failed = this.port.recallFailing !== undefined ? (this.answering.failures ?? this.portFailing(cellId)) : this.answering.failing;
    return failed ?? (this.wiring.readsCurrent?.(cellId) === true ? undefined : this.indexHung);
  }

  private portFailing(cellId: string): RecallFailing | undefined {
    try {
      return this.port.recallFailing?.(cellId);
    } catch {
      return undefined;
    }
  }

  get stats(): { recallFailures: number; tier3Fallbacks: number } {
    return { recallFailures: this.recallFailures, tier3Fallbacks: this.tier3Fallbacks };
  }

  get previewsRefused(): number {
    return this.refusedPreviews;
  }

  get indexReadsDropped(): number {
    return this.droppedIndexReads;
  }
}
