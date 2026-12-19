import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { SaihmTransportError } from "./types.js";

export const STDIO_PROTOCOL_VERSION = "2025-06-18";
export const STDIO_ACCEPTED_PROTOCOL_VERSIONS: readonly string[] = Object.freeze(["2025-06-18", "2025-03-26", "2024-11-05"]);
export const DEFAULT_STDIO_CALL_TIMEOUT_MS = 30_000;
export const DEFAULT_STDIO_START_TIMEOUT_MS = 120_000;
export const DEFAULT_STDIO_CLOSE_GRACE_MS = 2_000;
export const DEFAULT_STDIO_MAX_MESSAGE_BYTES = 64 * 1024 * 1024;

export interface SaihmStdioOptions {
  readonly command: string;
  readonly args?: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly startTimeoutMs?: number;
  readonly closeGraceMs?: number;
  readonly clientVersion?: string;
  readonly maxMessageBytes?: number;
  readonly signal?: AbortSignal;
  readonly onSpawn?: (control: SaihmStdioControl) => void;
}

export interface SaihmStdioControl {
  readonly pid: number | undefined;
  kill(): void;
}

export interface SaihmStdioExit {
  readonly code: number | null;
  readonly signal: string | null;
  readonly expected: boolean;
  readonly reason: string;
}

export interface SaihmStdioConnection {
  callTool(name: string, args: Readonly<Record<string, unknown>>): Promise<unknown>;
  close(): Promise<void>;
  kill(): void;
  readonly exited: Promise<SaihmStdioExit>;
  readonly pid: number | undefined;
  readonly protocolVersion: string;
  readonly ignoredLines: number;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isAborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

export const UNSAFE_TEXT_RANGES: readonly (readonly [number, number])[] = Object.freeze([
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x0600, 0x0605],
  [0x061c, 0x061c],
  [0x06dd, 0x06dd],
  [0x070f, 0x070f],
  [0x0890, 0x0891],
  [0x08e2, 0x08e2],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfffb],
  [0x110bd, 0x110bd],
  [0x110cd, 0x110cd],
  [0x13430, 0x1343f],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff],
] as const);
const classEscape = (c: number): string => `\\u{${c.toString(16)}}`;
export const UNSAFE_TEXT_CLASS = UNSAFE_TEXT_RANGES.map(([a, b]) => (a === b ? classEscape(a) : `${classEscape(a)}-${classEscape(b)}`)).join("");
const UNSAFE_RUN = new RegExp(`[${UNSAFE_TEXT_CLASS}]+`, "gu");
const BREAK = /[\t\n\v\f\r\u{85}\u{2028}\u{2029}]/u;

const SERVER_TEXT_WINDOW = 64 * 1024;
function tailOf(flat: string, max: number, cut: boolean): string {
  if (flat.length <= max) return cut ? `…${flat}` : flat;
  let start = flat.length - max;
  const unit = flat.charCodeAt(start);
  if (unit >= 0xdc00 && unit <= 0xdfff) start++;
  return `…${flat.slice(start)}`;
}

export function serverText(text: string, max = 300): string {
  let from = text.length > SERVER_TEXT_WINDOW ? text.length - SERVER_TEXT_WINDOW : 0;
  const unit = text.charCodeAt(from);
  if (from > 0 && unit >= 0xdc00 && unit <= 0xdfff) from++;
  const s = from > 0 ? text.slice(from) : text;
  const flat = s.replace(UNSAFE_RUN, (run: string) => (BREAK.test(run) ? " " : "")).trim();
  return tailOf(flat, max, from > 0);
}

const positive = (v: number | undefined, dflt: number, what: string): number => {
  if (v === undefined) return dflt;
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 2_147_483_647) throw new RangeError(`connectSaihmStdio: ${what} must be a number of milliseconds from 1 to 2147483647, got ${String(v)}`);
  return v;
};

interface Pending {
  readonly label: string;
  readonly resolve: (v: unknown) => void;
  readonly reject: (e: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export async function connectSaihmStdio(opts: SaihmStdioOptions): Promise<SaihmStdioConnection> {
  if (typeof opts.command !== "string" || opts.command === "") throw new TypeError("connectSaihmStdio: command must be a non-empty string");
  const args = [...(opts.args ?? [])];
  if (args.some((a) => typeof a !== "string")) throw new TypeError("connectSaihmStdio: every argument must be a string");
  const timeoutMs = positive(opts.timeoutMs, DEFAULT_STDIO_CALL_TIMEOUT_MS, "timeoutMs");
  const startTimeoutMs = positive(opts.startTimeoutMs, DEFAULT_STDIO_START_TIMEOUT_MS, "startTimeoutMs");
  const graceMs = positive(opts.closeGraceMs, DEFAULT_STDIO_CLOSE_GRACE_MS, "closeGraceMs");
  if (opts.maxMessageBytes !== undefined && (!Number.isInteger(opts.maxMessageBytes) || opts.maxMessageBytes <= 0)) {
    throw new RangeError(`connectSaihmStdio: maxMessageBytes must be a positive whole number, got ${String(opts.maxMessageBytes)}`);
  }
  const maxMessage = opts.maxMessageBytes ?? DEFAULT_STDIO_MAX_MESSAGE_BYTES;
  if (isAborted(opts.signal)) throw new SaihmTransportError("connectSaihmStdio: aborted before the SAIHM client was started");
  const group = process.platform !== "win32";

  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(opts.command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: opts.env ?? process.env,
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      detached: group,
      windowsHide: true,
    });
  } catch (e) {
    throw new SaihmTransportError(`the SAIHM client could not be started (${opts.command}: ${(e as NodeJS.ErrnoException).code ?? "error"})`, e);
  }

