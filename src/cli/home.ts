import { createHash } from "node:crypto";
import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readlinkSync, readSync, realpathSync, statSync } from "node:fs";
import { cpus } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { UNSAFE_TEXT_RANGES } from "../saihm_client/stdio_connection.js";

export const NODE_FLOOR = "24.13.1";
export const FREE_PLAN_LINE =
  "free plan: nothing that SHM's service asks of SAIHM draws on the free plan's allowance: its status, and the free list of your memories where SHM searches them or a note names one as its source; neither do its sign-ins; a SAIHM client older than 0.16.0 on the same key re-fetches all its memories after each SHM start, from the free plan's allowance (see the README's free-plan section)";
export const STORE_KEY_BYTES = 32;
export const KEY_FILE = "store.key";
export const CONFIG_FILE = "config.json";
export const SOCKET_FILE = "service.sock";
export const MAX_TEXT_BYTES = 4 * 1024 * 1024;

export interface HomeEnv {
  readonly homeDir: string;
  readonly xdgDataHome?: string | undefined;
}

export function shmHome(env: HomeEnv): string {
  const x = env.xdgDataHome;
  if (xdgDataHomeInEffect(x)) return join(x, "shm");
  return join(env.homeDir, ".local", "share", "shm");
}

export function stableNodePath(execPath: string, pathEnv: string | undefined): string {
  let real: string;
  try {
    real = realpathSync.native(execPath);
  } catch {
    return execPath;
  }
  for (const dir of (pathEnv ?? "").split(delimiter)) {
    if (dir === "" || !isAbsolute(dir)) continue;
    const candidate = join(dir, "node");
    let found: string;
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      found = realpathSync.native(candidate);
    } catch {
      continue;
    }
    return found === real ? candidate : execPath;
  }
  return execPath;
}

export function xdgDataHomeInEffect(x: string | undefined): x is string {
  return typeof x === "string" && x !== "" && isAbsolute(x);
}

export interface HomePaths {
  readonly home: string;
  readonly key: string;
  readonly config: string;
  readonly socket: string;
}

export function homePaths(home: string): HomePaths {
  return { home, key: join(home, KEY_FILE), config: join(home, CONFIG_FILE), socket: join(home, SOCKET_FILE) };
}

export function nodeVersionProblem(version: string, floor: string = NODE_FLOOR): string | undefined {
  const parse = (v: string): { readonly n: readonly [number, number, number]; readonly pre: boolean } | undefined => {
    const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
    if (m === null) return undefined;
    return { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] !== undefined };
  };
  const f = parse(floor);
  if (f === undefined) throw new RangeError(`nodeVersionProblem: the floor ${JSON.stringify(floor)} is not a version`);
  const want = `SHM needs Node ${floor} or newer`;
  const v = parse(version);
  if (v === undefined) return `${want}; the running version could not be read`;
  for (let i = 0; i < 3; i++) {
    if (v.n[i]! > f.n[i]!) return undefined;
    if (v.n[i]! < f.n[i]!) return `${want}; this is Node ${v.n.join(".")}`;
  }
  return v.pre && !f.pre ? `${want}; this is a pre-release of Node ${v.n.join(".")}` : undefined;
}

export function translatedNode(platform: string = process.platform, arch: string = process.arch, processor: string = cpus()[0]?.model ?? ""): string | undefined {
  return platform === "darwin" && arch === "x64" && /apple/i.test(processor) ? "an Intel build on a Mac with Apple silicon: everything works, but much more slowly. To mend that, install a Node.js for Apple silicon and run SHM's setup with it" : undefined;
}

export type PathFact =
  | { readonly kind: "absent" }
  | {
      readonly kind: "file";
      readonly mode: number;
      readonly uid: number;
      readonly size: number;
      readonly text?: string;
      readonly tooLarge?: true;
      readonly notUtf8?: true;
    }
  | { readonly kind: "dir"; readonly mode: number; readonly uid: number; readonly real?: string }
  | { readonly kind: "symlink" }
  | { readonly kind: "other" }
  | {
      readonly kind: "unreadable";
      readonly code: string;
      readonly found?: { readonly mode: number; readonly uid: number };
      readonly blockedBy?: SearchBlocker;
    };

