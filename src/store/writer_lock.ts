import { open, readFile, realpath, stat, unlink } from "node:fs/promises";
import { writeFileAtomic } from "./atomic_write.js";
import { ensureStateDir } from "./state_dir.js";
import { readFileSync, readlinkSync, unlinkSync } from "node:fs";
import { hostname, uptime } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";

export const WRITER_LOCK_FILENAME = ".shm-writer.lock";

export interface WriterLockHolder {
  readonly pid: number;
  readonly host: string;
  readonly startedAt: string;
  readonly nonce: string;
  readonly owner?: string;
  readonly boot?: string;
}

export type WriterLockRefusal = "held" | "held-in-process" | "foreign-host" | "unreadable" | "lost-race";

export class StoreLockedError extends Error {
  constructor(
    readonly path: string,
    readonly why: WriterLockRefusal,
    readonly holder: WriterLockHolder | undefined,
    detail: string,
  ) {
    super(`store is locked (${why}): ${path} — ${detail}`);
    this.name = "StoreLockedError";
  }
}

export interface WriterLock {
  readonly path: string;
  readonly dir: string;
  readonly holder: WriterLockHolder;
  readonly sharedInProcess: number;
  readonly newestInProcess: boolean;
  release(): Promise<void>;
}

export interface WriterLockOptions {
  readonly host?: string;
  readonly pid?: number;
  readonly isAlive?: (pid: number) => boolean;
  readonly now?: () => Date;
  readonly owner?: string;
  readonly boot?: string;
}

interface Registry {
  readonly holder: WriterLockHolder;
  count: number;
  readonly live: Set<number>;
  nextGeneration: number;
}

const registry = new Map<string, Registry>();
let exitHookArmed = false;

function armExitHook(): void {
  if (exitHookArmed) return;
  exitHookArmed = true;
  process.once("exit", () => {
    for (const [path, r] of registry) {
      try {
        const on = parseHolder(readFileSync(path, "utf8"));
        if (on !== undefined && on.nonce === r.holder.nonce) unlinkSync(path);
      } catch {
      }
    }
  });
}

export function pidIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export function livenessDomain(): string | undefined {
  if (process.platform === "linux") {
    try {
      const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      const ns = readlinkSync("/proc/self/ns/pid");
      return /^[0-9a-f-]{36}$/.test(boot) && /^pid:\[\d+\]$/.test(ns) ? `linux:${boot}:${ns}` : undefined;
    } catch {
      return undefined;
    }
  }
  for (let i = 0; i < 3; i++) {
    const before = Math.floor(Date.now() / 1000);
    const up = uptime();
    if (Math.floor(Date.now() / 1000) === before && Number.isFinite(up) && up > 0) return `boot:${before - Math.floor(up)}`;
  }
  return undefined;
}

export function sameLivenessDomain(a: string, b: string): boolean {
  if (a === b) return true;
  const x = /^boot:(\d{1,15})$/.exec(a);
  const y = /^boot:(\d{1,15})$/.exec(b);
  return x !== null && y !== null && Math.abs(Number(x[1]) - Number(y[1])) <= 1;
}

function parseHolder(text: string): WriterLockHolder | undefined {
  try {
    const o = JSON.parse(text) as Partial<WriterLockHolder>;
    if (
      Number.isInteger(o.pid) && (o.pid as number) > 0 &&
      typeof o.host === "string" && o.host.length > 0 &&
      typeof o.startedAt === "string" && o.startedAt.length > 0 &&
      typeof o.nonce === "string" && o.nonce.length > 0 &&
      (o.owner === undefined || (typeof o.owner === "string" && o.owner.length > 0))
    ) {
      const boot = typeof o.boot === "string" && o.boot.length > 0 ? o.boot : undefined;
      return { pid: o.pid as number, host: o.host, startedAt: o.startedAt, nonce: o.nonce, ...(o.owner !== undefined ? { owner: o.owner } : {}), ...(boot !== undefined ? { boot } : {}) };
    }
  } catch {
  }
  return undefined;
}

