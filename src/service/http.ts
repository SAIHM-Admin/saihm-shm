import { lstatSync, statSync, unlinkSync, chmodSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { dirname, isAbsolute } from "node:path";
import { ServiceError, parseRecallTextFlag, type ServiceHandlers } from "./handlers.js";
import type { ScopeSpec } from "../retrieval/scope.js";
import { serializeHostReply, type HostHookReply } from "../host/reply.js";
import { socketPathProblem } from "../host/socket_path.js";
import { DEFAULT_HOOK_TIMEOUT_MS, HOOK_MONO_CLOCK_HEADER, HOOK_SENT_AT_HEADER, HOOK_SENT_MONO_HEADER, HOOK_TIMEOUT_HEADER, MAX_HOOK_TIMEOUT_MS, monoClockId } from "../host/client.js";
import { DEFAULT_HOST_DEADLINE_MS, hostDeadlineMs, type HostHookArrival } from "../host/adapter.js";
import { buildInjectionContext } from "../answer/context.js";

const MAX_TIMER_MS = 2 ** 31 - 1;

const SENT_MAX_AGE_MS = 60_000;

const WALL_WHOLE_MS = 1;

const wallOffsets: { at: number; wall: number; endBy: number }[] = [];

export const MAX_WALL_OFFSETS = 4096;

export function wallOffsetsHeld(): number {
  return wallOffsets.length;
}

function mergeWallOffsets(now: number): void {
  let retired = 0;
  while (retired < wallOffsets.length && wallOffsets[retired]!.endBy < now - SENT_MAX_AGE_MS) retired += 1;
  const end = retired >= 2 ? retired - 1 : wallOffsets.length - 2;
  let best = 0;
  let bestGap = Number.POSITIVE_INFINITY;
  for (let i = 0; i < end; i++) {
    const a = wallOffsets[i]!;
    const b = wallOffsets[i + 1]!;
    const gap = a.wall - b.wall - (a.at - b.at);
    if (gap < bestGap) {
      bestGap = gap;
      best = i;
    }
  }
  wallOffsets[best]!.endBy = wallOffsets[best + 1]!.endBy;
  wallOffsets.splice(best + 1, 1);
}

const WALL_READ_GAP_MS = 0.1;

function noteHeartbeatOffset(): number {
  const at = performance.now();
  const wall = Date.now();
  if (performance.now() - at <= WALL_READ_GAP_MS) noteWallOffset(at, wall);
  return at;
}

function noteWallOffset(at: number, wall: number): void {
  if (!Number.isFinite(at) || !Number.isFinite(wall)) return;
  while (wallOffsets.length > 0) {
    const tail = wallOffsets[wallOffsets.length - 1]!;
    if (tail.wall - wall > tail.at - at) {
      if (tail.endBy === Number.POSITIVE_INFINITY) tail.endBy = at;
      break;
    }
    wallOffsets.pop();
  }
  wallOffsets.push({ at, wall, endBy: Number.POSITIVE_INFINITY });
  if (wallOffsets.length > MAX_WALL_OFFSETS) mergeWallOffsets(at);
}

function earliestWallMapping(sent: number): number {
  for (const r of wallOffsets) {
    const mapped = r.at - (r.wall - sent);
    if (mapped <= r.endBy + WALL_WHOLE_MS + WALL_READ_GAP_MS) return mapped;
  }
  return Number.POSITIVE_INFINITY;
}

function sentAtOf(sentHeader: string | string[] | undefined, olderOffsets = true): number | undefined {
  const sent = typeof sentHeader === "string" && /^\d{1,16}$/.test(sentHeader.trim()) ? Number(sentHeader.trim()) : Number.NaN;
  const perf = performance.now();
  const wall = Date.now();
  if (!Number.isFinite(sent) || sent > wall || wall - sent > SENT_MAX_AGE_MS) return undefined;
  return Math.min(perf - (wall - sent), olderOffsets ? earliestWallMapping(sent) : Number.POSITIVE_INFINITY) - WALL_WHOLE_MS;
}

let ownMonoClock: string | undefined;

function ownMonoClockId(): string | undefined {
  if (ownMonoClock === undefined) ownMonoClock = monoClockId();
  return ownMonoClock;
}

function sentMonoOf(monoHeader: string | string[] | undefined, clockHeader: string | string[] | undefined): number | undefined {
  if (typeof monoHeader !== "string" || !/^\d{1,20}$/.test(monoHeader.trim())) return undefined;
  const own = ownMonoClockId();
  if (own === undefined || typeof clockHeader !== "string" || clockHeader.trim() !== own) return undefined;
  const perf = performance.now();
  const now = process.hrtime.bigint();
  const sent = BigInt(monoHeader.trim());
  if (sent > now) return undefined;
  return perf - Number(now - sent) / 1e6;
}

function sentOf(sentHeader: string | string[] | undefined, monoHeader: string | string[] | undefined, clockHeader: string | string[] | undefined): number | undefined {
  return sentMonoOf(monoHeader, clockHeader) ?? sentAtOf(sentHeader);
}

export function hookArrival(sentHeader: string | string[] | undefined, arrivedAt: number, monoHeader?: string | string[] | undefined, clockHeader?: string | string[] | undefined): number {
  const sent = sentOf(sentHeader, monoHeader, clockHeader);
  return sent === undefined ? arrivedAt : Math.min(arrivedAt, sent);
}

export const HOOK_REPLY_MARGIN_MS = DEFAULT_HOOK_TIMEOUT_MS - DEFAULT_HOST_DEADLINE_MS;

export const HOOK_REPLY_MARGIN_FLOOR_MS = 1;

export function hookReplyMargin(timeoutMs: number): number {
  return Math.max(HOOK_REPLY_MARGIN_FLOOR_MS, Math.min(HOOK_REPLY_MARGIN_MS, (timeoutMs * HOOK_REPLY_MARGIN_MS) / DEFAULT_HOOK_TIMEOUT_MS));
}

export function hookTimeoutOf(header: string | string[] | undefined): number | undefined {
  if (typeof header !== "string" || !/^\d{1,6}$/.test(header.trim())) return undefined;
  const ms = Number(header.trim());
  return ms >= 1 && ms <= MAX_HOOK_TIMEOUT_MS ? ms : undefined;
}

export function hookArrivalOf(headers: Readonly<Record<string, string | string[] | undefined>>, routeAt: number, freeAt?: number, lastFreeAt?: number): HostHookArrival {
  const finite = (t: number | undefined): t is number => typeof t === "number" && Number.isFinite(t);
  const mono = sentMonoOf(headers[HOOK_SENT_MONO_HEADER], headers[HOOK_MONO_CLOCK_HEADER]);
  const wall = mono !== undefined ? undefined : sentAtOf(headers[HOOK_SENT_AT_HEADER], !finite(lastFreeAt));
  const free = finite(freeAt) ? freeAt : Number.POSITIVE_INFINITY;
  const arrivedAt = mono !== undefined
    ? Math.min(routeAt, mono)
    : wall !== undefined
      ? Math.min(routeAt, wall, finite(lastFreeAt) ? lastFreeAt : free)
      : Math.min(routeAt, free);
  const timeout = hookTimeoutOf(headers[HOOK_TIMEOUT_HEADER]);
  return timeout === undefined ? { arrivedAt } : { arrivedAt, replyBy: arrivedAt + timeout - hookReplyMargin(timeout) };
}

export function hookReadBy(arrival: HostHookArrival, deadlineMs?: number): number {
  const deadline = hostDeadlineMs(deadlineMs);
  const own = deadline === Number.POSITIVE_INFINITY ? (arrival.replyBy === undefined ? arrival.arrivedAt + DEFAULT_HOST_DEADLINE_MS : Number.POSITIVE_INFINITY) : arrival.arrivedAt + deadline;
  return Math.min(arrival.replyBy ?? Number.POSITIVE_INFINITY, own);
}

function statedDeadlineMs(hook: HostHookHandler): number | undefined {
  try {
    const d: unknown = hook.deadlineMs;
    return typeof d === "number" ? d : undefined;
  } catch {
    return undefined;
  }
}

const BODY_LATE: unique symbol = Symbol("body-late");

function readBody(req: IncomingMessage, maxBytes: number, by: number): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (err: unknown, body?: Buffer): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("close", onClose);
      if (body !== undefined) resolve(body);
      else reject(err);
    };
    const onData = (c: Buffer): void => {
      size += c.length;
      if (size > maxBytes) settle(new ServiceError(413, `body exceeds ${maxBytes} bytes`));
      else chunks.push(c);
    };
    const onEnd = (): void => settle(undefined, Buffer.concat(chunks));
    const onError = (e: unknown): void => settle(e);
    const onClose = (): void => settle(new Error("the request closed before its body ended"));
    if (Number.isFinite(by)) timer = setTimeout(() => settle(BODY_LATE), Math.max(1, Math.min(by - performance.now(), MAX_TIMER_MS)));
    req.on("data", onData);
    req.once("end", onEnd);
    req.once("error", onError);
    req.once("close", onClose);
  });
}

