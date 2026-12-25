import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, sep } from "node:path";
import { folderReal } from "./sessions.js";

export interface ReplyRef {
  readonly nonce: string;
  readonly at: number;
  readonly promptId?: string;
  readonly prompt?: string;
}

export interface ConversationNow {
  readonly takenBack: ReadonlySet<string>;
  readonly holds: (reply: ReplyRef) => boolean | undefined;
}

export type ConversationOf = (transcriptPath: string | undefined, sessionId: string | undefined, asking: string | undefined) => ConversationNow | undefined;

export const promptKey = (prompt: string): string => createHash("sha256").update(prompt.trim()).digest("base64url");

export interface TranscriptConversationOptions {
  readonly root?: string;
  readonly maxTracked?: number;
  readonly writes?: Set<string>;
}

const MAX_READ_BYTES = 24 * 1024 * 1024;
const MAX_MISSING = 3;
const UUID = Buffer.from('"uuid":"');
const PARENT = Buffer.from('"parentUuid":"');
const PROMPT = Buffer.from('"promptId":"');
const ANSWER = Buffer.from('"type":"assistant"');
const INTERRUPTED = Buffer.from('"[Request interrupted by user');
const QUEUE = Buffer.from('"type":"queue-operation"');
const HOOK_TEXT = Buffer.from('"type":"hook_additional_context"');
const BEFORE_TOOL = Buffer.from('"hookEvent":"PreToolUse"');
const VERSION = Buffer.from('"version":"');
const NONCE = /SHM-DATA-([0-9A-Za-z]{8,64})/g;
const SUB_AGENT = Buffer.from('"isSidechain":true');

interface Followed {
  ino: number | undefined;
  readonly start: number;
  read: number;
  readonly prompts: { readonly id: string; readonly after: number; stands: boolean }[];
  readonly place: Map<string, number>;
  readonly under: Map<string, number>;
  readonly lines: Map<string, number>;
  grew: number;
  readonly missing: { readonly prompt: Set<string>; readonly tool: Set<string> };
  readonly settled: Set<string>;
  readonly queue: { readonly text: string; readonly key: string }[];
  out: number;
  readonly pulled: Map<string, number>;
  readonly since: number;
  version: string | undefined;
  queued: boolean;
  apart: boolean;
  mayLook: boolean;
}

export class TranscriptConversation {
  private readonly root: string;
  private readonly maxTracked: number;
  private readonly writes: Set<string>;
  private readonly followed = new Map<string, Followed>();

  constructor(opts: TranscriptConversationOptions = {}) {
    this.writes = opts.writes ?? new Set();
    this.root = opts.root ?? join(homedir(), ".claude");
    this.maxTracked = Number.isInteger(opts.maxTracked) && (opts.maxTracked as number) > 0 ? (opts.maxTracked as number) : 64;
  }

  now(transcriptPath: string | undefined, sessionId: string | undefined, asking: string | undefined): ConversationNow | undefined {
    try {
      if (typeof transcriptPath !== "string" || typeof sessionId !== "string" || sessionId === "") return undefined;
      if (!isAbsolute(transcriptPath) || normalize(transcriptPath) !== transcriptPath || !transcriptPath.endsWith(`${sep}${sessionId}.jsonl`) || basename(transcriptPath) !== `${sessionId}.jsonl`) return undefined;
      const root = folderReal(this.root);
      const folder = folderReal(dirname(transcriptPath));
      if (folder !== root && !folder.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) return undefined;
      const path = join(folder, basename(transcriptPath));
      const st = lstatSync(path, { throwIfNoEntry: false });
      if (st !== undefined && !st.isFile()) return undefined;
      const size = st?.size ?? 0;
      let f = this.followed.get(path);
      if (f === undefined || size < f.read || (f.ino !== undefined && f.ino !== st?.ino) || size - f.read > MAX_READ_BYTES) {
        f = { ino: st?.ino, start: size, read: size, prompts: [], place: new Map(), under: new Map(), lines: new Map(), missing: { prompt: new Set(), tool: new Set() }, settled: new Set(), queue: [], out: 0, pulled: new Map(), since: performance.now(), grew: 0, version: versionBefore(path, size), queued: false, apart: false, mayLook: true };
      } else {
        f.ino ??= st?.ino;
        if (size > f.read) this.readOn(path, f, size);
      }
      this.followed.delete(path);
      this.followed.set(path, f);
      while (this.followed.size > this.maxTracked) this.followed.delete(this.followed.keys().next().value!);
      const gone = lost(f, asking);
      const of = f;
      return { takenBack: new Set([...gone].map((i) => of.prompts[i]!.id)), holds: (reply) => this.holds(of, gone, asking, reply) };
    } catch {
      return undefined;
    }
  }