export async function canonicalLockDir(dir: string): Promise<string> {
  await ensureStateDir("writer lock", dir);
  return realpath(dir);
}

const describe = (h: WriterLockHolder, canonicalDir: string): string =>
  h.owner !== undefined && h.owner !== canonicalDir ? `one writer per state directory (it belongs to the index directory ${h.owner})` : "one session per index directory";

const AGAIN_MS = 50;
export async function acquireWriterLockWithin(dir: string, waitMs: number, opts: WriterLockOptions = {}): Promise<WriterLock> {
  for (const until = performance.now() + waitMs; ; ) {
    try {
      return await acquireWriterLock(dir, opts);
    } catch (e) {
      if (!(e instanceof StoreLockedError) || (e.why !== "held" && e.why !== "lost-race") || performance.now() >= until) throw e;
      await new Promise((go) => setTimeout(go, AGAIN_MS));
    }
  }
}

export async function acquireWriterLock(dir: string, opts: WriterLockOptions = {}): Promise<WriterLock> {
  const path = resolve(join(dir, WRITER_LOCK_FILENAME));
  const host = opts.host ?? hostname();
  const pid = opts.pid ?? process.pid;
  const isAlive = opts.isAlive ?? pidIsAlive;
  const real = await canonicalLockDir(dir);
  const key = join(real, WRITER_LOCK_FILENAME);

  const shared = registry.get(key);
  if (shared !== undefined) {
    const theirs = shared.holder.owner;
    if (opts.owner !== undefined && theirs !== undefined && opts.owner !== theirs) {
      throw new StoreLockedError(path, "held-in-process", shared.holder, `held by another session in this process (pid ${shared.holder.pid}) for the index directory ${theirs}; ${describe(shared.holder, real)}`);
    }
    shared.count++;
    return handle(key, path, real, shared);
  }

  const boot = opts.boot ?? livenessDomain();
  const holder: WriterLockHolder = { pid, host, startedAt: (opts.now?.() ?? new Date()).toISOString(), nonce: randomBytes(8).toString("hex"), ...(opts.owner !== undefined ? { owner: opts.owner } : {}), ...(boot !== undefined ? { boot } : {}) };
  const body = JSON.stringify(holder);

  const won = async (): Promise<WriterLock> => {
    const after = parseHolder(await readFile(key, "utf8").catch(() => ""));
    if (after === undefined || after.nonce !== holder.nonce) {
      throw new StoreLockedError(path, "lost-race", after, `a stale lock was replaced by another process at the same moment${after !== undefined ? ` (pid ${after.pid} on ${after.host})` : ""}`);
    }
    const r: Registry = { holder, count: 1, live: new Set(), nextGeneration: 0 };
    registry.set(key, r);
    armExitHook();
    return handle(key, path, real, r);
  };
  const look = (path: string) => stat(path).then((s) => ({ path, id: `${s.ino}-${s.mtimeMs}`, age: Math.abs(Date.now() - s.mtimeMs) }), () => undefined);
  const old = async (): Promise<boolean> => ((await look(key))?.age ?? 0) >= CUT_LOCK_MS;
  const replace = async (left: string): Promise<WriterLock> => {
    const first = `${key}.turn`;
    const taken = (): StoreLockedError => new StoreLockedError(path, "lost-race", undefined, `another session is taking over the lock a stopped one left; try again in ${CUT_LOCK_MS / 1000} seconds`);
    const take = async (turn: string): Promise<boolean> => {
      try {
        await (await open(turn, "wx", 0o600)).close();
        return true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        return false;
      }
    };
    const dead: Array<{ path: string; id: string }> = [];
    let turn = first;
    while (!(await take(turn))) {
      const old = await look(turn);
      if (old === undefined || old.age < CUT_LOCK_MS) throw taken();
      dead.push(old);
      turn = `${first}.${old.id}`;
    }
    let ours = false;
    try {
      for (const l of dead) if ((await look(l.path))?.id !== l.id) throw taken();
      ours = true;
      await writeFileAtomic(key, body, {
        beforeRename: async () => {
          if ((await readFile(key, "utf8").catch(() => undefined)) !== left || (cutOff(left) && !(await old()))) throw new StoreLockedError(path, "lost-race", undefined, "another session took over the lock a stopped one left");
        },
      });
      return await won();
    } finally {
      for (const path of ours ? [...dead.map((l) => l.path), turn] : [turn]) await unlink(path).catch(() => undefined);
    }
  };
  let fh: Awaited<ReturnType<typeof open>> | undefined;
  try {
    fh = await open(key, "wx", 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    let text: string;
    try {
      text = await readFile(key, "utf8");
    } catch (re) {
      throw new StoreLockedError(path, "unreadable", undefined, `the lock file exists but cannot be read (${re instanceof Error ? re.message : String(re)}); if no session runs on this directory, remove it by hand`);
    }
    const other = parseHolder(text);
    if (other === undefined) {
      if (!cutOff(text)) throw new StoreLockedError(path, "unreadable", undefined, "the lock file exists but is not a lock this build wrote; if no session runs on this directory, remove it by hand");
      if (!(await old())) throw new StoreLockedError(path, "unreadable", undefined, `the lock file exists but is empty or cut off: another session is starting, or its start was cut off; try again in ${CUT_LOCK_MS / 1000} seconds`);
      return replace(text);
    }
    const renamed = other.host !== host && other.boot !== undefined && boot !== undefined && sameLivenessDomain(other.boot, boot);
    if (other.host !== host && !renamed) throw new StoreLockedError(path, "foreign-host", other, `held by pid ${other.pid} on host ${other.host} since ${other.startedAt}; liveness cannot be checked from ${host} — if that process is gone, remove the file by hand`);
    if (isAlive(other.pid)) {
      const self = other.pid === pid ? ` — this process's own pid, but not a lock this process holds: a previous run that reused the pid, or another pid namespace sharing this host name; if no session runs on this directory, remove the file by hand` : "";
      throw new StoreLockedError(path, "held", other, `held by pid ${other.pid} on this host${renamed ? ` (then named ${other.host})` : ""} since ${other.startedAt}${other.owner !== undefined ? ` for ${other.owner}` : ""}; ${describe(other, real)}${self}`);
    }
    return replace(text);
  }
  try {
    await fh.writeFile(body);
    await fh.close();
  } catch (e) {
    await fh.close().catch(() => undefined);
    if (cutOff(await readFile(key, "utf8").catch(() => body))) await unlink(key).catch(() => undefined);
    throw e;
  }
  return won();
}

const CUT_LOCK_MS = 60_000;

function cutOff(text: string): boolean {
  if (/^[\0\s]*$/.test(text)) return true;
  if (!text.startsWith('{"pid":')) return false;
  try {
    JSON.parse(text);
    return false;
  } catch {
    return true;
  }
}

function handle(key: string, path: string, dir: string, r: Registry): WriterLock {
  let released = false;
  const generation = r.nextGeneration++;
  r.live.add(generation);
  return {
    path,
    dir,
    holder: r.holder,
    get sharedInProcess() {
      return r.count;
    },
    get newestInProcess() {
      if (released) return false;
      let newest = -1;
      for (const g of r.live) if (g > newest) newest = g;
      return generation === newest;
    },
    async release() {
      if (released) return;
      released = true;
      r.live.delete(generation);
      r.count--;
      if (r.count > 0) return;
      registry.delete(key);
      try {
        const on = parseHolder(await readFile(key, "utf8"));
        if (on !== undefined && on.nonce === r.holder.nonce) await unlink(key);
      } catch {
      }
    },
  };
}