export async function readHookBody(req: IncomingMessage, maxBytes: number, by: number): Promise<Buffer | undefined> {
  try {
    return await readBody(req, maxBytes, by);
  } catch {
    return undefined;
  }
}

const unreported = new WeakMap<object, Set<() => void>>();

function untilClosed(conn: import("node:net").Socket, gone: () => void): () => void {
  let left = unreported.get(conn);
  if (left === undefined) {
    const each = new Set<() => void>();
    left = each;
    unreported.set(conn, each);
    conn.once("close", () => {
      unreported.delete(conn);
      for (const g of [...each]) g();
    });
  }
  const mine = left;
  mine.add(gone);
  return () => mine.delete(gone);
}

export function sendHookReply(res: ServerResponse, text: string, report: (finished: boolean) => void): void {
  let reported = false;
  let release = (): void => undefined;
  const once = (finished: boolean): void => {
    if (reported) return;
    reported = true;
    release();
    try {
      report(finished);
    } catch {
    }
  };
  const conn = res.req.socket;
  if (res.destroyed || conn.destroyed) {
    once(false);
    return;
  }
  const head = { "content-type": "application/json", "content-length": String(Buffer.byteLength(text, "utf8")) };
  if (res.req.method === "HEAD") {
    res.writeHead(200, head);
    res.end();
    once(false);
    return;
  }
  release = untilClosed(conn, () => once(false));
  res.once("close", () => once(false));
  res.writeHead(200, head);
  res.write(text, "utf8", (err?: unknown) => once(err === undefined || err === null));
  res.end();
}