  private holds(f: Followed, gone: ReadonlySet<number>, asking: string | undefined, reply: ReplyRef): boolean | undefined {
    const at = f.lines.get(reply.nonce);
    if (at !== undefined) return !gone.has(at);
    if (f.settled.has(reply.nonce)) return false;
    if (reply.at < f.since || f.version === undefined || !this.writes.has(f.version)) return undefined;
    if (reply.prompt !== undefined && (f.pulled.get(reply.prompt) ?? 0) > reply.at) return false;
    if (asking === undefined || asking === reply.promptId) return undefined;
    if (reply.prompt !== undefined && f.queue.some((q) => q.key === reply.prompt)) return undefined;
    if (reply.promptId !== undefined && f.prompts.length > 0 && f.grew > reply.at && !f.place.has(reply.promptId)) return false;
    const row = f.missing[reply.prompt !== undefined ? "prompt" : "tool"];
    if (!row.has(reply.nonce) && row.size >= MAX_MISSING) return undefined;
    row.add(reply.nonce);
    return false;
  }

  private readOn(path: string, f: Followed, size: number): void {
    const bytes = readBytes(path, f.read, size);
    const end = bytes.lastIndexOf(0x0a) + 1;
    f.mayLook = true;
    for (let from = 0, to = 0; from < end; from = to + 1) {
      to = bytes.indexOf(0x0a, from);
      const line = bytes.subarray(from, to);
      if (!line.includes(UUID)) {
        f.apart = true;
        if (line.includes(QUEUE)) followQueue(f, line);
        continue;
      }
      if (line.includes(SUB_AGENT)) continue;
      f.grew = performance.now();
      if (line.includes(VERSION)) f.version = valueAfter(line, VERSION, line.lastIndexOf(VERSION));
      const id = line.includes(PROMPT) ? valueAfter(line, PROMPT, 0) : undefined;
      const begun = id !== undefined && !f.place.has(id) && this.begins(path, f, line);
      const place = begun || !line.includes(PARENT) ? f.prompts.length - 1 : placeOf(path, f, valueAfter(line, PARENT, 0));
      if (place >= 0 && ((!begun && line.includes(ANSWER)) || line.includes(INTERRUPTED))) f.prompts[place]!.stands = true;
      if (line.includes(HOOK_TEXT)) {
        const nonces = [...line.toString("latin1").matchAll(NONCE)].map((m) => m[1]!);
        for (const nonce of nonces) f.lines.set(nonce, place);
        if (nonces.length > 0) {
          if (f.version !== undefined) this.writes.add(f.version);
          const row = f.missing[line.includes(BEFORE_TOOL) ? "tool" : "prompt"];
          for (const nonce of row) f.settled.add(nonce);
          row.clear();
        }
      }
      for (let at = line.indexOf(UUID); at >= 0; at = line.indexOf(UUID, at + UUID.length)) f.under.set(valueAfter(line, UUID, at), place);
    }
    f.read += end;
  }

