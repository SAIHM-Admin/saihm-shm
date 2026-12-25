import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, open, readdir, readFile, rename, unlink, type FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { tempNameFor, writeFileAtomic } from "../store/atomic_write.js";
import type { HostOwedCipher } from "../store/encrypted_store.js";
import { ensureStateDir, inspectStateDir } from "../store/state_dir.js";

export const MAX_OWED_ID_LENGTH = 1024;

export function isOwedCellId(x: unknown): x is string {
  return typeof x === "string" && x.length > 0 && x.length <= MAX_OWED_ID_LENGTH;
}

export const OWED_FORMAT_VERSION = 1;

export interface HostOwedCounts {
  readonly setAside: number;
  readonly unreadable: number;
  readonly newer: number;
  readonly writeFailures: number;
}

export interface OwedLoad {
  readonly ids: readonly string[];
  readonly adopted: number;
  readonly setAside: number;
  readonly unreadable: number;
  readonly newer: number;
  readonly problems: readonly string[];
}

export interface HostOwedLogOptions {
  readonly beforeRename?: (tmp: string) => void | Promise<void>;
  readonly afterList?: () => void | Promise<void>;
}

const OWNER_ONLY = 0o600;
const ID_BYTES = 16;
const decoder = new TextDecoder("utf-8", { fatal: true });

const newId = (): string => randomBytes(ID_BYTES).toString("hex");
const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? (e as Error).message;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class HostOwedLog {
  readonly file: string;
  private readonly set = new Set<string>();
  private readonly adoptedNames: string[] = [];
  private chain: Promise<void> = Promise.resolve();
  private readonly shape: RegExp;
  private readonly tally = { setAside: 0, unreadable: 0, newer: 0, writeFailures: 0 };

  constructor(
    private readonly base: string,
    private readonly cipher: HostOwedCipher,
    private readonly opts: HostOwedLogOptions = {},
  ) {
    const stem = basename(base);
    if (stem === "" || base.endsWith("/") || base.endsWith("\\")) throw new Error(`host owed log: ${base} names a folder, not a file's base`);
    this.shape = new RegExp(`^${escapeRe(stem)}\\.[0-9a-f]{${ID_BYTES * 2}}$`);
    this.file = `${base}.${newId()}`;
  }

  ids(): readonly string[] {
    return [...this.set];
  }
  has(id: string): boolean {
    return this.set.has(id);
  }
  get size(): number {
    return this.set.size;
  }
  get counts(): HostOwedCounts {
    return { ...this.tally };
  }

  async add(ids: Iterable<string>): Promise<void> {
    const list = [...ids];
    for (const id of list as unknown[]) {
      if (!isOwedCellId(id)) throw new TypeError(`host owed log: not a cell id (${typeof id}, length ${typeof id === "string" ? id.length : "-"})`);
    }
    for (const id of list) this.set.add(id);
    await this.write();
  }

  async remove(ids: Iterable<string>): Promise<void> {
    for (const id of ids) this.set.delete(id);
    await this.write();
  }

  async load(): Promise<OwedLoad> {
    const problems: string[] = [];
    const n = { adopted: 0, setAside: 0, unreadable: 0, newer: 0 };
    try {
      await this.adopt(n, problems);
    } catch (e) {
      n.unreadable++;
      problems.push(`${this.base}: load stopped (${codeOf(e)})`);
    }
    this.tally.setAside += n.setAside;
    this.tally.unreadable += n.unreadable;
    this.tally.newer += n.newer;
    return { ids: this.ids(), ...n, problems };
  }

  private async adopt(n: { adopted: number; setAside: number; unreadable: number; newer: number }, problems: string[]): Promise<void> {
    const dir = dirname(this.base);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (e) {
      if (codeOf(e) === "ENOENT") return;
      n.unreadable++;
      problems.push(`${dir}: not listed (${codeOf(e)})`);
      return;
    }
    const own = basename(this.file);
    const others = names.filter((name) => name !== own && this.shape.test(name));
    if (inspectStateDir(dir)?.othersWritable === true) {
      n.unreadable += others.length;
      if (others.length > 0) problems.push(`${dir}: writable by every account, ${others.length} file(s) left unread`);
      return;
    }
    await this.opts.afterList?.();
    let merged = false;
    for (const name of others) {
      const from = join(dir, name);
      if (await isNewer(from, this.cipher)) {
        n.newer++;
        problems.push(`${from}: a newer format, left as it is`);
        continue;
      }
      const mine = `${this.base}.${newId()}`;
      try {
        await rename(from, mine);
      } catch (e) {
        if (codeOf(e) !== "ENOENT") {
          n.unreadable++;
          problems.push(`${from}: not adopted (${codeOf(e)})`);
        }
        continue;
      }
      let parsed: Parsed;
      try {
        if (!(await lstat(mine)).isFile()) {
          n.unreadable++;
          problems.push(`${mine}: not a plain file, left as it is`);
          continue;
        }
        parsed = await readOwed(await readFile(mine), this.cipher);
      } catch (e) {
        if (codeOf(e) === "ENOENT") continue;
        n.unreadable++;
        problems.push(`${mine}: not read (${codeOf(e)}), left as it is`);
        continue;
      }
      if (parsed === undefined) {
        try {
          const aside = await setAside(mine);
          n.setAside++;
          problems.push(`${from}: damaged, set aside as ${aside}`);
        } catch (e) {
          n.unreadable++;
          problems.push(`${mine}: damaged, not set aside (${codeOf(e)}), left as it is`);
        }
        continue;
      }
      if ("newer" in parsed) {
        n.newer++;
        problems.push(`${mine}: a newer format, left as it is`);
        continue;
      }
      n.adopted++;
      for (const id of parsed.ids) this.set.add(id);
      this.adoptedNames.push(mine);
      merged = true;
    }
    if (!merged) return;
    try {
      await this.write();
    } catch (e) {
      problems.push(`${this.file}: not written (${codeOf(e)}); the adopted files stay until a write succeeds`);
    }
  }

  private write(): Promise<void> {
    if (this.next !== undefined) return this.next;
    const run = this.chain.then(() => {
      this.next = undefined;
      return this.writeNow();
    });
    this.next = run;
    this.chain = run.catch(() => {
      this.tally.writeFailures++;
    });
    return run;
  }
  private next: Promise<void> | undefined;

  private async writeNow(): Promise<void> {
    const dir = dirname(this.file);
    await ensureStateDir("HostOwedLog", dir);
    if (this.set.size === 0) {
      await unlinkIfThere(this.file);
    } else {
      const suffix = randomBytes(6).toString("hex");
      const tmp = tempNameFor(this.file, process.pid, suffix);
      const sealed = await this.cipher.seal(Buffer.from(JSON.stringify({ v: OWED_FORMAT_VERSION, ids: [...this.set] }), "utf8"));
      await writeFileAtomic(this.file, sealed, {
        mode: OWNER_ONLY,
        tmpSuffix: suffix,
        beforeRename: async () => {
          await syncFile(tmp);
          await this.opts.beforeRename?.(tmp);
        },
      });
    }
    await syncDir(dir);
    if (this.adoptedNames.length === 0) return;
    const left: string[] = [];
    for (const name of this.adoptedNames.splice(0)) {
      try {
        await unlinkIfThere(name);
      } catch {
        this.tally.writeFailures++;
        left.push(name);
      }
    }
    this.adoptedNames.push(...left);
    await syncDir(dir);
  }
}