export interface SearchBlocker {
  readonly path: string;
  readonly mode: number;
  readonly uid: number;
}

export interface PathFactOptions {
  readonly withText?: boolean;
  readonly real?: boolean;
  readonly follow?: boolean;
}

const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? "UNKNOWN";

const MAX_LINKS = 40;

export function searchBlocker(path: string): SearchBlocker | undefined {
  if (!isAbsolute(path)) return undefined;
  const blocker = (d: string): SearchBlocker | false | undefined => {
    try {
      accessSync(d, constants.X_OK);
      return false;
    } catch (e) {
      if (codeOf(e) !== "EACCES") return undefined;
      try {
        const st = statSync(d);
        return st.isDirectory() ? { path: d, mode: st.mode, uid: st.uid } : undefined;
      } catch {
        return undefined;
      }
    }
  };
  const root = blocker("/");
  if (root !== false) return root;
  const names = path.split("/").filter((n) => n !== "");
  names.pop();
  const todo = names.reverse();
  let at = "/";
  let links = 0;
  while (todo.length > 0) {
    const name = todo.pop()!;
    if (name === ".") continue;
    if (name === "..") {
      at = dirname(at);
      continue;
    }
    const d = join(at, name);
    let target: string | undefined;
    try {
      if (lstatSync(d).isSymbolicLink()) target = readlinkSync(d);
    } catch {
      target = undefined;
    }
    if (target !== undefined) {
      if (++links > MAX_LINKS) return undefined;
      if (isAbsolute(target)) at = "/";
      const parts = target.split("/").filter((n) => n !== "");
      for (let i = parts.length - 1; i >= 0; i--) todo.push(parts[i]!);
      continue;
    }
    const b = blocker(d);
    if (b !== false) return b;
    at = d;
  }
  return undefined;
}

function unreadableFact(path: string, code: string): PathFact {
  const blockedBy = code === "EACCES" ? searchBlocker(path) : undefined;
  return { kind: "unreadable", code, ...(blockedBy !== undefined ? { blockedBy } : {}) };
}

export function pathFact(path: string, opts: PathFactOptions = {}): PathFact {
  let st;
  try {
    st = opts.follow === true ? statSync(path) : lstatSync(path);
  } catch (e) {
    const code = codeOf(e);
    return code === "ENOENT" ? { kind: "absent" } : unreadableFact(path, code);
  }
  if (st.isSymbolicLink()) return { kind: "symlink" };
  if (st.isDirectory()) {
    if (opts.real !== true) return { kind: "dir", mode: st.mode, uid: st.uid };
    try {
      return { kind: "dir", mode: st.mode, uid: st.uid, real: realpathSync.native(path) };
    } catch (e) {
      return unreadableFact(path, codeOf(e));
    }
  }
  if (!st.isFile()) return { kind: "other" };
  const base = { kind: "file" as const, mode: st.mode, uid: st.uid, size: st.size };
  if (opts.withText !== true) return base;
  if (st.size > MAX_TEXT_BYTES) return { ...base, tooLarge: true };
  return readTextAt(path, opts.follow === true, { mode: st.mode, uid: st.uid });
}