export const HOOK_HEARTBEAT_MS = 25;

export class LoopHeartbeat {
  private free: number;
  private readonly accepted = new WeakMap<object, { readonly floor: number; readonly free: number }>();
  private readonly busy = new Map<object, number>();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(intervalMs: number = HOOK_HEARTBEAT_MS) {
    const every = Number.isFinite(intervalMs) && intervalMs >= 1 && intervalMs <= MAX_TIMER_MS ? intervalMs : HOOK_HEARTBEAT_MS;
    this.free = noteHeartbeatOffset();
    this.timer = setInterval(() => {
      const ticked = noteHeartbeatOffset();
      setImmediate(() => {
        if (ticked > this.free) this.free = ticked;
      });
    }, every);
    this.timer.unref();
  }

  lastFree(): number {
    return this.free;
  }

  connected(socket: object): void {
    const at = this.floor();
    this.accepted.set(socket, { floor: at, free: this.free });
    this.busy.set(socket, at);
    setImmediate(() => setImmediate(() => {
      if (this.accepted.delete(socket)) this.busy.delete(socket);
    }));
  }

  private floor(): number {
    let at = this.free;
    for (const t of this.busy.values()) if (t < at) at = t;
    return at;
  }

  finished(socket: object | null | undefined): void {
    if (typeof socket === "object" && socket !== null) this.busy.delete(socket);
  }

  freeFor(socket: object | null | undefined): number {
    return this.timesFor(socket).floor;
  }

  timesFor(socket: object | null | undefined): { readonly floor: number; readonly free: number } {
    if (typeof socket === "object" && socket !== null) {
      const atAccept = this.accepted.get(socket);
      if (atAccept !== undefined) {
        this.accepted.delete(socket);
        return atAccept;
      }
      const at = this.floor();
      this.busy.set(socket, at);
      return { floor: at, free: this.free };
    }
    return { floor: this.floor(), free: this.free };
  }

  stop(): void {
    clearInterval(this.timer);
  }
}