  private begins(path: string, f: Followed, line: Buffer): boolean {
    let e: { readonly type?: unknown; readonly parentUuid?: unknown; readonly promptId?: unknown; readonly message?: { readonly content?: unknown } };
    try { e = JSON.parse(line.toString("utf8")) as typeof e; } catch { return false; }
    if (e.type !== "user" || typeof e.promptId !== "string" || f.place.has(e.promptId)) return false;
    const last = f.prompts.length - 1;
    const after = typeof e.parentUuid === "string" ? placeOf(path, f, e.parentUuid) : -1;
    if (last >= 0 && (f.queued || !f.apart)) f.prompts[last]!.stands = true;
    if (f.out > 0) {
      const said = e.message?.content;
      const key = promptKey(typeof said === "string" ? said : Array.isArray(said) ? said.map((part: { readonly text?: unknown } | null) => (typeof part?.text === "string" ? part.text : "")).join("\n") : "");
      f.queue.splice(Math.max(0, f.queue.findIndex((q) => q.key === key)), 1);
      f.out -= 1;
    }
    f.queued = f.apart = false;
    f.place.set(e.promptId, last + 1);
    f.prompts.push({ id: e.promptId, after, stands: false });
    return true;
  }
}

function placeOf(path: string, f: Followed, uuid: string): number {
  const known = f.under.get(uuid);
  const last = f.prompts.length - 1;
  if (known !== undefined || last < 0 || !f.mayLook) return known ?? last;
  f.mayLook = false;
  return holdsEntry(path, f.start, uuid) ? -1 : last;
}

function valueAfter(line: Buffer, key: Buffer, at: number): string {
  const from = line.indexOf(key, at) + key.length;
  return line.toString("latin1", from, Math.min(line.indexOf(0x22, from), from + 128));
}

function lost(f: Followed, asking: string | undefined): ReadonlySet<number> {
  const last = f.prompts.length - 1;
  const on = new Set<number>();
  for (let i = last; i >= 0; i = f.prompts[i]!.after) on.add(i);
  return new Set(f.prompts.flatMap((p, i) => (!on.has(i) || (!p.stands && (i < last || (asking !== undefined && asking !== p.id && !f.queued))) ? [i] : [])));
}

function followQueue(f: Followed, line: Buffer): void {
  let e: { readonly operation?: unknown; readonly content?: unknown };
  try { e = JSON.parse(line.toString("utf8")) as typeof e; } catch { return; }
  const text = typeof e.content === "string" ? e.content.trim() : "";
  if (e.operation === "enqueue") f.queue.push({ text, key: promptKey(text) });
  else if (e.operation === "dequeue") { f.out += 1; f.queued = true; }
  else if (e.operation === "remove") {
    const i = f.queue.findIndex((q) => q.text === text);
    if (i >= 0) f.queue.splice(i, 1);
  } else if (e.operation === "popAll") {
    const back = f.queue.filter((q) => q.text !== "" && text.includes(q.text));
    for (const q of back) { f.pulled.set(q.key, performance.now()); f.queue.splice(f.queue.indexOf(q), 1); }
  }
}

function readBytes(path: string, from: number, to: number): Buffer {
  const fd = openSync(path, "r");
  try {
    const bytes = Buffer.allocUnsafe(to - from);
    let n = 0;
    while (n < bytes.length) {
      const got = readSync(fd, bytes, n, bytes.length - n, from + n);
      if (got === 0) break;
      n += got;
    }
    return bytes.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

function versionBefore(path: string, end: number): string | undefined {
  if (end === 0) return undefined;
  const bytes = readBytes(path, Math.max(0, end - 64 * 1024), end);
  const at = bytes.lastIndexOf(VERSION);
  return at < 0 ? undefined : valueAfter(bytes, VERSION, at);
}

function holdsEntry(path: string, end: number, uuid: string): boolean {
  const key = Buffer.from(`"uuid":"${uuid}"`);
  const step = 4 * 1024 * 1024;
  for (let from = 0; from < end; from += step) {
    if (readBytes(path, from, Math.min(end, from + step + key.length)).includes(key)) return true;
  }
  return false;
}
