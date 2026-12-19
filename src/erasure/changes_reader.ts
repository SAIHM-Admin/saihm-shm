import { createHash, type Hash } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { parseChangesLine, type ChangesLine, type ChangesTracker, type FeedPoint } from "./changes_feed.js";
import { FEED_MAX_LINE_BYTES, HEX64, feedHeadMatches, readFeedHead, splitCompleteLines, type FeedHead } from "./feed_watcher.js";

export interface ChangesPosition {
  readonly ino: number | null;
  readonly offset: number;
  readonly head?: FeedHead;
  readonly prefix?: FeedHead;
}

export type ChangesItem =
  | { readonly kind: "line"; readonly line: ChangesLine }
  | { readonly kind: "unreadable"; readonly outcome: "malformed" | "foreign" | "lost"; readonly reason: string }
  | { readonly kind: "ignored" };

export interface ChangesRead {
  readonly items: readonly ChangesItem[];
  readonly position: ChangesPosition;
}

export interface ChangesReaderConfig {
  readonly path: string;
  readonly agentIdHash: string;
  readonly start?: ChangesPosition | "end";
  readonly trackPrefix?: boolean;
}

const START: ChangesPosition = { ino: null, offset: 0 };

export class ChangesFileReader {
  private pos: ChangesPosition = START;
  private pendingStart: "end" | null = null;
  private running: { readonly ino: number; readonly len: number; readonly hash: Hash } | undefined;
  private verifyStart = false;

  constructor(private readonly cfg: ChangesReaderConfig) {
    if (!HEX64.test(cfg.agentIdHash)) throw new Error("ChangesFileReader: agentIdHash must be a 64-hex agentIdHash");
    if (cfg.start === "end") this.pendingStart = "end";
    else if (cfg.start !== undefined) {
      this.pos = cfg.start;
      this.verifyStart = cfg.trackPrefix === true && cfg.start.ino !== null && cfg.start.offset > 0;
    }
  }

  get position(): ChangesPosition {
    return this.pos;
  }