export interface HostHookHandler {
  handle(payload: unknown, arrival?: HostHookArrival): Promise<HostHookReply<string> | undefined>;
  readonly deadlineMs?: number | undefined;
  flushed?(reply: HostHookReply<string>): void;
  unflushed?(reply: HostHookReply<string>): void;
}

export interface HttpServiceOptions {
  readonly host?: string;
  readonly port?: number;
  readonly maxBodyBytes?: number;
  readonly allowedHosts?: readonly string[];
  readonly socketPath?: string;
  readonly hook?: HostHookHandler;
  readonly stop?: (again: boolean) => void;
}

export interface HttpService {
  readonly server: Server;
  readonly host: string;
  readonly port: number;
  readonly socketPath?: string;
  close(): Promise<void>;
  endConnections(): void;
}

async function readJson(req: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > maxBytes) throw new ServiceError(413, `body exceeds ${maxBytes} bytes`);
    chunks.push(c as Buffer);
  }
  return parseJsonBody(Buffer.concat(chunks));
}

function parseJsonBody(body: Buffer): Record<string, unknown> {
  const text = body.toString("utf8");
  if (text.trim() === "") return {};
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  } catch {
    throw new ServiceError(400, "body is not JSON");
  }
}

const RECALL_PARAMETERS: ReadonlySet<string> = new Set(["q", "k", "asOfEpoch", "text", "recipe", "levers", "workstream", "session"]);

function parseJsonText(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ServiceError(400, `${what} is not JSON`);
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body) + "\n";
  res.writeHead(status, { "content-type": "application/json" });
  res.end(text);
}

function noContent(res: ServerResponse): void {
  res.writeHead(204);
  res.end();
}

const LOOPBACK_V4 = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;

export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === "localhost" || h === "::1" || h === "[::1]" || LOOPBACK_V4.test(h);
}

const BROWSER_HEADERS = ["origin", "sec-fetch-site", "sec-fetch-dest", "sec-fetch-user"] as const;

export function requestRefusal(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  allowedHostHeaders: ReadonlySet<string> | undefined,
): "browser-origin" | "host" | undefined {
  for (const h of BROWSER_HEADERS) if (headers[h] !== undefined) return "browser-origin";
  if (allowedHostHeaders === undefined) return undefined;
  const host = headers["host"];
  if (typeof host !== "string" || !allowedHostHeaders.has(host.trim().toLowerCase())) return "host";
  return undefined;
}

export function loopbackHostHeaders(bindHost: string, port: number, extra: readonly string[] = []): Set<string> {
  const names = new Set(["127.0.0.1", "localhost", "[::1]"]);
  const b = bindHost.trim().toLowerCase();
  if (LOOPBACK_V4.test(b)) names.add(b);
  const out = new Set<string>();
  for (const n of names) {
    out.add(`${n}:${port}`);
    if (port === 80) out.add(n);
  }
  for (const e of extra) out.add(e.trim().toLowerCase());
  return out;
}

function socketDirProblem(path: string): string | undefined {
  if (!isAbsolute(path)) return "socketPath must be absolute";
  let st;
  try {
    st = statSync(dirname(path));
  } catch {
    return "socketPath directory does not exist";
  }
  if (!st.isDirectory()) return "socketPath directory is not a directory";
  if ((st.mode & 0o077) !== 0) return "socketPath directory must be closed to group and others (mode 0700 or tighter)";
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) return "socketPath directory must be owned by this user";
  return undefined;
}

async function clearStaleSocket(path: string): Promise<void> {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return;
  }
  if (!st.isSocket()) throw new Error("socketPath exists and is not a socket");
  const live = await new Promise<boolean>((resolve) => {
    const s = connect({ path });
    s.once("connect", () => { s.destroy(); resolve(true); });
    s.once("error", () => resolve(false));
  });
  if (live) throw new Error("socketPath is in use by a running service");
  unlinkSync(path);
}

export function listenOnSocket(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      let there = false;
      try {
        there = lstatSync(path).isSocket();
      } catch {
      }
      if (there) return resolve();
      server.close();
      reject(new Error("serveHttp: the runtime reported listening and no socket exists at socketPath — it bound another name; look for a stray socket in the directories above"));
    });
  });
}

