import type { IndexEntry, RecalledBody, SaihmReadPort } from "../saihm_client/types.js";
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
}

const DEFAULT_RECALL_CONCURRENCY = 4;

export class SaihmBodySource implements BodySource {
  private index: Map<string, IndexEntry> | undefined;
  private forgotten: Set<string> | undefined;
  private readonly erased = new Set<string>();
  private readonly concurrency: number;
  private recallFailures = 0;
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
    const { index: idx, forgotten, generation: snapshotGen } = await this.ensureIndex();
    const found = new Map<string, RecalledBody>();
    const want = new Set(cellIds.filter((id) => !forgotten.has(id) && !this.refused(id)));

    const q = hint?.query?.trim();
    if (q) {
      for (const b of await this.safeRecall(q)) {
        if (want.has(b.cellId) && !found.has(b.cellId)) found.set(b.cellId, b);
      }
    }

    const misses = [...want].filter((id) => !found.has(id));
    const recalled = await mapWithConcurrency(misses, this.concurrency, async (id) => {
      const label = idx.get(id)?.label?.trim();
      if (!label) return undefined;
      return (await this.safeRecall(label)).find((b) => b.cellId === id);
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

  private async ensureIndex(): Promise<{ readonly index: Map<string, IndexEntry>; readonly forgotten: Set<string>; readonly generation: number }> {
    if (this.index !== undefined && this.forgotten !== undefined) return { index: this.index, forgotten: this.forgotten, generation: this.installedGeneration };
    const began = this.generation;
    const entries = await this.port.readIndex();
    const index = new Map(entries.filter((e) => !e.forgotten).map((e) => [e.cellId, e]));
    const forgotten = new Set(entries.filter((e) => e.forgotten).map((e) => e.cellId));
    const floors = this.wiring.floors;
    const erasedNow = floors !== undefined ? [...index.keys()].filter((id) => floors.refuses(id)) : [...this.erased];
    for (const id of erasedNow) {
      index.delete(id);
      forgotten.add(id);
    }
    if (began !== this.generation) {
      this.droppedIndexReads++;
      return { index, forgotten, generation: began };
    }
    this.index = index;
    this.forgotten = forgotten;
    this.installedGeneration = began;
    return { index, forgotten, generation: began };
  }

  private async safeRecall(query: string): Promise<RecalledBody[]> {
    try {
      const opts =
        this.cfg.recallTimeoutMs !== undefined ? { timeoutMs: this.cfg.recallTimeoutMs } : undefined;
      return await this.port.recallByQuery(query, opts);
    } catch {
      this.recallFailures++;
      return [];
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
