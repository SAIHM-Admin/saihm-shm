import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ChangesTracker, DEFAULT_FEED_LIVENESS_MS, feedLiveness, heldCovers, type ChangesTrackerStatus, type FeedHeartbeat, type FeedLiveness, type FeedPoint, type HeldVersion } from "../erasure/changes_feed.js";
import { applyChangesRead, ChangesFileReader, type ChangesPosition } from "../erasure/changes_reader.js";
import { ISO_UTC, type FeedHead } from "../erasure/feed_watcher.js";
import { writeFileAtomic } from "../store/atomic_write.js";
import { assertStateDir, ensureStateDir } from "../store/state_dir.js";

export const DEFAULT_CHANGE_FEED_POLL_MS = 1_000;
export const DEFAULT_RECONCILE_RETRY_MS = 60_000;
export const SHARE_STATES_FILENAME = "share-states.json";

export interface ChangeFeedHooks {
  readonly invalidate: (cellId: string, version: { readonly seq: string; readonly commitment: string }) => void | Promise<void>;
  readonly invalidateAll?: (lines: readonly OwedInvalidation[]) => Promise<ReadonlyMap<string, unknown>>;
  readonly onChanged?: (cellId: string, version: { readonly seq: string; readonly commitment: string }) => void | Promise<void>;
  readonly reconcileByListing?: () => Promise<boolean>;
}

export interface OwedInvalidation {
  readonly cellId: string;
  readonly version: { readonly seq: string; readonly commitment: string };
}

export interface ChangeFeedFollowerConfig {
  readonly path: string;
  readonly erasurePath: string;
  readonly shareStatesPath?: string;
  readonly agentIdHash: string;
  readonly pollMs?: number;
  readonly livenessMs?: number;
  readonly reconcileRetryMs?: number;
  readonly now?: () => number;
  readonly onError?: (err: unknown) => void;
  readonly timer?: boolean;
  readonly positionStore?: ChangesPositionStore;
}

export interface ChangesPositionStore {
  load(): Promise<ChangesPosition | undefined>;
  save(position: ChangesPosition): Promise<void>;
}

export interface ChangesKeptPositionStatus {
  readonly atStart: "not-started" | "resumed" | "none" | "unreadable";
  readonly cleanAtStart: boolean;
  readonly saving: "not-asked" | "on" | "stopped-by-gap";
  readonly saves: number;
  readonly saveFailures: number;
  readonly lastFailure: string | null;
}

export interface ChangeFeedFollowerStatus {
  readonly path: string;
  readonly position: ChangesPosition;
  readonly tracker: ChangesTrackerStatus;
  readonly owedRefetch: number;
  readonly reconcileOwed: boolean;
  readonly liveness: FeedLiveness | null;
  readonly pulls: number;
  readonly applied: number;
  readonly echoesSkipped: number;
  readonly hookFailures: number;
  readonly reconcileAttempts: number;
  readonly reconcileCompleted: number;
  readonly keptPosition?: ChangesKeptPositionStatus;
}

export class ChangeFeedFollower {
  private readonly tracker = new ChangesTracker();
  private reader: ChangesFileReader;
  private readonly ownWrites = new Map<string, HeldVersion>();
  private chain: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private started = false;
  private closed = false;
  private lastReconcileAttempt: number | null = null;
  private liveness: FeedLiveness | null = null;
  private readonly counters = { pulls: 0, applied: 0, echoesSkipped: 0, hookFailures: 0, reconcileAttempts: 0, reconcileCompleted: 0 };
  private readonly now: () => number;
  private readonly onError: (err: unknown) => void;
  private readonly kept: { atStart: ChangesKeptPositionStatus["atStart"]; cleanAtStart: boolean; saving: ChangesKeptPositionStatus["saving"]; saves: number; saveFailures: number; lastFailure: string | null } = {
    atStart: "not-started",
    cleanAtStart: false,
    saving: "not-asked",
    saves: 0,
    saveFailures: 0,
    lastFailure: null,
  };
  private lastSaved: ChangesPosition | undefined;
  private inStartPull = false;
  private startGaps = 0;
  private gapBeforeKeep = false;

