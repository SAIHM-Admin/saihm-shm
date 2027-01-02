import { closeSync, fstatSync, openSync, readSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import { HEX64, parseFeedLine, resolveFeedPath, splitCompleteLines, type ResolveFeedPathInput } from "./feed_watcher.js";

const LOOK_EVERY_MS = 20;
const HEAD_BYTES = 256;

export class ErasedHere {
  private readonly ids = new Set<string>();
  private lookedAt = -Infinity;
  private seen: { readonly ino: number; readonly upTo: number; readonly head: string } | undefined;
  failed: string | undefined;

  constructor(
    private readonly path: string,
    private readonly identity: string,
    private readonly now: () => number = () => performance.now(),
  ) {}

  holds(cellId: string): boolean {
    this.look();
    return this.ids.has(cellId);
  }

  get count(): number {
    this.look();
    return this.ids.size;
  }

  private look(): void {
    const at = this.now();
    if (at - this.lookedAt < LOOK_EVERY_MS) return;
    this.lookedAt = at;
    try {
      const fd = openSync(this.path, "r");
      try {
        const st = fstatSync(fd), its = this.seen;
        if (its !== undefined && its.ino === st.ino && its.upTo === st.size) return void (this.failed = undefined);
        const head = readAt(fd, 0, Math.min(HEAD_BYTES, st.size)).toString("latin1");
        const from = its !== undefined && its.ino === st.ino && st.size >= its.upTo && head.startsWith(its.head) ? its.upTo : 0;
        const { lines, consumedBytes } = splitCompleteLines(readAt(fd, from, st.size - from));
        for (const raw of lines) {
          const l = parseFeedLine(raw, this.identity);
          if (l.ok) this.ids.add(l.line.cellId);
        }
        const upTo = from + consumedBytes;
        this.seen = { ino: st.ino, upTo, head: head.slice(0, Math.min(head.length, upTo)) };
      } finally {
        closeSync(fd);
      }
      this.failed = undefined;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "error";
      this.failed = code === "ENOENT" ? undefined : code;
    }
  }
}

export class ErasedByAnyone {
  private readonly records = new Map<string, ErasedHere>();
  private lookedAt = -Infinity;
  private unread: string | undefined;

  constructor(
    private readonly place: Omit<ResolveFeedPathInput, "identity">,
    private readonly now: () => number = () => performance.now(),
  ) {}

  private look(): Iterable<ErasedHere> {
    const at = this.now();
    if (at - this.lookedAt >= LOOK_EVERY_MS) {
      this.lookedAt = at;
      try {
        const path = (identity: string): string => resolveFeedPath({ ...this.place, identity });
        for (const name of readdirSync(dirname(dirname(path("0".repeat(64)))))) if (HEX64.test(name) && !this.records.has(name)) this.records.set(name, new ErasedHere(path(name), name, this.now));
        this.unread = undefined;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? "error";
        this.unread = code === "ENOENT" ? undefined : code;
      }
    }
    return this.records.values();
  }

  holds(cellId: string): boolean {
    for (const record of this.look()) if (record.holds(cellId)) return true;
    return false;
  }

  get count(): number {
    let n = 0;
    for (const record of this.look()) n += record.count;
    return n;
  }

  get failed(): string | undefined {
    for (const record of this.look()) if ((record.holds(""), record.failed !== undefined)) return record.failed;
    return this.unread;
  }
}

function readAt(fd: number, from: number, bytes: number): Buffer {
  const chunk = Buffer.alloc(Math.max(0, bytes));
  let got = 0;
  for (let n = 1; n > 0 && got < chunk.length; got += n) n = readSync(fd, chunk, got, chunk.length - got, from + got);
  return chunk.subarray(0, got);
}
