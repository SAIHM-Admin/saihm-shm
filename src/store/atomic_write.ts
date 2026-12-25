import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { chmod, lstat, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

const OWNER_ONLY = 0o600;

export interface AtomicWriteOptions {
  readonly tmpSuffix?: string;
  readonly mode?: number;
  readonly beforeRename?: () => void | Promise<void>;
}

const TMP_RANDOM_BYTES = 6;

export function tempNameFor(path: string, pid: number, suffix: string): string {
  return `${path}.tmp.${pid}.${suffix}`;
}

export const TEMP_NAME_OVERHEAD_MAX = tempNameFor("", 4_294_967_295, "0".repeat(TMP_RANDOM_BYTES * 2)).length;

const DEFAULT_TEMP_NAME = new RegExp(`^(.+)\\.tmp\\.([1-9][0-9]*)\\.([0-9a-f]{${TMP_RANDOM_BYTES * 2}})$`, "s");

function parseTempName(name: string): { readonly target: string; readonly pid: number } | undefined {
  const m = DEFAULT_TEMP_NAME.exec(name);
  if (m === null) return undefined;
  const pid = Number(m[2]);
  return tempNameFor(m[1]!, pid, m[3]!) === name ? { target: m[1]!, pid } : undefined;
}

function pidIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

export const STALE_TEMP_MIN_AGE_MS = 60 * 60_000;

export const OWN_PID_START_SLACK_MS = 5_000;

const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | undefined)?.code;

const startEstimateNow = (): number => Date.now() - process.uptime() * 1000;

const START_ESTIMATE_AT_LOAD_MS = startEstimateNow();

async function removeIfStale(at: string, pid: number, minAgeMs: number): Promise<"removed" | "kept" | { readonly error: unknown }> {
  const own = pid === process.pid;
  if (!own && !pidIsGone(pid)) return "kept";
  try {
    const st = await lstat(at);
    if (!st.isFile()) return "kept";
    if (own && !(st.mtimeMs < Math.min(START_ESTIMATE_AT_LOAD_MS, startEstimateNow()) - OWN_PID_START_SLACK_MS)) return "kept";
    if (minAgeMs > 0 && !(Date.now() - st.mtimeMs >= minAgeMs)) return "kept";
    await unlink(at);
    return "removed";
  } catch (e) {
    return codeOf(e) === "ENOENT" ? "kept" : { error: e };
  }
}

export async function removeDeadWriterTemps(path: string): Promise<number> {
  const r = await removeDeadWriterTempsAll([path]);
  const [error] = r.failed.values();
  if (r.failed.size > 0) throw error;
  return r.removed;
}

export interface DeadWriterSweep {
  readonly removed: number;
  readonly failed: ReadonlyMap<string, unknown>;
}

export async function removeDeadWriterTempsAll(paths: Iterable<string>): Promise<DeadWriterSweep> {
  const folders = new Map<string, Map<string, string>>();
  for (const path of paths) {
    const dir = dirname(path);
    let targets = folders.get(dir);
    if (targets === undefined) folders.set(dir, (targets = new Map()));
    targets.set(basename(path), path);
  }
  let removed = 0;
  const failed = new Map<string, unknown>();
  for (const [dir, targets] of folders) {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (e) {
      const code = codeOf(e);
      if (code !== "ENOENT" && code !== "ENOTDIR") for (const path of targets.values()) failed.set(path, e);
      continue;
    }
    for (const name of names) {
      const t = parseTempName(name);
      if (t === undefined) continue;
      const path = targets.get(t.target);
      if (path === undefined) continue;
      const r = await removeIfStale(join(dir, name), t.pid, 0);
      if (r === "removed") removed++;
      else if (r !== "kept" && !failed.has(path)) failed.set(path, r.error);
    }
  }
  return { removed, failed };
}