  constructor(
    private readonly cfg: ChangeFeedFollowerConfig,
    private readonly hooks: ChangeFeedHooks,
  ) {
    this.reader = new ChangesFileReader({ path: cfg.path, agentIdHash: cfg.agentIdHash, start: "end", ...(cfg.positionStore !== undefined ? { trackPrefix: true } : {}) });
    this.now = cfg.now ?? Date.now;
    this.onError =
      cfg.onError ??
      ((err) => {
        throw err;
      });
  }

  async start(): Promise<void> {
    if (this.closed) throw new Error("ChangeFeedFollower.start() after close()");
    if (this.started) return;
    this.started = true;
    let resumeFrom: ChangesPosition | undefined;
    if (this.cfg.positionStore !== undefined) {
      try {
        resumeFrom = await this.cfg.positionStore.load();
        this.kept.atStart = resumeFrom === undefined ? "none" : "resumed";
      } catch (e) {
        this.kept.atStart = "unreadable";
        this.kept.lastFailure = `load: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    if (resumeFrom !== undefined) {
      this.reader = new ChangesFileReader({ path: this.cfg.path, agentIdHash: this.cfg.agentIdHash, start: resumeFrom, trackPrefix: true });
      this.lastSaved = resumeFrom;
    } else {
      this.tracker.observeUnreadable();
    }
    this.inStartPull = true;
    try {
      await this.pull();
    } finally {
      this.inStartPull = false;
    }
    this.kept.cleanAtStart = resumeFrom !== undefined && this.startGaps === 0 && this.tracker.owed().refetch.length === 0 && this.liveness?.live === true;
    if (this.cfg.timer !== false) {
      this.timer = setInterval(() => {
        this.pull().catch((err) => this.onError(err));
      }, this.cfg.pollMs ?? DEFAULT_CHANGE_FEED_POLL_MS);
      this.timer.unref();
    }
  }

  close(): void {
    this.closed = true;
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  settled(): Promise<void> {
    return this.chain.then(() => undefined);
  }

  keepPosition(): Promise<void> {
    if (this.cfg.positionStore === undefined || this.closed) return Promise.resolve();
    if (this.kept.saving === "not-asked") this.kept.saving = "on";
    const p = this.chain.then(() => this.saveIfDue());
    this.chain = p.then(
      () => undefined,
      () => undefined,
    );
    return p.then(
      () => undefined,
      () => undefined,
    );
  }

  erasureProgress(point: { readonly ino: number; readonly offset: number }): void {
    this.tracker.erasureFeedConsumed({ ino: point.ino, bytes: point.offset });
  }

  erased(cellId: string): void {
    this.tracker.erased(cellId);
  }

  noteOwnWrite(receipt: { readonly cellId: string; readonly seq?: string; readonly commitment?: string }): void {
    if (receipt.seq === undefined || receipt.commitment === undefined) return;
    const cur = this.ownWrites.get(receipt.cellId);
    if (cur !== undefined && heldCovers({ seq: receipt.seq, commitment: receipt.commitment }, cur) && cur.seq !== receipt.seq) return;
    this.ownWrites.set(receipt.cellId, { seq: receipt.seq, commitment: receipt.commitment });
  }

  appliedCursor(): string | null {
    return this.tracker.appliedCursor();
  }

  get status(): ChangeFeedFollowerStatus {
    const owed = this.tracker.owed();
    return {
      path: this.cfg.path,
      position: this.reader.position,
      tracker: this.tracker.status(),
      owedRefetch: owed.refetch.length,
      reconcileOwed: owed.reconcile !== null,
      liveness: this.liveness,
      ...this.counters,
      ...(this.cfg.positionStore !== undefined ? { keptPosition: { ...this.kept } } : {}),
    };
  }

  pull(): Promise<void> {
    const p = this.chain.then(() => this.run());
    this.chain = p.then(
      () => undefined,
      () => undefined,
    );
    return p;
  }

  private async run(): Promise<void> {
    if (this.closed) return;
    this.counters.pulls++;
    const read = await this.reader.read();
    const feedNow = await erasureFeedPoint(this.cfg.erasurePath);
    applyChangesRead(this.tracker, read, feedNow);
    const gaps = read.items.filter((it) => it.kind === "unreadable" || (it.kind === "line" && it.line.kind === "gap")).length;
    if (this.inStartPull) this.startGaps += gaps;
    else if (gaps > 0 && this.kept.saving === "on") this.kept.saving = "stopped-by-gap";
    else if (gaps > 0 && this.kept.saving === "not-asked") this.gapBeforeKeep = true;
    await this.applyOwedWrites();
    await this.maybeReconcile();
    this.liveness = await this.readLiveness();
    await this.saveIfDue();
  }

  private async saveIfDue(): Promise<void> {
    const store = this.cfg.positionStore;
    if (store === undefined || this.closed) return;
    if (this.gapBeforeKeep && this.kept.saving === "on") this.kept.saving = "stopped-by-gap";
    if (this.kept.saving !== "on") return;
    if (this.tracker.owed().refetch.length > 0) return;
    const pos = this.reader.position;
    if (pos.ino === null) return;
    const last = this.lastSaved;
    if (last !== undefined && last.ino === pos.ino && last.offset === pos.offset && last.prefix?.sha256 === pos.prefix?.sha256 && last.head?.sha256 === pos.head?.sha256) return;
    try {
      await store.save(pos);
      this.lastSaved = pos;
      this.kept.saves++;
    } catch (e) {
      this.kept.saveFailures++;
      this.kept.lastFailure = `save: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  private async applyOwedWrites(): Promise<void> {
    const owed = this.tracker.owed().refetch;
    let notDone: ReadonlyMap<string, unknown> | undefined;
    if (this.hooks.invalidateAll !== undefined && owed.length > 0) {
      try {
        notDone = await this.hooks.invalidateAll(owed.map((w) => ({ cellId: w.cellId, version: { seq: w.seq, commitment: w.commitment } })));
      } catch (err) {
        notDone = new Map(owed.map((w) => [w.cellId, err] as const));
      }
    }
    for (const w of owed) {
      const echo = heldCovers(w, this.ownWrites.get(w.cellId));
      const version = { seq: w.seq, commitment: w.commitment };
      try {
        if (notDone === undefined) await this.hooks.invalidate(w.cellId, version);
        else if (notDone.has(w.cellId)) throw notDone.get(w.cellId);
        if (!echo) await this.hooks.onChanged?.(w.cellId, version);
      } catch (err) {
        this.counters.hookFailures++;
        this.onError(err);
        continue;
      }
      if (echo) this.counters.echoesSkipped++;
      else this.counters.applied++;
      this.tracker.appliedWrite(w.cellId, w.seq);
    }
  }

  private async maybeReconcile(): Promise<void> {
    const ticket = this.tracker.owed().reconcile;
    if (ticket === null || this.hooks.reconcileByListing === undefined) return;
    const t = this.now();
    if (this.lastReconcileAttempt !== null && t - this.lastReconcileAttempt < (this.cfg.reconcileRetryMs ?? DEFAULT_RECONCILE_RETRY_MS)) return;
    this.lastReconcileAttempt = t;
    this.counters.reconcileAttempts++;
    let complete: boolean;
    try {
      complete = await this.hooks.reconcileByListing();
    } catch (err) {
      this.counters.hookFailures++;
      this.onError(err);
      return;
    }
    if (!complete) return;
    this.counters.reconcileCompleted++;
    this.tracker.reconciled(ticket);
  }

  private async readLiveness(): Promise<FeedLiveness> {
    const path = this.cfg.shareStatesPath ?? join(dirname(this.cfg.path), SHARE_STATES_FILENAME);
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return feedLiveness("absent", this.now(), this.cfg.livenessMs ?? DEFAULT_FEED_LIVENESS_MS);
      return feedLiveness("unreadable", this.now(), this.cfg.livenessMs ?? DEFAULT_FEED_LIVENESS_MS);
    }
    return feedLiveness(readHeartbeat(text), this.now(), this.cfg.livenessMs ?? DEFAULT_FEED_LIVENESS_MS);
  }
}

const isKeptHash = (h: unknown): h is FeedHead =>
  typeof h === "object" && h !== null && Number.isSafeInteger((h as FeedHead).len) && (h as FeedHead).len > 0 && typeof (h as FeedHead).sha256 === "string" && /^[0-9a-f]{64}$/.test((h as FeedHead).sha256);

export class FileChangesPositionStore implements ChangesPositionStore {
  private readonly feed: string;

  constructor(
    readonly path: string,
    feed: { readonly changesPath: string; readonly agentIdHash: string },
  ) {
    this.feed = createHash("sha256").update(JSON.stringify([feed.changesPath, feed.agentIdHash])).digest("hex");
  }

  async load(): Promise<ChangesPosition | undefined> {
    assertStateDir("FileChangesPositionStore", dirname(this.path));
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
    let o: Record<string, unknown>;
    try {
      const doc: unknown = JSON.parse(text);
      if (typeof doc !== "object" || doc === null || Array.isArray(doc)) throw new Error("not an object");
      o = doc as Record<string, unknown>;
    } catch {
      throw new Error("the kept change-feed position is not a JSON object");
    }
    if (o["v"] !== 1) throw new Error("the kept change-feed position is of another version");
    if (o["feed"] !== this.feed) throw new Error("the kept change-feed position was kept for another change feed (path or identity)");
    const ino = o["ino"];
    const offset = o["offset"];
    if (!Number.isSafeInteger(ino) || (ino as number) < 0 || !Number.isSafeInteger(offset) || (offset as number) < 0) throw new Error("the kept change-feed position is malformed");
    const head = o["head"];
    const prefix = o["prefix"];
    if (head !== undefined && !isKeptHash(head)) throw new Error("the kept change-feed position's first-line hash is malformed");
    if ((offset as number) > 0 && (!isKeptHash(prefix) || prefix.len !== offset)) throw new Error("the kept change-feed position carries no hash of the bytes before it");
    return {
      ino: ino as number,
      offset: offset as number,
      ...(isKeptHash(head) ? { head: { len: head.len, sha256: head.sha256 } } : {}),
      ...(isKeptHash(prefix) ? { prefix: { len: prefix.len, sha256: prefix.sha256 } } : {}),
    };
  }

  async save(position: ChangesPosition): Promise<void> {
    if (position.ino === null) throw new Error("FileChangesPositionStore: no file was read: there is no position to keep");
    await ensureStateDir("FileChangesPositionStore", dirname(this.path));
    await writeFileAtomic(
      this.path,
      JSON.stringify({
        v: 1,
        feed: this.feed,
        ino: position.ino,
        offset: position.offset,
        ...(position.head !== undefined ? { head: { len: position.head.len, sha256: position.head.sha256 } } : {}),
        ...(position.prefix !== undefined ? { prefix: { len: position.prefix.len, sha256: position.prefix.sha256 } } : {}),
      }),
    );
  }
}

export async function erasureFeedPoint(path: string): Promise<FeedPoint | null> {
  for (const p of [path, `${path}.1`]) {
    try {
      const st = await stat(p);
      return { ino: st.ino, bytes: st.size };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  return null;
}

export function readHeartbeat(text: string): FeedHeartbeat | "unreadable" {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return "unreadable";
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return "unreadable";
  const d = doc as Record<string, unknown>;
  if (d["v"] !== 1) return "unreadable";
  const asOf = d["asOf"];
  let asOfMs: number | null = null;
  if (asOf !== null && asOf !== undefined) {
    if (typeof asOf !== "string" || !ISO_UTC.test(asOf)) return "unreadable";
    const t = Date.parse(asOf);
    if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 19) !== asOf.slice(0, 19)) return "unreadable";
    asOfMs = t;
  }
  const stopped = d["stopped"];
  if (stopped !== null && stopped !== undefined && (typeof stopped !== "string" || stopped === "")) return "unreadable";
  return { asOfMs, stopped: typeof stopped === "string" ? stopped : null };
}