function readTextAt(path: string, follow: boolean, found: { readonly mode: number; readonly uid: number }): PathFact {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (follow ? 0 : constants.O_NOFOLLOW));
  } catch (e) {
    const code = codeOf(e);
    if (code === "ENOENT") return { kind: "absent" };
    if (code === "ELOOP" && !follow) return { kind: "symlink" };
    return { kind: "unreadable", code, found };
  }
  try {
    const st = fstatSync(fd);
    if (st.isDirectory()) return { kind: "dir", mode: st.mode, uid: st.uid };
    if (!st.isFile()) return { kind: "other" };
    const base = { kind: "file" as const, mode: st.mode, uid: st.uid, size: st.size };
    if (st.size > MAX_TEXT_BYTES) return { ...base, tooLarge: true };
    let buf = Buffer.alloc(Math.min(st.size + 1, MAX_TEXT_BYTES + 1));
    let got = 0;
    for (;;) {
      if (got === buf.length) {
        if (buf.length > MAX_TEXT_BYTES) break;
        const bigger = Buffer.alloc(Math.min(buf.length * 2, MAX_TEXT_BYTES + 1));
        buf.copy(bigger, 0, 0, got);
        buf = bigger;
      }
      const n = readSync(fd, buf, got, buf.length - got, got);
      if (n === 0) break;
      got += n;
    }
    if (got > MAX_TEXT_BYTES) return { ...base, tooLarge: true };
    const bytes = buf.subarray(0, got);
    const text = bytes.toString("utf8");
    if (!Buffer.from(text, "utf8").equals(bytes)) return { ...base, notUtf8: true };
    return { ...base, size: got, text };
  } catch (e) {
    return { kind: "unreadable", code: codeOf(e), found };
  } finally {
    closeSync(fd);
  }
}

export function octal(mode: number): string {
  return `0${(mode & 0o777).toString(8).padStart(3, "0")}`;
}

function realOrSelf(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
}

export function searchRemedy(blocker: SearchBlocker, home: string | undefined, uid: number | undefined): string {
  const homes = home === undefined ? [] : [home, realOrSelf(home)];
  const under = (h: string): boolean => blocker.path === h || blocker.path.startsWith(h.endsWith(sep) ? h : `${h}${sep}`);
  const inHome = homes.some(under);
  const isHome = homes.includes(blocker.path);
  const what = isHome ? "SHM's home" : inHome ? "SHM's folder" : "the folder";
  const foreign = uid !== undefined && blocker.uid !== uid;
  const head = `${what} ${printable(blocker.path)} (mode ${octal(blocker.mode)}${foreign ? ", another account's" : ""}) cannot be searched by this account`;
  if (foreign) return `${head}; its owner must give this account search permission on it`;
  return inHome ? `${head}; SHM's folders must be 0700: chmod 700 ${printable(shellWord(blocker.path))}` : `${head}; give it back its owner's search permission: chmod u+x ${printable(shellWord(blocker.path))}`;
}

export function storeKeyProblem(fact: PathFact, uid: number | undefined): string | undefined {
  switch (fact.kind) {
    case "absent":
      return "the store key does not exist";
    case "symlink":
      return "the store key is a symbolic link; refusing to guess where it points";
    case "unreadable":
      return `the store key could not be examined (${fact.code})`;
    case "dir":
    case "other":
      return "the store key is not a regular file";
    case "file":
      if (uid !== undefined && fact.uid !== uid) return "the store key belongs to another account";
      if (fact.size !== STORE_KEY_BYTES) return `the store key is ${fact.size} bytes; it must be exactly ${STORE_KEY_BYTES}`;
      if ((fact.mode & 0o077) !== 0) return `the store key has mode ${octal(fact.mode)}; it must be closed to group and others (0600)`;
      if ((fact.mode & 0o400) === 0) return `the store key has mode ${octal(fact.mode)}; its owner cannot read it (0600)`;
      return undefined;
  }
}

export function packageRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

export function packageVersion(root: string): string {
  try {
    const v: unknown = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<string, unknown>)["version"];
    return typeof v === "string" && v !== "" ? v : "unknown";
  } catch {
    return "unknown";
  }
}

export const START_FREE = "New to SAIHM? Start free: https://github.com/SAIHM-Admin/saihm-mcp-server-pro#start-free--one-command";

export const PRINTABLE_MAX_CHARS = 1000;

function unsafeCodePoint(c: number): boolean {
  for (const [a, b] of UNSAFE_TEXT_RANGES) {
    if (c < a) return false;
    if (c <= b) return true;
  }
  return false;
}

const escapeOf = (c: number): string => (c < 0x100 ? `\\x${c.toString(16).padStart(2, "0")}` : `\\u{${c.toString(16)}}`);