export async function removeStaleTempsIn(dir: string, names: readonly string[], isTarget: (targetName: string) => boolean): Promise<{ readonly removed: number; readonly failed: number }> {
  let removed = 0;
  let failed = 0;
  for (const name of names) {
    const t = parseTempName(name);
    if (t === undefined || !isTarget(t.target)) continue;
    const r = await removeIfStale(join(dir, name), t.pid, STALE_TEMP_MIN_AGE_MS);
    if (r === "removed") removed++;
    else if (r !== "kept") failed++;
  }
  return { removed, failed };
}

export const SWEEP_INDEX_MAX = { folders: 256, names: 1_024 } as const;

export interface GeneralSweepCounts {
  readonly removed: number;
  readonly failures: number;
}

const generalSweep = { removed: 0, failures: 0 };

export function generalSweepCounts(): GeneralSweepCounts {
  return { removed: generalSweep.removed, failures: generalSweep.failures };
}

const listedFolders = new Map<string, Promise<Map<string, string[]> | undefined>>();
const indexes = new Set<Map<string, string[]>>();

function namesHeld(): number {
  let n = 0;
  for (const byTarget of indexes) for (const names of byTarget.values()) n += names.length;
  return n;
}

async function indexFolder(dir: string): Promise<Map<string, string[]> | undefined> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (e) {
    const code = codeOf(e);
    if (code !== "ENOENT" && code !== "ENOTDIR") generalSweep.failures++;
    return undefined;
  }
  const byTarget = new Map<string, string[]>();
  let room = SWEEP_INDEX_MAX.names - namesHeld();
  for (const name of names) {
    const t = parseTempName(name);
    if (t === undefined) continue;
    if (room <= 0) break;
    const list = byTarget.get(t.target);
    if (list === undefined) byTarget.set(t.target, [name]);
    else list.push(name);
    room--;
  }
  indexes.add(byTarget);
  return byTarget;
}

async function sweepAtFirstWrite(path: string): Promise<void> {
  const full = resolve(path);
  const dir = dirname(full);
  let pending = listedFolders.get(dir);
  if (pending === undefined) {
    if (listedFolders.size >= SWEEP_INDEX_MAX.folders) {
      listedFolders.clear();
      indexes.clear();
    }
    pending = indexFolder(dir);
    listedFolders.set(dir, pending);
  }
  const byTarget = await pending;
  if (byTarget === undefined) {
    if (listedFolders.get(dir) === pending) listedFolders.delete(dir);
    return;
  }
  const target = basename(full);
  const names = byTarget.get(target);
  if (names === undefined) return;
  byTarget.delete(target);
  for (const name of names) {
    const t = parseTempName(name);
    if (t === undefined) continue;
    const r = await removeIfStale(join(dir, name), t.pid, STALE_TEMP_MIN_AGE_MS);
    if (r === "removed") generalSweep.removed++;
    else if (r !== "kept") generalSweep.failures++;
  }
}

export async function writeFileAtomic(path: string, data: string | Uint8Array, opts: AtomicWriteOptions = {}): Promise<void> {
  await sweepAtFirstWrite(path).catch(() => {
    generalSweep.failures++;
  });
  const tmp = tempNameFor(path, process.pid, opts.tmpSuffix ?? randomBytes(TMP_RANDOM_BYTES).toString("hex"));
  let created = false;
  try {
    await writeFile(tmp, data, { mode: opts.mode ?? OWNER_ONLY, flag: "wx" });
    created = true;
    if (opts.mode !== undefined) await chmod(tmp, opts.mode);
    await opts.beforeRename?.();
    await rename(tmp, path);
  } catch (e) {
    if (created || (e as NodeJS.ErrnoException).code !== "EEXIST") await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

export function writeFileAtomicSync(path: string, data: string): void {
  const tmp = tempNameFor(path, process.pid, randomBytes(TMP_RANDOM_BYTES).toString("hex"));
  const fd = openSync(tmp, "wx", OWNER_ONLY);
  try {
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  try {
    const folder = openSync(dirname(path), "r");
    try {
      fsyncSync(folder);
    } finally {
      closeSync(folder);
    }
  } catch {
  }
}
