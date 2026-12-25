import type { IndexEntry, SaihmReadPort } from "../saihm_client/types.js";

export type ErasureListener = (cellId: string) => void | Promise<void>;

export type ErasureBatchListener = (cellIds: readonly string[]) => void | Promise<void>;

export interface HostLimit {
  readonly within: (run: () => Promise<void>) => Promise<boolean>;
  readonly cutOff: (listener: ErasureListener, cellIds: readonly string[], running?: Promise<void>) => void;
  readonly failed?: (listener: ErasureListener, cellId: string, e: unknown) => void;
  readonly ahead?: (cellIds: readonly string[]) => Promise<void>;
  readonly begun?: (cellIds: readonly string[], hosts: readonly ErasureListener[]) => void;
  readonly settled?: (cellIds: readonly string[]) => void;
  readonly delivered?: (listener: ErasureListener, cellId: string) => void;
}

export class ErasureBus {
  private readonly listeners = new Set<ErasureListener>();
  private readonly batchListeners = new Set<ErasureBatchListener>();
  private readonly hostListeners = new Set<ErasureListener>();
  private hostLimitOf: (() => HostLimit) | undefined;

  boundHosts(limit: () => HostLimit): void {
    this.hostLimitOf = limit;
  }
  private hostsNow = false;

  subscribe(listener: ErasureListener): () => void {
    if (this.hostsNow) return this.subscribeHost(listener);
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeOwn(listener: ErasureListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeHost(listener: ErasureListener): () => void {
    this.hostListeners.add(listener);
    return () => {
      this.hostListeners.delete(listener);
    };
  }

  hostsFromNow(): void {
    this.hostsNow = true;
  }

  subscribeBatch(listener: ErasureBatchListener): () => void {
    if (this.hostsNow) return this.subscribeHost((cellId) => listener([cellId]));
    this.batchListeners.add(listener);
    return () => {
      this.batchListeners.delete(listener);
    };
  }

  get subscriberCount(): number {
    return this.listeners.size + this.batchListeners.size + this.hostListeners.size;
  }

  async publish(cellIds: readonly string[], onCell?: () => void, host?: HostLimit): Promise<void> {
    const failures: unknown[] = [];
    const progress = (): void => {
      try {
        onCell?.();
      } catch {
      }
    };
    const batch = cellIds.length === 0 ? [] : [...this.batchListeners];
    const hosts = cellIds.length === 0 ? [] : [...this.hostListeners];
    const limit = host ?? this.hostLimitOf?.();
    if (hosts.length > 0) limit?.begun?.(cellIds, hosts);
    const batchSettled = Promise.allSettled(batch.map((fn) => (async () => fn(cellIds))()));
    for (const cellId of cellIds) {
      const snapshot = [...this.listeners];
      const results = await Promise.allSettled(
        snapshot.map((fn) => (async () => fn(cellId))()),
      );
      for (const r of results) {
        if (r.status === "rejected") failures.push(r.reason);
      }
      progress();
    }
    for (const r of await batchSettled) {
      if (r.status === "rejected") failures.push(r.reason);
    }
    await this.hostPhase(hosts, cellIds, limit, progress, failures);
    if (failures.length > 0) {
      throw new AggregateError(failures, `erasure fan-out: ${failures.length} listener(s) failed`);
    }
  }

  async publishHosts(cellIds: readonly string[]): Promise<void> {
    const failures: unknown[] = [];
    await this.hostPhase(cellIds.length === 0 ? [] : [...this.hostListeners], cellIds, this.hostLimitOf?.(), () => {}, failures);
    if (failures.length > 0) {
      throw new AggregateError(failures, `erasure fan-out: ${failures.length} listener(s) failed`);
    }
  }

  private async hostPhase(hosts: readonly ErasureListener[], cellIds: readonly string[], limit: HostLimit | undefined, progress: () => void, failures: unknown[]): Promise<void> {
    if (hosts.length === 0) return;
    if (limit?.ahead !== undefined) {
      try {
        await limit.ahead(cellIds);
      } catch {
      }
    }
    const hostsSettled = await Promise.allSettled(
      hosts.map(async (fn) => {
        for (let i = 0; i < cellIds.length; i++) {
          let started: Promise<void> | undefined;
          const run = (): Promise<void> => (started = (async () => fn(cellIds[i]!))());
          let answered = false;
          try {
            if (limit === undefined) await run();
            else if (!(await limit.within(run))) return limit.cutOff(fn, cellIds.slice(i), started);
            else answered = true;
          } catch (e) {
            if (limit?.failed === undefined) failures.push(e);
            else limit.failed(fn, cellIds[i]!, e);
          } finally {
            progress();
          }
          if (answered) limit?.delivered?.(fn, cellIds[i]!);
        }
      }),
    );
    for (const r of hostsSettled) {
      if (r.status === "rejected") failures.push(r.reason);
    }
    try {
      limit?.settled?.(cellIds);
    } catch (e) {
      failures.push(e);
    }
  }
}

export interface AbsenceRule {
  readonly confirmMs?: number;
  readonly sourceRead?: (cellId: string) => boolean;
  readonly sourceConfirmMs?: number;
  readonly onConfirmed?: (cellIds: readonly string[]) => (() => void) | void;
  readonly onMissing?: (cellIds: readonly string[]) => void | Promise<void>;
  readonly onBack?: (cellIds: readonly string[]) => void | Promise<void>;
  readonly now?: () => number;
}

export class ErasureDetector {
  private liveBaseline = new Set<string>();
  private primed = false;
  private readonly missingSince = new Map<string, number>();
  private readonly sourceGone = new Set<string>();
  private readonly rule: AbsenceRule;

  constructor(
    private readonly port: SaihmReadPort,
    private readonly bus: ErasureBus,
    rule: AbsenceRule = { confirmMs: 0 },
  ) {
    this.rule = rule;
  }

  prime(entries: readonly IndexEntry[]): void {
    this.liveBaseline = new Set(entries.filter((e) => !e.forgotten).map((e) => e.cellId));
    this.primed = true;
  }

  watchMissing(cellIds: Iterable<string>, since: number): void {
    for (const id of cellIds) if (!this.missingSince.has(id)) this.missingSince.set(id, since);
  }

  listsLive(cellId: string): boolean {
    return this.liveBaseline.has(cellId);
  }

  isMissing(cellId: string): boolean {
    return this.missingSince.has(cellId);
  }

  missing(): ReadonlyMap<string, number> {
    return this.missingSince;
  }

  async checkOnce(current?: () => boolean, progress?: () => void): Promise<string[]> {
    if (!this.primed) throw new Error("ErasureDetector.checkOnce() before prime() — fail-closed");
    const began = (this.rule.now ?? (() => performance.now()))();
    const entries = await this.port.readIndex();
    if (current !== undefined && !current()) throw new Error("ErasureDetector.checkOnce(): the check was abandoned while its index read was out — the read is discarded");
    try {
      progress?.();
    } catch {
    }
    const nowLive = new Set(entries.filter((e) => !e.forgotten).map((e) => e.cellId));
    const flagged = new Set(entries.filter((e) => e.forgotten).map((e) => e.cellId));
    const erased: string[] = [];
    const missed: string[] = [];
    const back: string[] = [];
    const confirmed: string[] = [];
    const bySource = this.rule.sourceRead;
    const sourceMs = this.rule.sourceConfirmMs;
    for (const id of new Set([...this.liveBaseline, ...this.missingSince.keys()])) {
      const since = this.missingSince.get(id);
      if (nowLive.has(id)) {
        if (since !== undefined) back.push(id);
      } else if (flagged.has(id)) erased.push(id);
      else if (this.sourceGone.has(id)) continue;
      else if (since !== undefined && this.rule.confirmMs !== undefined && began - since >= this.rule.confirmMs) erased.push(id);
      else if (since !== undefined && bySource !== undefined && sourceMs !== undefined && began - since >= sourceMs && bySource(id)) {
        erased.push(id);
        confirmed.push(id);
      } else missed.push(id);
    }
    for (const id of missed) if (!this.missingSince.has(id)) this.missingSince.set(id, began);
    for (const id of back) {
      this.missingSince.delete(id);
      this.sourceGone.delete(id);
    }
    if (missed.length > 0) await this.rule.onMissing?.(missed);
    if (back.length > 0) await this.rule.onBack?.(back);
    if (erased.length > 0) {
      const release = confirmed.length > 0 ? this.rule.onConfirmed?.(confirmed) : undefined;
      try {
        await this.bus.publish(erased, progress);
      } finally {
        if (typeof release === "function") release();
      }
    }
    const watched = new Set(confirmed);
    for (const id of erased) {
      if (watched.has(id)) this.sourceGone.add(id);
      else {
        this.missingSince.delete(id);
        this.sourceGone.delete(id);
      }
    }
    if (current === undefined || current()) this.liveBaseline = nowLive;
    return erased;
  }
}