type Parsed = { readonly ids: string[] } | { readonly newer: number } | undefined;

async function readOwed(file: Uint8Array, cipher: HostOwedCipher): Promise<Parsed> {
  const o = await cipher.open(file);
  if (o.state === "newer") return { newer: o.formatVersion };
  return o.state === "opened" ? parseOwed(o.payload) : undefined;
}

function parseOwed(bytes: Uint8Array): Parsed {
  let o: unknown;
  try {
    o = JSON.parse(decoder.decode(bytes));
  } catch {
    return undefined;
  }
  if (typeof o !== "object" || o === null || Array.isArray(o)) return undefined;
  const { v, ids } = o as { v?: unknown; ids?: unknown };
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1) return undefined;
  if (v > OWED_FORMAT_VERSION) return { newer: v };
  return Object.keys(o).length === 2 && Array.isArray(ids) && ids.every(isOwedCellId) ? { ids } : undefined;
}

async function isNewer(path: string, cipher: HostOwedCipher): Promise<boolean> {
  try {
    if (!(await lstat(path)).isFile()) return false;
    return ((await readOwed(await readFile(path), cipher)) as { newer?: number } | undefined)?.newer !== undefined;
  } catch {
    return false;
  }
}

async function setAside(file: string): Promise<string> {
  const at = Date.now();
  let aside = `${file}.damaged-${at}`;
  for (let k = 1; existsSync(aside); k++) aside = `${file}.damaged-${at}-${k}`;
  await rename(file, aside);
  return aside;
}

async function unlinkIfThere(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (e) {
    if (codeOf(e) !== "ENOENT") throw e;
  }
}

async function syncFile(path: string): Promise<void> {
  const fh = await open(path, "r+");
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}

const DIR_SYNC_REFUSED = new Set(["EINVAL", "ENOTSUP", "EISDIR", "EPERM", "EBADF", "EACCES"]);

async function syncDir(dir: string): Promise<void> {
  if (process.platform === "win32") return;
  let fh: FileHandle | undefined;
  try {
    fh = await open(dir, "r");
    await fh.sync();
  } catch (e) {
    if (!DIR_SYNC_REFUSED.has(codeOf(e))) throw e;
  } finally {
    await fh?.close();
  }
}