export function printable(s: string, max: number = PRINTABLE_MAX_CHARS): string {
  let out = "";
  let shownChars = 0;
  let at = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    const piece = c === 0x5c ? "\\\\" : unsafeCodePoint(c) ? escapeOf(c) : ch;
    const width = piece === ch ? 1 : piece.length;
    if (shownChars + width > max) return `${out}\u{2026}[${[...s.slice(at)].length} more characters not shown]`;
    out += piece;
    shownChars += width;
    at += ch.length;
  }
  return out;
}

export function printableLine(line: string): string {
  let out = "";
  for (const ch of line) {
    const c = ch.codePointAt(0)!;
    out += unsafeCodePoint(c) ? escapeOf(c) : ch;
  }
  return out;
}

export function printableQuoted(s: string, max: number = PRINTABLE_MAX_CHARS): string {
  return `"${printable(s, max).replace(/"/g, '\\"')}"`;
}

export function shellWord(arg: string): string {
  if (/^[A-Za-z0-9_\/.,:=@%+-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'"'"'`)}'`;
}

export function claudeConfigDirProblem(value: string | undefined): string | undefined {
  if (value === undefined || (value !== "" && isAbsolute(value))) return undefined;
  const what = value === "" ? "set but empty" : `set to a relative path, ${printableQuoted(value)}`;
  return `CLAUDE_CONFIG_DIR is ${what}: SHM cannot know which folder Claude Code resolves it to, so it does not guess; set it to an absolute path, or unset it to use ~/.claude`;
}

export function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_\/.,:=@%+-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function shortHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12);
}

export function claudeConfigDir(env: { readonly homeDir: string; readonly claudeConfigDir?: string | undefined }): string {
  const c = env.claudeConfigDir;
  if (c === undefined) return join(env.homeDir, ".claude");
  const problem = claudeConfigDirProblem(c);
  if (problem !== undefined) throw new RangeError(`claudeConfigDir: ${problem}`);
  return resolve(c);
}

export const PROJECT_NAME_MAX = 200;

export function claudeProjectSlugs(projectPath: string, platform: NodeJS.Platform = process.platform): readonly string[] {
  const named = (path: string): string => {
    const name = path.replace(/[^A-Za-z0-9]/g, "-");
    if (name.length <= PROJECT_NAME_MAX) return name;
    let hash = 0;
    for (let i = 0; i < path.length; i++) hash = ((hash << 5) - hash + path.charCodeAt(i)) | 0;
    return `${name.slice(0, PROJECT_NAME_MAX)}-${Math.abs(hash).toString(36)}`;
  };
  const names = [named(projectPath), named(projectPath.normalize("NFC"))];
  return [...new Set(platform === "darwin" ? names.reverse() : names)];
}

export function claudeProjectSlug(projectPath: string): string {
  return claudeProjectSlugs(projectPath)[0]!;
}

export function claudeProjectDirs(claudeDir: string, projectReal: string): readonly string[] {
  return claudeProjectSlugs(projectReal).map((slug) => join(claudeDir, "projects", slug));
}

export function claudeProjectDir(claudeDir: string, projectReal: string): string {
  return claudeProjectDirs(claudeDir, projectReal)[0]!;
}

export interface UnresolvedFolder {
  readonly path: string;
  readonly code: string;
  readonly blockedBy?: SearchBlocker;
}

export function claudeFolderUnresolved(dir: string): UnresolvedFolder | undefined {
  for (const path of [dir, join(dir, "projects")]) {
    try {
      realpathSync(path);
    } catch (e) {
      const code = codeOf(e);
      if (code === "ENOENT") return undefined;
      const blockedBy = code === "EACCES" ? searchBlocker(path) : undefined;
      return { path, code, ...(blockedBy !== undefined ? { blockedBy } : {}) };
    }
  }
  return undefined;
}