export async function serveHttp(handlers: ServiceHandlers, opts: HttpServiceOptions = {}): Promise<HttpService> {
  const host = opts.host ?? "127.0.0.1";
  const maxBody = Number.isFinite(opts.maxBodyBytes) && (opts.maxBodyBytes as number) > 0 ? (opts.maxBodyBytes as number) : 1_048_576;
  const socketPath = opts.socketPath;
  if (socketPath !== undefined) {
    const problem = socketPathProblem(socketPath) ?? socketDirProblem(socketPath);
    if (problem !== undefined) throw new Error(`serveHttp: ${problem}`);
    await clearStaleSocket(socketPath);
  } else if (!isLoopbackHost(host) && (opts.allowedHosts === undefined || opts.allowedHosts.length === 0)) {
    throw new Error("serveHttp: a non-loopback host needs allowedHosts — the Host header check cannot be derived for it");
  }
  let allowed: ReadonlySet<string> | "socket" | "pending" = "pending";
  const heartbeat = opts.hook !== undefined ? new LoopHeartbeat() : undefined;

  const server = createServer(async (req, res) => {
    const arrivedAt = performance.now();
    const free = heartbeat?.timesFor(req.socket);
    if (heartbeat !== undefined) {
      const sock = req.socket;
      const done = (): void => heartbeat.finished(sock);
      res.once("finish", done);
      res.once("close", done);
    }
    if (allowed === "pending" || requestRefusal(req.headers, allowed === "socket" ? undefined : allowed) !== undefined) {
      res.writeHead(403, { "content-type": "application/json", connection: "close" });
      res.end('{"error":"forbidden"}\n');
      return;
    }
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const method = req.method ?? "GET";
      if (!(method === "POST" && url.pathname === "/hook")) heartbeat?.finished(req.socket);
      if (method === "GET" && url.pathname === "/health") return json(res, 200, handlers.health());
      if (method === "GET" && url.pathname === "/recall") {
        const ignored = [...new Set(url.searchParams.keys())].filter((name) => !RECALL_PARAMETERS.has(name)).slice(0, 20).map((name) => name.slice(0, 100));
        const kRaw = url.searchParams.get("k");
        const asOfRaw = url.searchParams.get("asOfEpoch");
        const text = parseRecallTextFlag(url.searchParams.getAll("text")), leversRaw = url.searchParams.get("levers");
        const given = Object.fromEntries(["recipe", "workstream", "session"].flatMap((name) => { const its = url.searchParams.get(name); return its === null ? [] : [[name, its]]; }));
        const reply = await handlers.recall({
          q: url.searchParams.get("q") ?? "",
          ...(kRaw !== null ? { k: Number(kRaw) } : {}),
          ...(asOfRaw !== null ? { asOfEpoch: Number(asOfRaw) } : {}),
          ...(text !== undefined ? { text } : {}),
          ...given,
          ...(leversRaw !== null ? { levers: parseJsonText(leversRaw, "levers") } : {}),
        });
        return json(res, 200, ignored.length > 0 ? { ...reply, ignored } : reply);
      }
      if (method === "GET" && url.pathname === "/recipe") {
        const session = url.searchParams.get("session");
        return json(res, 200, await handlers.recipe(session !== null ? { session } : {}));
      }
      if (method === "POST" && url.pathname === "/recipe") return json(res, 200, await handlers.choose(await readJson(req, maxBody)));
      if (method === "POST" && url.pathname === "/stop" && opts.stop !== undefined && opts.socketPath !== undefined) {
        const stop = opts.stop, again = url.searchParams.get("again") === "1";
        res.once("close", () => stop(again));
        return json(res, 202, { stopping: true });
      }
      if (method === "POST" && url.pathname === "/hook" && opts.hook !== undefined) {
        const hook = opts.hook;
        const arrival = hookArrivalOf(req.headers, arrivedAt, free?.floor, free?.free);
        let payload: Record<string, unknown>;
        try {
          payload = parseJsonBody(await readBody(req, maxBody, hookReadBy(arrival, statedDeadlineMs(hook))));
        } catch (e) {
          if (e === BODY_LATE) {
            res.writeHead(204, { connection: "close" });
            res.end();
            return;
          }
          return noContent(res);
        }
        let reply: HostHookReply<string> | undefined;
        let reportsFlush = false;
        try {
          reportsFlush = typeof hook.flushed === "function";
          reply = await hook.handle(payload, reportsFlush ? { ...arrival, reportsFlush: true } : arrival);
        } catch {
          reply = undefined;
        }
        if (reply === undefined) return noContent(res);
        const sent = reply;
        const report = (finished: boolean): void => {
          if (!reportsFlush) return;
          try {
            if (finished) hook.flushed?.(sent);
            else hook.unflushed?.(sent);
          } catch {
          }
        };
        let text: string;
        try {
          text = serializeHostReply(sent);
        } catch {
          report(false);
          return noContent(res);
        }
        sendHookReply(res, text, report);
        return;
      }
      if (method === "POST" && url.pathname === "/inject") {
        const body = await readJson(req, maxBody);
        const r = await handlers.inject({ taskContext: String(body["taskContext"] ?? "") });
        if (r.injected.length === 0) return noContent(res);
        return json(res, 200, r);
      }
      if (method === "POST" && url.pathname === "/preact") {
        const body = await readJson(req, maxBody);
        const name = typeof body["name"] === "string" ? body["name"] : typeof body["tool_name"] === "string" ? body["tool_name"] : "";
        const input = "input" in body ? body["input"] : body["tool_input"];
        const r = await handlers.preact({ name, input });
        if (r === undefined) return noContent(res);
        const fenced = buildInjectionContext(
          r.result.injected
            .filter((m) => /^[^<>=\s]+$/.test(m.cellId))
            .map((m) => ({ cellId: m.cellId, plaintext: m.text, epoch: m.epoch, tier: m.tier, partial: m.partial })),
        );
        if (fenced.prompt === "") return noContent(res);
        return json(res, 200, { ...r, hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: fenced.prompt } });
      }
      if (method === "GET" && url.pathname === "/threads") return json(res, 200, await handlers.threads());
      if (method === "GET" && url.pathname === "/thread") return json(res, 200, await handlers.thread({ slug: url.searchParams.get("slug") ?? "" }));
      if (method === "POST" && url.pathname === "/threads") {
        const body = await readJson(req, maxBody);
        return json(res, 200, await handlers.threads("spec" in body ? { spec: body["spec"] as ScopeSpec } : {}));
      }
      if (method === "POST" && url.pathname === "/thread") {
        const body = await readJson(req, maxBody);
        const slug = typeof body["slug"] === "string" ? body["slug"] : "";
        return json(res, 200, await handlers.thread("spec" in body ? { slug, spec: body["spec"] as ScopeSpec } : { slug }));
      }
      if (method === "POST" && url.pathname === "/census") {
        const body = await readJson(req, maxBody);
        return json(res, 200, await handlers.census(body["spec"] as ScopeSpec));
      }
      json(res, 404, { error: "not found" });
    } catch (e) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (e instanceof ServiceError) return json(res, e.status, { error: e.message });
      json(res, 500, { error: (e as Error).message });
    }
  });

  return new Promise((resolve, rejectListen) => {
    const reject = (e: unknown): void => {
      heartbeat?.stop();
      rejectListen(e);
    };
    server.once("close", () => heartbeat?.stop());
    if (heartbeat !== undefined) {
      server.on("connection", (socket: import("node:net").Socket) => {
        heartbeat.connected(socket);
        socket.once("close", () => heartbeat.finished(socket));
      });
    }
    const onListening = (): void => {
      let port = 0;
      if (socketPath !== undefined) {
        try {
          chmodSync(socketPath, 0o600);
        } catch {
        }
        allowed = "socket";
      } else {
        const addr = server.address();
        port = typeof addr === "object" && addr !== null ? addr.port : (opts.port ?? 0);
        allowed = loopbackHostHeaders(host, port, opts.allowedHosts ?? []);
      }
      resolve({
        server,
        host: socketPath !== undefined ? "" : host,
        port,
        ...(socketPath !== undefined ? { socketPath } : {}),
        close: () => new Promise<void>((done, fail) => server.close((err) => (err ? fail(err) : done()))),
        endConnections: () => server.closeAllConnections(),
      });
    };
    if (socketPath !== undefined) {
      listenOnSocket(server, socketPath).then(onListening, reject);
    } else {
      server.once("error", reject);
      server.listen(opts.port ?? 0, host, () => {
        server.off("error", reject);
        onListening();
      });
    }
  });
}