  let state: "starting" | "ready" | "closing" | "exited" = "starting";
  let closeRequested = false;
  let nextId = 1;
  let ignored = 0;
  let spawnFailure: string | undefined;
  let stopNote: string | undefined;
  let exitRecord: SaihmStdioExit | undefined;
  const pending = new Map<number, Pending>();
  let resolveExited!: (x: SaihmStdioExit) => void;
  const exited = new Promise<SaihmStdioExit>((r) => (resolveExited = r));

  const finalize = (code: number | null, signal: string | null, expected: boolean): void => {
    if (exitRecord !== undefined) return;
    const asked = expected ? "after it was asked to stop" : "unexpectedly";
    const reason = spawnFailure !== undefined
      ? `the SAIHM client could not be started (${opts.command}: ${spawnFailure})`
      : signal !== null ? `the SAIHM client was ended by ${signal} ${asked}` : `the SAIHM client exited with code ${String(code)} ${asked}`;
    exitRecord = { code, signal, expected, reason: stopNote === undefined ? reason : `${reason}; ${stopNote}` };
    state = "exited";
    const err = new SaihmTransportError(exitRecord.reason);
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(new SaihmTransportError(`${p.label}: no answer: ${exitRecord.reason}`, err));
    }
    pending.clear();
    resolveExited(exitRecord);
  };

  let exitSeen: { code: number | null; signal: string | null; expected: boolean } | undefined;
  let stderrEnded = false;
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  const settleExit = (): void => {
    if (exitSeen === undefined) return;
    if (drainTimer !== undefined) clearTimeout(drainTimer);
    finalize(exitSeen.code, exitSeen.signal, exitSeen.expected);
  };
  child.on("exit", (code, signal) => {
    exitSeen = { code, signal, expected: closeRequested };
    if (stderrEnded) settleExit();
    else drainTimer = setTimeout(settleExit, 250);
  });
  child.on("error", (e: NodeJS.ErrnoException) => {
    if (child.pid === undefined && exitRecord === undefined) {
      spawnFailure = e.code ?? "error";
      finalize(null, null, closeRequested);
    }
  });
  child.stderr.on("data", () => undefined);
  child.stderr.on("end", () => {
    stderrEnded = true;
    settleExit();
  });
  child.stderr.on("error", () => undefined);
  child.stdin.on("error", () => undefined);
  child.stdout.on("error", () => undefined);

  const write = (msg: Record<string, unknown>): void => {
    if (child.stdin.destroyed || child.stdin.writableEnded) throw new SaihmTransportError("the SAIHM client's input is closed");
    child.stdin.write(`${JSON.stringify(msg)}\n`);
  };

  const signalGroup = (sig: NodeJS.Signals): void => {
    const pid = child.pid;
    if (pid === undefined) return;
    try {
      if (group) process.kill(-pid, sig);
      else child.kill(sig);
    } catch {
    }
  };
  const kill = (): void => {
    closeRequested = true;
    if (state !== "exited") state = "closing";
    signalGroup("SIGKILL");
  };
  try {
    opts.onSpawn?.({ pid: child.pid, kill });
  } catch {
  }

  const request = (method: string, params: Record<string, unknown>, ms: number, label: string, cancelable: boolean): Promise<unknown> =>
    new Promise<unknown>((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        reject(new SaihmTransportError(`${label}: no answer within ${ms} ms`));
        if (cancelable && state === "ready") {
          try {
            write({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "timed out" } });
          } catch {
          }
        }
      }, ms);
      pending.set(id, { label, resolve, reject, timer });
      try {
        write({ jsonrpc: "2.0", id, method, params });
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        reject(e instanceof SaihmTransportError ? e : new SaihmTransportError(`${label}: could not be sent`, e));
      }
    });

  const answerServer = (id: string | number, method: string): void => {
    try {
      write(method === "ping" ? { jsonrpc: "2.0", id, result: {} } : { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    } catch {
    }
  };

  const handleLine = (raw: string): void => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.trim() === "") return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      ignored += 1;
      return;
    }
    if (!isPlainObject(msg) || msg["jsonrpc"] !== "2.0") {
      ignored += 1;
      return;
    }
    const id = msg["id"];
    const idOk = typeof id === "number" || typeof id === "string";
    if (typeof msg["method"] === "string") {
      if (idOk) answerServer(id, msg["method"]);
      return;
    }
    if (typeof id !== "number") {
      ignored += 1;
      return;
    }
    const p = pending.get(id);
    if (p === undefined) return;
    pending.delete(id);
    clearTimeout(p.timer);
    if (isPlainObject(msg["error"])) {
      const e = msg["error"];
      const code = typeof e["code"] === "number" ? e["code"] : "?";
      p.reject(new SaihmTransportError(`${p.label}: the SAIHM client answered with error ${code}: ${serverText(typeof e["message"] === "string" ? e["message"] : "(no message)")}`));
    } else if (Object.prototype.hasOwnProperty.call(msg, "result")) {
      p.resolve(msg["result"]);
    } else {
      p.reject(new SaihmTransportError(`${p.label}: the SAIHM client answered with neither a result nor an error`));
    }
  };

  let pieces: Buffer[] = [];
  let pieceBytes = 0;
  child.stdout.on("data", (chunk: Buffer) => {
    let at = 0;
    while (at < chunk.length) {
      const nl = chunk.indexOf(0x0a, at);
      const end = nl === -1 ? chunk.length : nl;
      pieceBytes += end - at;
      if (pieceBytes > maxMessage) {
        pieces = [];
        pieceBytes = 0;
        stopNote = `[shm: a message from the SAIHM client exceeded ${maxMessage} bytes; it was stopped]`;
        signalGroup("SIGKILL");
        return;
      }
      pieces.push(chunk.subarray(at, end));
      if (nl === -1) return;
      const line = Buffer.concat(pieces).toString("utf8");
      pieces = [];
      pieceBytes = 0;
      at = nl + 1;
      handleLine(line);
    }
  });

  const gone = (): boolean => {
    if (spawnFailure !== undefined) return true;
    if (exitSeen === undefined) return false;
    const pid = child.pid;
    if (!group || pid === undefined) return true;
    try {
      process.kill(-pid, 0);
      return false;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code !== "EPERM";
    }
  };
  const goneWithin = async (ms: number): Promise<boolean> => {
    const deadline = Date.now() + ms;
    for (;;) {
      if (gone()) return true;
      const left = deadline - Date.now();
      if (left <= 0) return false;
      await new Promise<void>((r) => setTimeout(r, Math.min(25, left)));
    }
  };

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> =>
    (closing ??= (async () => {
      closeRequested = true;
      if (state !== "exited") state = "closing";
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(new SaihmTransportError(`${p.label}: the connection was closed before an answer`));
      }
      pending.clear();
      try {
        child.stdin.end();
      } catch {
      }
      if (!(await goneWithin(graceMs))) {
        signalGroup("SIGTERM");
        if (!(await goneWithin(graceMs))) {
          signalGroup("SIGKILL");
          await goneWithin(graceMs);
        }
      }
      child.stdout.destroy();
      child.stderr.destroy();
      let t: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([exited, new Promise<void>((r) => (t = setTimeout(r, graceMs)))]);
      if (t !== undefined) clearTimeout(t);
    })());

  const onAbort = (): void => void close();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  let protocolVersion: string;
  try {
    const init = await request(
      "initialize",
      { protocolVersion: STDIO_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "shm", version: typeof opts.clientVersion === "string" && opts.clientVersion !== "" ? opts.clientVersion : "unknown" } },
      startTimeoutMs,
      "initialize",
      false,
    );
    const v = isPlainObject(init) ? init["protocolVersion"] : undefined;
    if (typeof v !== "string") throw new SaihmTransportError("initialize: the SAIHM client's answer names no protocolVersion");
    if (!STDIO_ACCEPTED_PROTOCOL_VERSIONS.includes(v)) {
      throw new SaihmTransportError(`initialize: the SAIHM client speaks MCP ${serverText(v, 40)}; this client speaks ${STDIO_ACCEPTED_PROTOCOL_VERSIONS.join(", ")}`);
    }
    protocolVersion = v;
    write({ jsonrpc: "2.0", method: "notifications/initialized" });
  } catch (e) {
    await close();
    if (isAborted(opts.signal)) throw new SaihmTransportError("initialize: stopped: the connect was aborted, and the SAIHM client was closed", e);
    throw e instanceof SaihmTransportError ? e : new SaihmTransportError(`initialize: ${(e as Error).message}`, e);
  } finally {
    opts.signal?.removeEventListener("abort", onAbort);
  }
  if (state === "starting") state = "ready";

  return {
    callTool: (name, toolArgs) => {
      if (typeof name !== "string" || name === "") return Promise.reject(new SaihmTransportError("tools/call: the tool name must be a non-empty string"));
      if (!isPlainObject(toolArgs)) return Promise.reject(new SaihmTransportError(`tools/call ${name}: arguments must be an object`));
      if (state !== "ready") {
        const why = exitRecord !== undefined ? exitRecord.reason : "the connection is closing";
        return Promise.reject(new SaihmTransportError(`tools/call ${name}: not sent: ${why}`));
      }
      return request("tools/call", { name, arguments: toolArgs }, timeoutMs, `tools/call ${name}`, true);
    },
    close,
    kill,
    exited,
    pid: child.pid,
    protocolVersion,
    get ignoredLines() {
      return ignored;
    },
  };
}