export function claudeFolderProblem(dir: string, u: UnresolvedFolder, uid: number | undefined): string {
  const why = u.code === "ELOOP" ? "; a link on the way leads back to itself" : u.code === "ENOTDIR" ? "; something on the way is not a folder" : "";
  const blocked = u.blockedBy !== undefined ? `; ${searchRemedy(u.blockedBy, undefined, uid)}` : "";
  return `Claude Code's folder ${printable(dir)} cannot be resolved: ${printable(u.path)} (${u.code})${why}${blocked}; serve admits a hook session by comparing real paths, so it would admit none from there`;
}

export function realOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

export function kernelRealOrUndefined(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

export function socketIdentity(socket: string, real: (dir: string) => string | undefined = kernelRealOrUndefined): string {
  if (!isAbsolute(socket) || socket.endsWith(sep)) return socket;
  const dir = real(dirname(socket));
  return dir !== undefined ? join(dir, basename(socket)) : socket;
}

export interface ShmHookCommand {
  readonly node: string;
  readonly client: string;
  readonly project: string;
  readonly socket?: string;
  readonly port?: string;
}

const TOKEN = /'(?:[^']|'\\'')*'|[A-Za-z0-9_\/.,:=@%+-]+/y;

export const HOOK_CLIENT_OPTIONS = {
  port: { type: "string" },
  socket: { type: "string" },
  "off-file": { type: "string" },
  "timeout-ms": { type: "string" },
  path: { type: "string" },
  "project-dir": { type: "string" },
  "say-when-down": { type: "boolean" },
} as const;

export function parseShmHookCommand(command: string): ShmHookCommand | undefined {
  const tokens: string[] = [];
  let at = 0;
  while (at < command.length) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(command);
    if (m === null) return undefined;
    const t = m[0];
    tokens.push(t.startsWith("'") ? t.slice(1, -1).replace(/'\\''/g, "'") : t);
    at = TOKEN.lastIndex;
    if (at < command.length) {
      if (command[at] !== " ") return undefined;
      at += 1;
    }
  }
  if (tokens.length < 2) return undefined;
  const [node, client, ...args] = tokens as [string, string, ...string[]];
  if (!client.endsWith("/dist/host/cli.js")) return undefined;
  let values: { readonly [K in keyof typeof HOOK_CLIENT_OPTIONS]?: (typeof HOOK_CLIENT_OPTIONS)[K]["type"] extends "boolean" ? boolean : string };
  try {
    ({ values } = parseArgs({ args, options: HOOK_CLIENT_OPTIONS, strict: true, allowPositionals: false }));
  } catch {
    return undefined;
  }
  const project = values["project-dir"];
  if (project === undefined || project === "") return undefined;
  if (values.socket !== undefined && values.port === undefined) return { node, client, project, socket: values.socket };
  if (values.port !== undefined && values.socket === undefined) return { node, client, project, port: values.port };
  return undefined;
}

export function readStoreKey(path: string, uid: number | undefined): { readonly key: Buffer } | { readonly problem: string } {
  const before = storeKeyProblem(pathFact(path), uid);
  if (before !== undefined) return { problem: before };
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    return { problem: `the store key could not be opened (${(e as NodeJS.ErrnoException).code ?? "error"})` };
  }
  try {
    const st = fstatSync(fd);
    const now = storeKeyProblem(st.isFile() ? { kind: "file", mode: st.mode, uid: st.uid, size: st.size } : { kind: "other" }, uid);
    if (now !== undefined) return { problem: now };
    const key = Buffer.alloc(STORE_KEY_BYTES);
    let got = 0;
    while (got < STORE_KEY_BYTES) {
      const n = readSync(fd, key, got, STORE_KEY_BYTES - got, got);
      if (n === 0) break;
      got += n;
    }
    if (got !== STORE_KEY_BYTES) {
      key.fill(0);
      return { problem: "the store key changed while it was read" };
    }
    return { key };
  } catch (e) {
    return { problem: `the store key could not be read (${(e as NodeJS.ErrnoException).code ?? "error"})` };
  } finally {
    closeSync(fd);
  }
}
