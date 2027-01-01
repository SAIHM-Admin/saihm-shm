import { existsSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { basename, dirname, isAbsolute } from "node:path";
import { HOOK_PROJECT_FIELD, forwardableEvent, type HostEventName } from "./event.js";
import { hostReply, sanitizeHostReply, serializeHostReply, type HostHookReply } from "./reply.js";
import { beganWith, forwardableSessionStart, type Began } from "./session_start_event.js";
import { socketPathProblem } from "./socket_path.js";

export interface HookPlaces {
  readonly servesFolder: (project: string, startedIn: string) => boolean;
  readonly isPlaceOf: (project: string, name: string, known: readonly string[]) => boolean;
}

export type HostHookTarget = { readonly port: number } | { readonly socketPath: string };

export interface HostHookClientOptions {
  readonly target: HostHookTarget;
  readonly input: AsyncIterable<Buffer | string> | string;
  readonly output: { write(chunk: string): unknown };
  readonly path?: string;
  readonly timeoutMs?: number;
  readonly maxInputBytes?: number;
  readonly maxReplyBytes?: number;
  readonly offFile?: string;
  readonly projectDir?: string;
  readonly places?: () => Promise<HookPlaces>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly monoClock?: () => string | undefined;
  readonly whenDown?: () => string | undefined | Promise<string | undefined>;
  readonly start?: (fresh: boolean) => string | undefined | Promise<string | undefined>;
  readonly brief?: (began: Began) => Brief | undefined | Promise<Brief | undefined>;
}

export interface Brief {
  readonly context?: string | undefined;
  readonly person?: string | undefined;
}

export type HostHookClientOutcome =
  | "off"
  | "foreign-project"
  | "bad-options"
  | "unsafe-socket"
  | "input-too-large"
  | "not-an-event"
  | "unreachable"
  | "timeout"
  | "no-reply"
  | "refused-status"
  | "reply-too-large"
  | "invalid-reply"
  | "written"
  | "fault";

const posIntElse = (v: number | undefined, dflt: number): number =>
  Number.isInteger(v) && (v as number) > 0 ? (v as number) : dflt;

function checkTarget(t: HostHookTarget): HostHookTarget | undefined {
  if ("socketPath" in t) {
    const ok = typeof t.socketPath === "string" && isAbsolute(t.socketPath) && socketPathProblem(t.socketPath) === undefined;
    return ok ? { socketPath: t.socketPath } : undefined;
  }
  return Number.isInteger(t.port) && t.port >= 1 && t.port <= 65535 ? { port: t.port } : undefined;
}

async function readBounded(input: AsyncIterable<Buffer | string> | string, max: number): Promise<string | undefined> {
  if (typeof input === "string") return Buffer.byteLength(input, "utf8") > max ? undefined : input;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of input) {
    const b = typeof c === "string" ? Buffer.from(c, "utf8") : c;
    size += b.length;
    if (size > max) return undefined;
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const TIMED_OUT = Symbol("timed-out");

function within<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

type Exchange = { readonly status: number; readonly text: string } | "unreachable" | "timeout" | "reply-too-large";

export const HOOK_SENT_AT_HEADER = "x-shm-hook-sent-at";

export const HOOK_SENT_MONO_HEADER = "x-shm-hook-sent-mono";

export const HOOK_MONO_CLOCK_HEADER = "x-shm-hook-mono-clock";

const MONO_CLOCK_FORM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} (time:\[\d{1,20}\]|-)$/;

export function monoClockId(paths: { readonly bootId: string; readonly timeNs: string } = { bootId: "/proc/sys/kernel/random/boot_id", timeNs: "/proc/self/ns/time" }): string | undefined {
  try {
    const boot = readFileSync(paths.bootId, "utf8").trim().toLowerCase();
    let ns: string;
    try {
      ns = readlinkSync(paths.timeNs);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
      ns = "-";
    }
    const id = `${boot} ${ns}`;
    return MONO_CLOCK_FORM.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

function clockToSend(read: () => string | undefined): string | undefined {
  try {
    const id = read();
    return typeof id === "string" && MONO_CLOCK_FORM.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

export const DEFAULT_HOOK_TIMEOUT_MS = 2000;

export const HOOK_TIMEOUT_HEADER = "x-shm-hook-timeout-ms";

export const MAX_HOOK_TIMEOUT_MS = 600_000;

function post(target: HostHookTarget, path: string, body: string, timeoutMs: number, maxReply: number, clock: string | undefined): Promise<Exchange> {
  const sentAt = Date.now();
  const sentMono = process.hrtime.bigint();
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: Exchange): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
    };
    const req = request(
      {
        method: "POST",
        path,
        headers: {
          host: "port" in target ? `127.0.0.1:${target.port}` : "localhost",
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body, "utf8"),
          connection: "close",
          [HOOK_SENT_AT_HEADER]: String(sentAt),
          ...(clock !== undefined ? { [HOOK_SENT_MONO_HEADER]: String(sentMono), [HOOK_MONO_CLOCK_HEADER]: clock } : {}),
          [HOOK_TIMEOUT_HEADER]: String(timeoutMs),
        },
        createConnection: () =>
          "port" in target ? connect({ host: "127.0.0.1", port: target.port }) : connect({ path: target.socketPath }),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > maxReply) {
            done("reply-too-large");
            req.destroy();
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => done({ status, text: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", () => done("unreachable"));
      },
    );
    const timer = setTimeout(() => {
      setImmediate(() => {
        if (settled) return;
        done("timeout");
        req.destroy();
      });
    }, timeoutMs);
    req.on("error", () => done("unreachable"));
    req.end(body);
  });
}

function unsafeSocketDir(socketPath: string): boolean {
  let st;
  try {
    st = statSync(dirname(socketPath));
  } catch {
    return false;
  }
  if (!st.isDirectory() || (st.mode & 0o077) !== 0) return true;
  return typeof process.getuid === "function" && st.uid !== process.getuid();
}

export async function runHostHook(opts: HostHookClientOptions): Promise<HostHookClientOutcome> {
  try {
    if (typeof opts.offFile === "string" && opts.offFile !== "" && existsSync(opts.offFile)) return "off";
    const startedIn = (opts.env ?? process.env)["CLAUDE_PROJECT_DIR"];
    if (opts.projectDir !== undefined && startedIn?.normalize("NFC") !== opts.projectDir.normalize("NFC")) {
      if (startedIn === undefined || startedIn === "" || (await opts.places?.())?.servesFolder(opts.projectDir, startedIn) !== true) return "foreign-project";
    }
    const target = checkTarget(opts.target);
    const path = opts.path ?? "/hook";
    if (target === undefined || !/^\/[A-Za-z0-9._~\/-]*$/.test(path)) return "bad-options";
    if ("socketPath" in target && unsafeSocketDir(target.socketPath)) return "unsafe-socket";
    const timeoutMs = Math.min(posIntElse(opts.timeoutMs, 2000), MAX_HOOK_TIMEOUT_MS);
    const text = await within(readBounded(opts.input, posIntElse(opts.maxInputBytes, 8 * 1024 * 1024)), timeoutMs);
    if (text === TIMED_OUT) return "timeout";
    if (text === undefined) return "input-too-large";
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return "not-an-event";
    }
    const began = beganWith(payload);
    if (began?.eventName === "SubagentStart") return tell(opts.output, began, { context: (await opts.brief?.(began))?.context }) ? "written" : "no-reply";
    const forward = forwardableEvent(payload) ?? forwardableSessionStart(payload);
    if (forward === undefined) return "not-an-event";
    if (opts.projectDir !== undefined && opts.places !== undefined && typeof forward["transcript_path"] === "string") {
      const folder = basename(dirname(forward["transcript_path"]));
      const own = [opts.projectDir, opts.projectDir.normalize("NFC")].map((dir) => dir.replace(/[^A-Za-z0-9]/g, "-"));
      const known = [startedIn, (payload as { readonly cwd?: unknown }).cwd].filter((dir) => typeof dir === "string");
      if (!own.includes(folder) && (await opts.places()).isPlaceOf(opts.projectDir, folder, known)) forward[HOOK_PROJECT_FIELD] = opts.projectDir;
    }
    const eventName = forward["hook_event_name"] as HostEventName | "SessionStart";
    const maxReply = posIntElse(opts.maxReplyBytes, 1024 * 1024);
    const ex = await post(target, path, JSON.stringify(forward), timeoutMs, maxReply, clockToSend(opts.monoClock ?? monoClockId));
    let person: string | undefined;
    if (ex === "unreachable" && eventName !== "PreToolUse") {
      const fresh = eventName === "SessionStart" && forward["source"] !== "clear" && forward["source"] !== "compact", told = await opts.start?.(fresh);
      if (fresh && opts.whenDown !== undefined) person = told ?? (await opts.whenDown());
    }
    const [outcome, reply] = replyIn(ex, eventName, maxReply);
    if (began === undefined) {
      if (reply !== undefined) opts.output.write(serializeHostReply(reply));
      return outcome;
    }
    const brief = await (async () => opts.brief?.(began))().catch(() => undefined), both = (...parts: readonly (string | undefined)[]): string => parts.filter((t) => t !== undefined && t !== "").join("\n\n");
    const context = both(reply?.hookSpecificOutput.additionalContext, brief?.context);
    return tell(opts.output, began, { person: both(person, brief?.person), context }) && context !== "" ? "written" : outcome;
  } catch {
    return "fault";
  }
}

function replyIn(ex: Exchange, eventName: HostEventName | "SessionStart", maxReply: number): readonly [HostHookClientOutcome, HostHookReply<string>?] {
  if (typeof ex === "string") return [ex];
  if (ex.status === 204 || (ex.status === 200 && ex.text.trim() === "")) return ["no-reply"];
  if (ex.status !== 200) return ["refused-status"];
  let parsed: unknown;
  try {
    parsed = JSON.parse(ex.text);
  } catch {
    return ["invalid-reply"];
  }
  const reply = sanitizeHostReply(parsed, eventName, maxReply);
  return reply === undefined ? ["invalid-reply"] : ["written", reply];
}

function tell(output: HostHookClientOptions["output"], { eventName }: Began, { person = "", context = "" }: { readonly person?: string | undefined; readonly context?: string | undefined }): boolean {
  if (person === "" && context === "") return false;
  output.write(`${JSON.stringify({ ...(person !== "" ? { systemMessage: person } : {}), ...(context !== "" ? hostReply(eventName, context) : {}) })}\n`);
  return true;
}