  async read(): Promise<ChangesRead> {
    let st;
    try {
      st = await stat(this.cfg.path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      st = undefined;
    }
    if (this.pendingStart === "end") {
      this.pendingStart = null;
      if (st === undefined) return { items: [], position: (this.pos = START) };
      const head = await this.headOf(this.cfg.path, st.ino);
      const prefix = this.cfg.trackPrefix === true && st.size > 0 ? await this.startPrefix(this.cfg.path, st.ino, st.size) : undefined;
      this.pos = { ino: st.ino, offset: st.size, ...(head !== undefined ? { head } : {}), ...(prefix !== undefined ? { prefix } : {}) };
      return { items: [], position: this.pos };
    }
    const items: ChangesItem[] = [];
    const verify = this.verifyStart;
    if (st === undefined) {
      if (this.pos.ino !== null) {
        const drained = await this.drainPredecessor(this.pos.ino, items, verify);
        if (!drained) items.push(lost("the change feed vanished and its predecessor is not the file being read"));
        this.pos = START;
      }
      this.verifyStart = false;
      return { items, position: this.pos };
    }
    if (this.pos.ino !== null) {
      const reused = st.ino === this.pos.ino && this.pos.head !== undefined && !(await this.headMatches(this.cfg.path, st.ino, this.pos.head));
      if (reused) {
        items.push(lost("the file has this reader's inode number but another first line: the file being read is gone"));
        this.pos = { ino: st.ino, offset: 0 };
      } else if (st.ino !== this.pos.ino) {
        const drained = await this.drainPredecessor(this.pos.ino, items, verify);
        if (!drained) items.push(lost("rotated, and the predecessor is not the file being read: its unread lines are gone"));
        this.pos = { ino: st.ino, offset: 0 };
      } else if (st.size < this.pos.offset) {
        items.push(lost("the file shrank: lines were rewritten or truncated in place"));
        this.pos = { ino: st.ino, offset: 0 };
      } else if (verify && !(await this.prefixHolds(this.cfg.path, st.ino))) {
        items.push(lost("the bytes before the saved position changed or cannot be checked: the file was rewritten in place"));
        this.pos = { ino: st.ino, offset: 0 };
      }
    } else {
      this.pos = { ino: st.ino, offset: 0 };
    }
    if (st.size > this.pos.offset) await this.consume(this.cfg.path, st.ino, this.pos.offset, st.size, false, items);
    this.verifyStart = false;
    return { items, position: this.pos };
  }

  private async drainPredecessor(ino: number, items: ChangesItem[], verify = false): Promise<boolean> {
    const pred = `${this.cfg.path}.1`;
    let st;
    try {
      st = await stat(pred);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw e;
    }
    if (st.ino !== ino || !st.isFile()) return false;
    if (this.pos.head !== undefined && !(await this.headMatches(pred, ino, this.pos.head))) return false;
    if (verify && this.pos.offset > 0 && (st.size < this.pos.offset || !(await this.prefixHolds(pred, ino)))) return false;
    if (st.size > this.pos.offset) {
      const ok = await this.consume(pred, ino, this.pos.offset, st.size, true, items);
      if (!ok) return false;
    }
    return true;
  }

  private async consume(path: string, ino: number, from: number, to: number, final: boolean, items: ChangesItem[]): Promise<boolean> {
    let buf = Buffer.alloc(to - from);
    let head: FeedHead | undefined;
    const fh = await open(path, "r");
    try {
      if ((await fh.stat()).ino !== ino) return false;
      const { bytesRead } = await fh.read(buf, 0, buf.length, from);
      buf = buf.subarray(0, bytesRead);
      head = from === 0 || this.pos.ino !== ino || this.pos.head === undefined ? ((await readFeedHead(fh)) ?? undefined) : this.pos.head;
    } finally {
      await fh.close();
    }
    const { lines, consumedBytes } = splitCompleteLines(buf);
    for (const raw of lines) {
      const v = parseChangesLine(raw, this.cfg.agentIdHash);
      if (v.ok) items.push({ kind: "line", line: v.line });
      else if (v.outcome === "ignored") items.push({ kind: "ignored" });
      else items.push({ kind: "unreadable", outcome: v.outcome, reason: v.reason });
    }
    const partialLeft = final && consumedBytes < buf.length;
    if (partialLeft) {
      items.push(lost(buf.length - consumedBytes > FEED_MAX_LINE_BYTES ? "an over-long unterminated line was left in the predecessor" : "a partial last line was left in the predecessor"));
    }
    const used = partialLeft ? buf.length : consumedBytes;
    const prefix = this.advancePrefix(ino, from, buf.subarray(0, used));
    this.pos = { ino, offset: from + used, ...(head !== undefined ? { head } : {}), ...(prefix !== undefined ? { prefix } : {}) };
    return true;
  }

  private advancePrefix(ino: number, from: number, bytes: Buffer): FeedHead | undefined {
    if (this.cfg.trackPrefix !== true) return undefined;
    const r = this.running;
    const hash = from === 0 ? createHash("sha256") : r !== undefined && r.ino === ino && r.len === from ? r.hash : undefined;
    if (hash === undefined) {
      this.running = undefined;
      return undefined;
    }
    hash.update(bytes);
    const len = from + bytes.length;
    this.running = { ino, len, hash };
    return len > 0 ? { len, sha256: hash.copy().digest("hex") } : undefined;
  }

  private async startPrefix(path: string, ino: number, len: number): Promise<FeedHead | undefined> {
    const hash = await hashPrefix(path, ino, len);
    if (hash === undefined) return undefined;
    this.running = { ino, len, hash };
    return { len, sha256: hash.copy().digest("hex") };
  }

  private async prefixHolds(path: string, ino: number): Promise<boolean> {
    const p = this.pos.prefix;
    if (p === undefined || p.len !== this.pos.offset) return false;
    const hash = await hashPrefix(path, ino, p.len);
    if (hash === undefined || hash.copy().digest("hex") !== p.sha256) return false;
    this.running = { ino, len: p.len, hash };
    return true;
  }

  private async headOf(path: string, ino: number): Promise<FeedHead | undefined> {
    let fh;
    try {
      fh = await open(path, "r");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
    try {
      if ((await fh.stat()).ino !== ino) return undefined;
      return (await readFeedHead(fh)) ?? undefined;
    } finally {
      await fh.close();
    }
  }

  private async headMatches(path: string, ino: number, head: FeedHead): Promise<boolean> {
    let fh;
    try {
      fh = await open(path, "r");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw e;
    }
    try {
      return (await fh.stat()).ino === ino && (await feedHeadMatches(fh, head));
    } finally {
      await fh.close();
    }
  }
}

function lost(reason: string): ChangesItem {
  return { kind: "unreadable", outcome: "lost", reason };
}

async function hashPrefix(path: string, ino: number, len: number): Promise<Hash | undefined> {
  let fh;
  try {
    fh = await open(path, "r");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  try {
    if ((await fh.stat()).ino !== ino) return undefined;
    const h = createHash("sha256");
    const buf = Buffer.alloc(64 * 1024);
    for (let pos = 0; pos < len; ) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, len - pos), pos);
      if (bytesRead === 0) return undefined;
      h.update(buf.subarray(0, bytesRead));
      pos += bytesRead;
    }
    return h;
  } finally {
    await fh.close();
  }
}

export function applyChangesRead(tracker: ChangesTracker, read: ChangesRead, feedNow: FeedPoint | null): { readonly lines: number; readonly unreadable: number; readonly ignored: number } {
  let lines = 0, unreadable = 0, ignored = 0;
  for (const it of read.items) {
    if (it.kind === "line") {
      tracker.observe(it.line, feedNow);
      lines++;
    } else if (it.kind === "unreadable") {
      tracker.observeUnreadable();
      unreadable++;
    } else {
      ignored++;
    }
  }
  return { lines, unreadable, ignored };
}
