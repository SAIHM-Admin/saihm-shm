import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readlinkSync, readSync, rmSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { checkEntitlement, EntitlementError, type CheckEntitlementOptions, type Entitlement, type SubscriptionSource } from "../entitlement/entitlement.js";
import { MarkdownDirPort, markdownSelection, selectedFileMeta } from "../adapter/markdown_dir_port.js";
import type { MemoriesSettings, MemoriesState } from "./memories_settings.js";
import { ErasedByAnyone } from "../erasure/erased_here.js";
import { MADE_FROM_FILE, MadeFrom } from "../service/made_from.js";
import { LOOK_AT_START_MS, LOOK_EVERY_MS, OwnMemories, SourcesAlone, promptsWithMemories, recallsWithMemories, type LooksAtSaihm, type OwnMemoriesOptions } from "./memories.js";
import { readAhead } from "../retrieval/inside.js";
import type { Scope } from "../retrieval/scope.js";
import type { LifecycleStamp } from "../retrieval/thread_lifecycle.js";
import { LocalMiniLmEmbedder } from "../embed/local_minilm.js";
import { chooseModelCacheDir } from "../embed/transformers_runtime.js";
import type { Embedder, EmbedResult } from "../embed/types.js";
import { promptCues } from "../inject/prompt_cues.js";
import { HostHookAdapter, type HostIgnoredInput, type HostTurnRecord } from "../host/adapter.js";
import { TranscriptCompactionCounter, type CompactCountOf } from "../host/compaction.js";
import { TranscriptConversation, type ConversationOf } from "../host/conversation.js";
import { routeHostHooks } from "../host/session_brief.js";
import { sessionsUnder, type SessionAdmission, type SessionRef } from "../host/sessions.js";
import { PRODUCTION_PROFILE, productionSessionOptions } from "../profile/production.js";
import { NOT_NOTES, isCorrection, noteStarts, startNotes } from "../host/corrections.js";
import { SessionRecipes } from "../service/session_recipes.js";
import { ofWorkstream, pathOf, together } from "../service/by_recipe.js";
import { CrossEncoderReranker } from "../rerank/cross_encoder.js";
import type { Reranker } from "../rerank/types.js";
import { McpSaihmClient } from "../saihm_client/mcp_client.js";
import { connectSaihmStdio, type SaihmStdioOptions } from "../saihm_client/stdio_connection.js";
import { NoSaihmIdentityError } from "../saihm_client/types.js";
import { ServiceHandlers, type RecallRequest, type RecallResponse, type ServiceHealth, type ServiceOptions } from "../service/handlers.js";
import { serveHttp, type HostHookHandler, type HttpService } from "../service/http.js";
import { halfInNpx, inNpx } from "../host/in_npx.js";
import { FOR_A_SESSION, SETTLED_MS, STOPPED, lift, noTry, stoppedByHand } from "../host/start_service.js";
import { ResidentSession } from "../service/resident.js";
import { openMemorySession, type MemorySession } from "../session/memory_session.js";
import { EncryptedIndexStore } from "../store/encrypted_store.js";
import { StoreLockedError } from "../store/writer_lock.js";
import { CONFIG_RESET, configNow, describePromptInEffect, promptRoomNote, promptSettingsInEffect, readConfigFile, worksAlike, type PromptInEffect, type ShmConfig } from "./config.js";
import {
  START_FREE, STORE_KEY_BYTES, claudeConfigDirProblem, claudeFolderProblem, claudeFolderUnresolved, claudeProjectDir, claudeProjectDirs, homePaths, nodeVersionProblem, packageRoot, readStoreKey, packageVersion, pathFact, printable, printableLine, shellWord, shmHome, storeKeyProblem,
} from "./home.js";
import { probeService } from "./status.js";

export interface SaihmConnectionExit {
  readonly reason: string;
  readonly expected: boolean;
}

export interface SaihmConnection {
  callTool(name: string, args: Readonly<Record<string, unknown>>): Promise<unknown>;
  close(): Promise<void>;
  readonly exited?: Promise<SaihmConnectionExit>;
  kill?(): void;
}

export interface ConnectOptions {
  readonly signal?: AbortSignal;
  readonly onSpawn?: (control: { kill(): void }) => void;
}

export interface OpenSessionOptions {
  readonly signal?: AbortSignal;
  readonly entitlement?: SubscriptionSource;
}

export class BuildStoppedError extends Error {
  constructor() {
    super("the session build was stopped");
    this.name = "BuildStoppedError";
  }
}

export interface StartServiceOptions {
  readonly socketPath: string;
  readonly openSession: (conn: SaihmConnection, o?: OpenSessionOptions) => Promise<MemorySession>;
  readonly hook?: HostHookHandler;
  readonly hookFor?: (resident: ResidentSession) => HostHookHandler;
  readonly hookInputs?: () => HookInputRecord;
  readonly memories?: MemoriesBeside;
  readonly onClose?: () => Promise<void>;
  readonly onUse?: (health: boolean) => void;
  readonly onStopAsked?: (again: boolean) => void;
  readonly itself?: boolean;
  readonly freshness?: () => string | number;
  readonly warm?: (resident: ResidentSession) => Promise<unknown>;
  readonly onWarm?: (event: WarmEvent) => void;
  readonly warmNoticeMs?: number;
  readonly onAccountWait?: () => void;
  readonly onIndexWait?: () => void;
  readonly waitNoticeMs?: number;
  readonly signal?: AbortSignal;
  readonly buildSignal?: AbortSignal;
  readonly build?: string;
  readonly service?: ServiceOptions;
  readonly entitlement?: CheckEntitlementOptions;
  readonly stopGraceMs?: number;
  readonly onStopGrace?: (graceMs: number, ended: number | undefined, failure?: StopGraceFailure) => void;
  readonly graceTimer?: GraceTimer;
}

export interface StopGraceFailure {
  readonly error: unknown;
}

export type GraceTimer = (fire: () => void, ms: number) => () => void;

const unrefTimer: GraceTimer = (fire, ms) => {
  const t = setTimeout(fire, ms);
  t.unref();
  return () => clearTimeout(t);
};

const MAX_TIMER_MS = 2 ** 31 - 1;

function graceOf(ms: number | undefined): number | undefined {
  return typeof ms === "number" && ms >= 0 ? Math.min(ms, MAX_TIMER_MS) : undefined;
}

function connectionCount(server: HttpService["server"]): Promise<number | undefined> {
  return new Promise((resolve) => {
    try {
      server.getConnections((err, n) => resolve(err === null && Number.isSafeInteger(n) && n >= 0 ? n : undefined));
    } catch {
      resolve(undefined);
    }
  });
}

export type WarmEvent =
  | { readonly kind: "slow"; readonly ms: number }
  | { readonly kind: "failed"; readonly reason: string };

export const WAIT_NOTICE_MS = 10_000;

async function toldIfSlow<T>(work: Promise<T>, tell: (() => void) | undefined, ms: number = WAIT_NOTICE_MS): Promise<T> {
  const timer = setTimeout(() => {
    try {
      tell?.();
    } catch {
    }
  }, ms);
  timer.unref?.();
  return work.finally(() => clearTimeout(timer));
}

export const WARM_NOTICE_MS = 10_000;

export class StartAbortedError extends Error {
  constructor() {
    super("the start was stopped");
    this.name = "StartAbortedError";
  }
}

export interface HookInputRecord {
  readonly inputs: number;
  readonly byOutcome: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly last?: { readonly at: string; readonly eventName: string; readonly outcome: string; readonly reason?: string };
  readonly unlooked?: number;
}

export class HookInputTally {
  private inputs = 0;
  private readonly by = new Map<string, Map<string, number>>();
  private last: HookInputRecord["last"];
  private unlooked = 0;

  constructor(private readonly now: () => number = Date.now) {}

  add(r: Pick<HostTurnRecord, "eventName" | "outcome" | "reason" | "unlooked"> | HostIgnoredInput): void {
    this.inputs += 1;
    if ("unlooked" in r && r.unlooked === true) this.unlooked += 1;
    const reason = r.reason ?? "-";
    const per = this.by.get(r.outcome) ?? new Map<string, number>();
    per.set(reason, (per.get(reason) ?? 0) + 1);
    this.by.set(r.outcome, per);
    this.last = { at: new Date(this.now()).toISOString(), eventName: r.eventName, outcome: r.outcome, ...(r.reason !== undefined ? { reason: r.reason } : {}) };
  }

  snapshot(): HookInputRecord {
    const byOutcome = Object.fromEntries([...this.by].map(([o, per]) => [o, Object.fromEntries(per)]));
    return { inputs: this.inputs, byOutcome, ...(this.last !== undefined ? { last: this.last } : {}), ...(this.unlooked > 0 ? { unlooked: this.unlooked } : {}) };
  }
}

export type TieredHealth = ServiceHealth & { readonly tier: string; readonly version: string; readonly itself?: true; readonly hookInputs?: HookInputRecord; readonly memories?: MemoriesState };

export interface RunningService {
  readonly socketPath: string;
  readonly tier: string;
  health(): TieredHealth;
  close(): Promise<void>;
  endConnections(): void;
}

export interface MemoriesBeside {
  readonly state: () => MemoriesState | undefined;
  readonly recall: (req: RecallRequest, notes: RecallResponse) => Promise<RecallResponse>;
}

class TierReportingHandlers extends ServiceHandlers {
  private readonly version = packageVersion(packageRoot());
  constructor(
    resident: ResidentSession,
    opts: ServiceOptions,
    private readonly tier: string,
    private readonly hookInputs?: () => HookInputRecord,
    private readonly itself = false,
    private readonly memories?: MemoriesBeside,
  ) {
    super(resident, opts);
  }

  override async recall(req: RecallRequest): Promise<RecallResponse> {
    const notes = await super.recall(req);
    return this.memories === undefined ? notes : this.memories.recall(req, notes);
  }

  override health(): TieredHealth {
    const memories = this.memories?.state();
    return { ...super.health(), tier: this.tier, version: this.version, ...(this.itself ? { itself: true as const } : {}), ...(this.hookInputs !== undefined ? { hookInputs: this.hookInputs() } : {}), ...(memories !== undefined ? { memories } : {}) };
  }
}

async function closeAll(steps: readonly (() => Promise<void>)[]): Promise<void> {
  let failed = false;
  let first: unknown;
  for (const step of steps) {
    try {
      await step();
    } catch (e) {
      if (!failed) {
        failed = true;
        first = e;
      }
    }
  }
  if (failed) throw first;
}

const confirmedSource = (e: Entitlement): SubscriptionSource => ({ status: async () => e.status ?? { tier: e.tier } });

export async function startService(conn: SaihmConnection, opts: StartServiceOptions): Promise<RunningService> {
  let resident: ResidentSession | undefined;
  try {
    const client = new McpSaihmClient({ endpoint: "shm-serve", tenantId: "local", callTool: (name, args) => conn.callTool(name, args) });
    const entitlement = await toldIfSlow(checkEntitlement(client, opts.entitlement ?? {}), opts.onAccountWait, opts.waitNoticeMs);
    let confirmed: SubscriptionSource | undefined = confirmedSource(entitlement);
    const buildSignal = opts.buildSignal;
    const r = new ResidentSession({
      open: (stop) => {
        const first = confirmed !== undefined;
        const signal = first ? buildSignal : buildSignal !== undefined ? AbortSignal.any([buildSignal, stop]) : stop;
        const o: OpenSessionOptions = { ...(signal !== undefined ? { signal } : {}), ...(confirmed !== undefined ? { entitlement: confirmed } : {}) };
        confirmed = undefined;
        return opts.openSession(conn, o);
      },
      ...(opts.freshness !== undefined ? { freshness: opts.freshness } : {}),
      ...(opts.build !== undefined ? { build: opts.build } : {}),
    });
    resident = r;
    await toldIfSlow(r.start(), opts.onIndexWait, opts.waitNoticeMs);
    if (opts.signal?.aborted === true) throw new StartAbortedError();
    if (opts.warm !== undefined) await warmUp(opts.warm, r, opts);
    const hook = opts.hookFor !== undefined ? opts.hookFor(r) : opts.hook;
    const handlers = new TierReportingHandlers(r, opts.service ?? {}, entitlement.tier, opts.hookInputs, opts.itself, opts.memories);
    const http = await serveHttp(handlers, { socketPath: opts.socketPath, ...(hook !== undefined ? { hook } : {}), ...(opts.onStopAsked !== undefined ? { stop: opts.onStopAsked } : {}) });
    http.server.on("request", (req) => opts.onUse?.(req.url === "/health"));
    const endConnections = (): void => http.endConnections();
    const grace = graceOf(opts.stopGraceMs);
    const endAfterGrace = async (ms: number): Promise<void> => {
      const before = connectionCount(http.server);
      let failure: StopGraceFailure | undefined;
      try {
        endConnections();
      } catch (e) {
        failure = { error: e };
      }
      const after = connectionCount(http.server);
      const [b, a] = await Promise.all([before, after]);
      try {
        opts.onStopGrace?.(ms, b !== undefined && a !== undefined && b >= a ? b - a : undefined, failure);
      } catch {
      }
    };
    const closeListener = async (): Promise<void> => {
      const closed = http.close();
      if (grace === undefined) return closed;
      let told: Promise<void> | undefined;
      const cancel = (opts.graceTimer ?? unrefTimer)(() => {
        told ??= endAfterGrace(grace);
      }, grace);
      try {
        await closed;
      } finally {
        cancel();
      }
      await told;
    };
    let closing: Promise<void> | undefined;
    return {
      socketPath: opts.socketPath,
      tier: entitlement.tier,
      health: () => handlers.health(),
      close: () => (closing ??= closeAll([closeListener, () => opts.onClose?.() ?? Promise.resolve(), () => r.close(), () => conn.close()])),
      endConnections,
    };
  } catch (e) {
    const opened = resident;
    await closeAll([() => opts.onClose?.() ?? Promise.resolve(), ...(opened !== undefined ? [() => opened.close()] : []), () => conn.close()]).catch(() => undefined);
    throw e;
  }
}

async function warmUp(
  warm: (resident: ResidentSession) => Promise<unknown>,
  r: ResidentSession,
  opts: Pick<StartServiceOptions, "onWarm" | "warmNoticeMs" | "signal">,
): Promise<void> {
  let done = false;
  const report = (e: WarmEvent): void => {
    if (done) return;
    try {
      opts.onWarm?.(e);
    } catch {
    }
  };
  const signal = opts.signal;
  const t0 = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted === true) {
        reject(new StartAbortedError());
        return;
      }
      onAbort = () => reject(new StartAbortedError());
      signal?.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => report({ kind: "slow", ms: Math.round(performance.now() - t0) }), opts.warmNoticeMs ?? WARM_NOTICE_MS);
      Promise.resolve()
        .then(() => warm(r))
        .then(
          () => resolve(),
          (e: unknown) => {
            report({ kind: "failed", reason: e instanceof Error ? e.message : String(e) });
            resolve();
          },
        );
    });
  } finally {
    done = true;
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
  }
}

export function transcriptDirOf(claudeDir: string, projectReal: string): string {
  return claudeProjectDir(claudeDir, projectReal);
}

export const GUIDANCE_MAX_ITEMS = 2;

export function guidanceScope(port: { stampOf(cellId: string): LifecycleStamp; typeOf(cellId: string): string | undefined }): Scope {
  return { name: "standing-guidance", admits: (id) => isCorrection(port.typeOf(id), port.stampOf(id).kind) };
}

export const NOTES_EXCLUDE: readonly string[] = NOT_NOTES;

const WARM_QUERY = "warm the ranking models";

export function notesFreshness(dir: string, exclude: readonly string[] = NOTES_EXCLUDE): string {
  return new MarkdownDirPort({ dir, exclude }).freshness();
}

export const FRESHNESS_REUSE_MS = 2000;

export function reuseFor<T>(read: () => T, ms: number, now: () => number = () => performance.now()): () => T {
  const span = Number.isFinite(ms) && ms > 0 ? ms : 0;
  let at = Number.NEGATIVE_INFINITY;
  let last: T | undefined;
  return () => {
    const t = now();
    if (t >= at && t - at < span) return last as T;
    const value = read();
    at = t;
    last = value;
    return value;
  };
}

export const SAIHM_ENV_REMOVED: readonly string[] = Object.freeze(["SAIHM_EVENTS"]);

export function saihmClientEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const name of SAIHM_ENV_REMOVED) delete env[name];
  return env;
}

export const HOOK_REBUILD_WAIT_MS = 800;

async function untilStopped<T>(answer: Promise<T>, signal: AbortSignal | undefined): Promise<T | undefined> {
  if (signal === undefined) return answer;
  let stop!: () => void;
  const stopped = new Promise<undefined>((resolve) => (stop = () => resolve(undefined)));
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  return Promise.race([answer, stopped]).finally(() => signal.removeEventListener("abort", stop));
}

export function stoppableEmbedder(inner: Embedder, signal: AbortSignal): Embedder {
  return {
    get modelId(): string {
      return inner.modelId;
    },
    get dim(): number {
      return inner.dim;
    },
    async embed(texts: readonly string[]): Promise<EmbedResult> {
      if (signal.aborted) throw new BuildStoppedError();
      if (texts.length === 0) return inner.embed(texts);
      let onAbort: (() => void) | undefined;
      const stopped = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new BuildStoppedError());
        signal.addEventListener("abort", onAbort, { once: true });
      });
      stopped.catch(() => undefined);
      try {
        const vectors: Float32Array[] = [];
        let modelId = inner.modelId;
        let dim = inner.dim;
        for (const text of texts) {
          await new Promise<void>((r) => setImmediate(r));
          if (signal.aborted) throw new BuildStoppedError();
          const one = await Promise.race([inner.embed([text]), stopped]);
          const v = one.vectors[0];
          if (one.vectors.length !== 1 || v === undefined) throw new Error(`the embedder returned ${one.vectors.length} vectors for one text (fail-closed)`);
          vectors.push(v);
          modelId = one.modelId;
          dim = one.dim;
        }
        return { vectors, modelId, dim };
      } finally {
        if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
      }
    },
  };
}

export interface ServeWiringInput {
  readonly config: ShmConfig;
  readonly home: string;
  readonly key: Uint8Array;
  readonly clientVersion: string;
  readonly freshnessReuseMs?: number;
  readonly embedder?: Embedder;
  readonly reranker?: Reranker;
  readonly saihmEnv?: NodeJS.ProcessEnv;
  readonly saihmTimeouts?: Pick<SaihmStdioOptions, "timeoutMs" | "startTimeoutMs" | "closeGraceMs">;
  readonly onUnreadable?: (names: readonly string[]) => void;
  readonly onRecipeError?: (err: unknown) => void;
  readonly onRecordError?: (err: unknown) => void;
  readonly projects?: () => readonly string[];
  readonly memories?: () => MemoriesSettings | undefined;
  readonly ownMemories?: Omit<OwnMemoriesOptions, "env" | "open" | "onList" | "listWanted" | "now"> & { readonly lookEveryMs?: number };
}

export interface ServeWiring {
  readonly connect: (o?: ConnectOptions) => Promise<SaihmConnection>;
  readonly openSession: (conn: SaihmConnection, o?: OpenSessionOptions) => Promise<MemorySession>;
  readonly hookFor: (resident: ResidentSession) => HostHookHandler;
  readonly hookInputs?: () => HookInputRecord;
  readonly transcriptDirs: readonly string[];
  readonly compactCountOf: CompactCountOf;
  readonly freshness: () => string;
  readonly warm: (resident: ResidentSession) => Promise<unknown>;
  readonly service: ServiceOptions;
  readonly guidance: boolean;
  readonly prompt: PromptInEffect;
  readonly memories?: MemoriesBeside;
  readonly close: () => Promise<void>;
}

interface ServedFolder {
  readonly admit: SessionAdmission;
  readonly counter: TranscriptCompactionCounter;
  readonly conversation: TranscriptConversation;
}

const HOST_WRITES = new Set<string>();

const servedFolder = (d: string): ServedFolder => ({ admit: sessionsUnder(d), counter: new TranscriptCompactionCounter({ root: d }), conversation: new TranscriptConversation({ root: d, writes: HOST_WRITES }) });

const FULL_TEXT_TIME_MS = 1_000;
const PROMPT_CUE_TIME_MS = 700;
const MEMORY_CUE_TIME_MS = 300;
const RECORD_WATCH_MS = 2_000;
const MEMORIES_INDEX = "index-saihm";

const MAX_OTHER_FOLDERS = 64;

export function serveWiring(w: ServeWiringInput): ServeWiring {
  const notes = w.config.notes;
  if (notes === null) throw new RangeError("serveWiring: the config names no notes folder");
  const claudeDir = w.config.claudeConfigDir;
  const saihmEnv = w.saihmEnv ?? process.env, made = new MadeFrom({ home: w.home, erased: new ErasedByAnyone({ env: saihmEnv, homeDir: w.ownMemories?.homeDir ?? homedir() }), ...(w.onRecordError !== undefined ? { onError: w.onRecordError } : {}) });
  if (made.damaged) w.onRecordError?.(new Error(`${MADE_FROM_FILE} isn't as SHM wrote it, and was begun anew: a note that was made from a memory, and doesn't say so itself any more, is shown`));
  if (made.notRead !== undefined) w.onRecordError?.(new Error(`${MADE_FROM_FILE} can't be read (${made.notRead}); SHM tries again with each look at the notes: until then a note that was made from a memory, and doesn't say so itself any more, is shown`));
  const port = new MarkdownDirPort({ dir: notes, exclude: NOTES_EXCLUDE, heldBack: made }), look = port.readIndex.bind(port);
  let left = "";
  port.readIndex = async () => {
    const at = Date.now(), index = await look(), { unreadable } = port.stats, its = unreadable.join("\n");
    if (its !== left) w.onUnreadable?.(unreadable);
    left = its;
    void noteStarts(w.home, notes, { at, names: [...startNotes(port.texts()), ...unreadable.map((name) => name.replace(/\.md$/i, ""))] }).catch(() => undefined);
    return index;
  };
  const embedder = w.embedder ?? new LocalMiniLmEmbedder();
  const reranker = w.reranker ?? new CrossEncoderReranker();
  const key = Buffer.from(w.key);
  const indexDir = join(w.home, "index");
  if (w.config.memories === undefined) rmSync(join(w.home, MEMORIES_INDEX), { recursive: true, force: true });
  const cells = w.config.memories === undefined ? undefined : new OwnMemories(w.config.memories, {
    env: saihmEnv,
    ...(w.ownMemories ?? {}),
    ...(w.memories !== undefined ? { now: w.memories } : {}),
    onList: (ids, agentIdHash, asOf) => made.listed(ids, agentIdHash, asOf),
    listWanted: () => made.any,
    open: (its, client, signal) => openMemorySession({
      port: its,
      entitlement: { status: () => untilStopped(client.status(), signal) },
      embedder: signal !== undefined ? stoppableEmbedder(embedder, signal) : embedder,
      store: new EncryptedIndexStore({ dir: join(w.home, MEMORIES_INDEX), keyBytes: key }),
      ...productionSessionOptions({ reranker }),
      erasureFeed: false,
    }),
  });
  const saihm: LooksAtSaihm = cells ?? new SourcesAlone(made);
  const projectDirs = w.config.projects.map((p) => claudeProjectDirs(claudeDir, p));
  const transcriptDirs = projectDirs.map((dirs) => dirs.find((d) => pathFact(d, { follow: true }).kind === "dir") ?? dirs[0]!);
  let projects = w.config.projects;
  let own = new Map(projectDirs.flat().map((d) => [d, servedFolder(d)] as const));
  const lookAgain = (): void => {
    const now = w.projects?.() ?? projects;
    if (now === projects) return;
    projects = now;
    own = new Map(now.flatMap((p) => claudeProjectDirs(claudeDir, p)).map((d) => [d, own.get(d) ?? servedFolder(d)] as const));
  };
  const others = new Map<string, ServedFolder>();
  const servedBy = (ref: SessionRef): ServedFolder | undefined => {
    const folder = ref.transcriptPath === undefined ? undefined : dirname(ref.transcriptPath);
    const named = folder === undefined ? undefined : (own.get(folder) ?? others.get(basename(folder)));
    return named?.admit(ref) === true ? named : [...own.values()].find((served) => served.admit(ref));
  };
  const admitSession: SessionAdmission = (event) => {
    if (event.transcriptPath === undefined) return false;
    lookAgain();
    const folder = dirname(event.transcriptPath);
    if (own.get(folder)?.admit(event) === true) return true;
    if (event.projectDir === undefined) return [...own.values()].some((served) => served.admit(event));
    if (!projects.includes(event.projectDir)) return false;
    const name = basename(folder);
    const served = others.get(name) ?? servedFolder(join(claudeDir, "projects", name));
    if (!served.admit(event)) return false;
    others.delete(name);
    others.set(name, served);
    if (others.size > MAX_OTHER_FOLDERS) others.delete(others.keys().next().value!);
    return true;
  };
  const compactCountOf: CompactCountOf = (transcriptPath, sessionId, agentId) =>
    transcriptPath === undefined || sessionId === undefined ? undefined : servedBy({ sessionId, transcriptPath })?.counter.count(transcriptPath, sessionId, agentId);
  const conversationOf: ConversationOf = (transcriptPath, sessionId, asking) =>
    transcriptPath === undefined || sessionId === undefined ? undefined : servedBy({ sessionId, transcriptPath })?.conversation.now(transcriptPath, sessionId, asking);
  const guidance = w.config.guidance === true;
  const prompt = promptSettingsInEffect(w.config.prompt);
  const hookTally = new HookInputTally();
  let opened = 0, watching: NodeJS.Timeout | undefined;
  const recipes = new SessionRecipes({ file: join(w.home, "recipes.json"), onError: w.onRecipeError ?? (() => undefined) });
  return {
    transcriptDirs,
    compactCountOf,
    guidance,
    prompt,
    freshness: reuseFor(() => {
      saihm.lookAgain(w.ownMemories?.lookEveryMs ?? LOOK_EVERY_MS);
      return port.freshness();
    }, w.freshnessReuseMs ?? FRESHNESS_REUSE_MS),
    service: {
      bodyNow: port.bodyNow, mayShow: port.shown, guidanceScope: guidanceScope(port), relevanceFloor: PRODUCTION_PROFILE.relevanceFloor, preactBudget: { maxItems: GUIDANCE_MAX_ITEMS }, preact: guidance,
      recipes,
      promptsSet: { ...(w.config.prompt?.maxItems !== undefined ? { items: w.config.prompt.maxItems } : {}), ...(w.config.prompt?.maxBytes !== undefined ? { bytes: w.config.prompt.maxBytes } : {}) },
      stampOf: port.stampOf,
      changedAt: port.changedAt,
    },
    ...(cells !== undefined ? { memories: { state: () => cells.state, recall: recallsWithMemories(cells, recipes) } } : {}),
    close: async () => {
      clearInterval(watching);
      await saihm.close();
    },
    warm: async (resident) => {
      let held = made.version();
      watching = setInterval(() => {
        const now = made.version();
        if (now === held) return;
        held = now;
        void resident.use(async () => undefined).catch(() => undefined);
      }, w.ownMemories?.watchMs ?? RECORD_WATCH_MS);
      watching.unref();
      await resident.use((session) => session.answerRetriever.select(WARM_QUERY, { maxK: 1 }));
      await reranker.score(WARM_QUERY, [{ cellId: "warm-1", text: WARM_QUERY }, { cellId: "warm-2", text: "a second passage, so the model scores a pair" }]);
    },
    connect: (o) => {
      const here = inNpx(w.config.saihm.args[1] ?? "", { env: w.saihmEnv ?? process.env });
      return connectSaihmStdio({
        command: here === undefined ? w.config.saihm.command : process.execPath,
        args: here === undefined ? w.config.saihm.args : [here],
        cwd: w.home,
        clientVersion: w.clientVersion,
        env: saihmClientEnv(w.saihmEnv ?? process.env),
        ...(w.saihmTimeouts ?? {}),
        ...(o?.signal !== undefined ? { signal: o.signal } : {}),
        ...(o?.onSpawn !== undefined ? { onSpawn: o.onSpawn } : {}),
      });
    },
    openSession: async (conn, o) => {
      const signal = o?.signal;
      if (signal?.aborted === true) throw new BuildStoppedError();
      const client = new McpSaihmClient({ endpoint: "shm-serve", tenantId: "local", callTool: (name, args) => conn.callTool(name, args) });
      saihm.begin(client);
      const session = await openMemorySession({
        port,
        entitlement: o?.entitlement ?? { status: () => untilStopped(client.status(), signal) },
        embedder: signal !== undefined ? stoppableEmbedder(embedder, signal) : embedder,
        store: new EncryptedIndexStore({ dir: indexDir, keyBytes: key }),
        ...productionSessionOptions({ reranker }),
        stampOf: port.stampOf,
      });
      const its = ++opened;
      void readAhead(port.texts(), () => opened === its && signal?.aborted !== true);
      return session;
    },
    hookFor: (resident) => {
      const notesHook = new HostHookAdapter({
        admitSession,
        compactCountOf,
        conversationOf,
        assemble: async (cue, budget, scope, channel, sessionId) => {
          const levers = channel === "turn" ? recipes.inEffect(sessionId).levers : {};
          const found = await resident.use(
            (session) =>
              session
                .proactiveInjector({ ...(channel === "turn" ? { relevanceFloor: prompt.relevanceFloor, deriveCue: promptCues, cueTimeMs: levers.fullText === true ? FULL_TEXT_TIME_MS : PROMPT_CUE_TIME_MS, levers: pathOf(levers, "prompt") } : { relevanceFloor: PRODUCTION_PROFILE.relevanceFloor }), bodyNow: port.bodyNow })
                .assemble(cue, budget, undefined, scope),
            { rebuildWaitMs: HOOK_REBUILD_WAIT_MS },
          );
          return levers.threads === true ? { ...found, injected: together(found.injected, port.stampOf) } : found;
        },
        notesIn: notes,
        wholeMemory: (cellId) => `read ${join(notes, port.fileOf(cellId) ?? `${cellId}.md`)}`,
        turn: { enabled: prompt.enabled, maxItems: prompt.maxItems, maxBytes: prompt.maxBytes, moreBytes: prompt.moreBytes },
        turnFor: (sessionId) => {
          const { levers, workstream } = recipes.inEffect(sessionId), its = w.config.prompt;
          return {
            ...(levers.items !== undefined && its?.maxItems === undefined ? { maxItems: levers.items } : {}),
            ...(levers.tokens !== undefined && its?.maxBytes === undefined ? { maxBytes: 4 * levers.tokens, moreBytes: 0 } : {}),
            ...(workstream !== undefined ? { scope: { name: `workstream:${workstream}`, admits: (id) => ofWorkstream(port.stampOf(id).thread, workstream) } } : {}),
          };
        },
        action: guidance ? { maxItems: GUIDANCE_MAX_ITEMS, scope: guidanceScope(port) } : { enabled: false },
        onTurn: (r) => hookTally.add(r),
        onIgnored: (r) => hookTally.add(r),
      });
      return routeHostHooks({
        adapter: cells === undefined ? notesHook : promptsWithMemories(cells, notesHook, { admitSession, compactCountOf, conversationOf, recipes, set: w.config.prompt, prompt, cueTimeMs: MEMORY_CUE_TIME_MS }),
        sessionStart: {
          handle: async (payload) => {
            hookTally.add({ eventName: "SessionStart", outcome: "ignored", reason: "session-start" });
            saihm.lookAgain(LOOK_AT_START_MS);
            const began = (payload as { readonly source?: unknown } | null | undefined)?.source;
            if (began !== "clear" && began !== "compact") lift(w.home);
            return undefined;
          },
        },
      });
    },
    hookInputs: () => hookTally.snapshot(),
  };
}

export function notesStartLine(dir: string): string {
  const where = `in ${shown(dir)}`;
  try {
    const n = selectedFileMeta(dir, markdownSelection({ exclude: NOTES_EXCLUDE })).length;
    if (n > 0) return `shm serve: notes: ${n} ${where}`;
    const inside = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).length;
    return `shm serve: notes: none ${where} yet${inside > 0 ? "; SHM reads the .md files directly in it, not those in the folders inside it" : ""}`;
  } catch (e) {
    return `shm serve: notes: ${shown(dir)} could not be listed (${(e as NodeJS.ErrnoException).code ?? "error"})`;
  }
}

export function promptStartLine(p: PromptInEffect, notes?: string | null): string {
  const room = promptRoomNote(p, notes);
  return `shm serve: memories before each prompt: ${describePromptInEffect(p)}${room !== undefined ? `; ${room}` : ""} (config.json "prompt"; ${p.enabled ? "shm setup --prompt-max-items, --prompt-max-bytes, --prompt-floor or --no-prompt-memories changes it" : "shm setup --prompt-memories turns them on"})`;
}

const MODEL_TEMP = /^.+\.tmp\.(\d{1,10})\.-?[0-9a-z]{1,16}$/;
const SWEEP_MAX_DEPTH = 8;
export const SWEEP_MAX_ENTRIES = 10_000;
export const SWEEP_MIN_AGE_MS = 60 * 60_000;

export function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export interface ModelTempSweep {
  readonly removed: readonly string[];
  readonly failed: readonly { readonly path: string; readonly code: string }[];
  readonly skipped: readonly { readonly path: string; readonly code: string }[];
  readonly capped: boolean;
}

export function sweepModelTemps(dir: string, alive: (pid: number) => boolean = processAlive, now: number = Date.now()): ModelTempSweep {
  const removed: string[] = [];
  const failed: { path: string; code: string }[] = [];
  const skipped: { path: string; code: string }[] = [];
  let capped = false;
  let entries = 0;
  const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? "error";
  const walk = (d: string, depth: number): void => {
    let names: string[];
    try {
      names = readdirSync(d);
    } catch (e) {
      if (codeOf(e) !== "ENOENT") skipped.push({ path: d, code: codeOf(e) });
      return;
    }
    for (const name of names) {
      if (++entries > SWEEP_MAX_ENTRIES) {
        capped = true;
        return;
      }
      const p = join(d, name);
      let st;
      try {
        st = lstatSync(p);
      } catch (e) {
        if (codeOf(e) !== "ENOENT") skipped.push({ path: p, code: codeOf(e) });
        continue;
      }
      if (st.isDirectory()) {
        if (depth < SWEEP_MAX_DEPTH) walk(p, depth + 1);
        if (capped) return;
        continue;
      }
      const m = st.isFile() ? MODEL_TEMP.exec(name) : null;
      if (m === null || alive(Number(m[1])) || !(now - st.mtimeMs >= SWEEP_MIN_AGE_MS)) continue;
      try {
        unlinkSync(p);
        removed.push(p);
      } catch (e) {
        const code = codeOf(e);
        if (code !== "ENOENT") failed.push({ path: p, code });
      }
    }
  };
  walk(dir, 1);
  return { removed, failed, skipped, capped };
}

export async function shmModelCacheDir(xdgCacheHome: string | undefined, homeDir: string): Promise<string | undefined> {
  const sentinel = `${join("/", "node_modules")}/`;
  const chosen = await chooseModelCacheDir(sentinel, xdgCacheHome, homeDir, async () => true);
  return typeof chosen === "string" && chosen !== sentinel ? chosen : undefined;
}

export const SERVE_USAGE =
  "usage: shm serve   (runs the resident service on the unix socket in SHM's home; stop it with Ctrl-C: the first stop waits at most 10 s for open connections, then ends them and says so, and lets a first session still building finish its build first; a second press, 1 s or more after the first, forces the stop at once: it kills the SAIHM client and ends the open connections, and stops a session build in progress, keeping nothing half-built; a press 1 s or more after that ends the process at once, with no cleanup; started by npx or npm exec, signal its process group (Ctrl-C in its terminal) or its own process, not npm's: npm may not pass a signal on)";

export const SERVE_NOT_CONFIGURED = "shm serve: SHM is not set up for this account yet (SHM's home holds no config.json), so the service cannot start; run shm setup; nothing was started";

export interface ServeIo {
  out(line: string): void;
  err(line: string): void;
}

export interface ServeEnv {
  readonly nodeVersion: string;
  readonly homeDir: string;
  readonly xdgDataHome?: string | undefined;
  readonly xdgCacheHome?: string | undefined;
  readonly claudeConfigDir?: string | undefined;
  readonly uid?: number | undefined;
  readonly forASession?: boolean;
}

export interface ServeDeps {
  readonly connect?: (o?: ConnectOptions) => Promise<SaihmConnection>;
  readonly openSession?: (conn: SaihmConnection, o?: OpenSessionOptions) => Promise<MemorySession>;
  readonly hook?: HostHookHandler;
  readonly hookFor?: (resident: ResidentSession) => HostHookHandler;
  readonly env?: ServeEnv;
  readonly until?: () => Promise<void>;
  readonly settledMs?: number;
  readonly idleMs?: number;
  readonly lookMs?: number;
  readonly signals?: SignalSource;
  readonly embedder?: Embedder;
  readonly reranker?: Reranker;
  readonly saihmEnv?: NodeJS.ProcessEnv;
  readonly saihmTimeouts?: ServeWiringInput["saihmTimeouts"];
  readonly outputGone?: Promise<OutputLoss>;
  readonly waitNoticeMs?: number;
  readonly stopGraceMs?: number;
  readonly graceTimer?: GraceTimer;
}

export interface OutputLoss {
  readonly stream: "stdout" | "stderr";
  readonly code: string;
}

export function processServeEnv(vars: Readonly<Record<string, string | undefined>> = process.env): ServeEnv {
  return {
    nodeVersion: process.versions.node,
    homeDir: homedir(),
    xdgDataHome: vars["XDG_DATA_HOME"],
    xdgCacheHome: vars["XDG_CACHE_HOME"],
    claudeConfigDir: vars["CLAUDE_CONFIG_DIR"],
    uid: typeof process.getuid === "function" ? process.getuid() : undefined,
    forASession: vars[FOR_A_SESSION] === "1",
  };
}

const SLOW_START_MS = 15 * 60_000;
const LETS_GO_MS = 15_000;
const EARLY_LOOK_MS = 1_000;
const LOOK_MS = 60_000;
const fileOf = (path: string): string | undefined => {
  try {
    const is = statSync(path, { throwIfNoEntry: false });
    return is && `${is.dev} ${is.ino} ${is.mtimeMs}`;
  } catch {
    return undefined;
  }
};
const hooksRun = (home: string): string | undefined => {
  try {
    return basename(readlinkSync(join(home, "app", "current")));
  } catch {
    return undefined;
  }
};
const markOf = (home: string): number | undefined => {
  try {
    return statSync(join(home, STOPPED), { throwIfNoEntry: false })?.mtimeMs;
  } catch {
    return undefined;
  }
};
const STOP_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

export const STOP_REPEAT_MS = 1000;

export const STOP_CONNECTIONS_GRACE_MS = 10_000;

const spanOf = (ms: number): string => (ms >= 1000 && ms % 1000 === 0 ? `${ms / 1000} s` : `${ms} ms`);

export interface SignalSource {
  on(signal: NodeJS.Signals, listener: () => void): unknown;
  off(signal: NodeJS.Signals, listener: () => void): unknown;
}

const shown = (s: string): string => printable(s);
const said = (e: unknown): string => shown(e instanceof Error ? e.message : String(e));
const statusFailure = (e: unknown): string | undefined => {
  let why: string | undefined;
  try {
    let at: unknown = e instanceof EntitlementError && e.code === "status-failed" ? e.cause : undefined;
    for (let depth = 0; depth < 5 && at instanceof Error; depth++) {
      if (at.message.trim() !== "") why = at.message;
      at = at.cause;
    }
  } catch {
  }
  return why?.replace(/^the tool reported an error: /, "");
};
const reasonOf = (e: unknown): string => {
  try {
    return said(e);
  } catch {
    return "a value that cannot be shown";
  }
};

function stopGraceLine(stopping: string, graceMs: number, ended: number | undefined, failure: StopGraceFailure | undefined): string {
  const waited = `shm serve: ${stopping} waited ${spanOf(graceMs)} for open connections`;
  if (failure !== undefined) {
    const count = ended === undefined ? "how many it ended could not be read" : `it ended ${ended}`;
    return `${waited}; ending them failed (${reasonOf(failure.error)}), ${count}; the stop goes on waiting for them`;
  }
  const count = ended === undefined ? "them (how many could not be read)" : `${ended} connection${ended === 1 ? "" : "s"}`;
  return `${waited}, then ended ${count}, as a forced stop does`;
}

async function ownExit(conn: SaihmConnection, ms: number): Promise<SaihmConnectionExit | undefined> {
  if (conn.exited === undefined) return undefined;
  let t: ReturnType<typeof setTimeout> | undefined;
  const x = await Promise.race([conn.exited, new Promise<undefined>((r) => (t = setTimeout(() => r(undefined), ms)))]);
  if (t !== undefined) clearTimeout(t);
  return x !== undefined && !x.expected ? x : undefined;
}

const NEVER = new Promise<never>(() => undefined);

export async function runServe(argv: readonly string[], ioIn: ServeIo, deps: ServeDeps = {}): Promise<number> {
  const clean = (l: string): string => printableLine(l);
  const io: ServeIo = { out: (l) => ioIn.out(clean(l)), err: (l) => ioIn.err(clean(l)) };
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    io.out(SERVE_USAGE);
    return 0;
  }
  const idleHours = argv.length === 2 && argv[0] === "--ends-when-idle" && /^[1-9]\d{0,2}$/.test(argv[1]!) ? Number(argv[1]) : undefined;
  if (argv.length > 0 && idleHours === undefined) {
    io.err("shm serve: takes no arguments but --ends-when-idle <hours>, a whole number from 1 to 999");
    io.err(SERVE_USAGE);
    return 2;
  }
  const env = deps.env ?? processServeEnv();
  const nodeProblem = nodeVersionProblem(env.nodeVersion);
  if (nodeProblem !== undefined) {
    io.err(`shm serve: ${nodeProblem}`);
    return 1;
  }
  const claudeProblem = claudeConfigDirProblem(env.claudeConfigDir);
  if (claudeProblem !== undefined) {
    io.err(`shm serve: ${claudeProblem}; nothing was started`);
    return 1;
  }
  const paths = homePaths(shmHome(env)), markBefore = env.forASession === true ? undefined : markOf(paths.home);
  let socketPath: string;
  let connect: (o?: ConnectOptions) => Promise<SaihmConnection>;
  let clientSpec: string | undefined;
  let clientCommand: string | undefined;
  let transcripts: { readonly base: string; readonly dirs: readonly string[]; readonly guidance: boolean; readonly prompt: PromptInEffect; readonly notes: string | null } | undefined;
  let openSession: (conn: SaihmConnection, o?: OpenSessionOptions) => Promise<MemorySession>;
  let freshness: (() => string) | undefined;
  let warm: ((resident: ResidentSession) => Promise<unknown>) | undefined;
  let service: ServiceOptions | undefined;
  let hookFor = deps.hookFor;
  let hookInputs: (() => HookInputRecord) | undefined, memories: MemoriesBeside | undefined, onClose: (() => Promise<void>) | undefined;
  let replaces = false;
  const isTaken = async (at: string): Promise<boolean> => {
    const there = await probeService(at, 1000);
    if (!there.answering) return false;
    if (there.itself === true && idleHours === undefined) {
      replaces = true;
      return false;
    }
    io.err(`shm serve: a service already answers on ${shown(at)}; stop it first; nothing was started`);
    return true;
  };
  let healthAsked = 0, usedAt = performance.now();
  const read = readConfigFile(paths.config, env.uid);
  if (deps.connect !== undefined || deps.openSession !== undefined) {
    if (deps.connect === undefined || deps.openSession === undefined) {
      io.err("shm serve: a SAIHM connection and a session opener go together; only one was given; nothing was started");
      return 1;
    }
    socketPath = paths.socket;
    connect = deps.connect;
    openSession = deps.openSession;
    if (await isTaken(socketPath)) return 1;
  } else {
    if (read.state === "absent") {
      io.err(SERVE_NOT_CONFIGURED);
      return 1;
    }
    if (read.state === "invalid") {
      io.err(`shm serve: ${shown(paths.config)} cannot be used: ${shown(read.reason)}; ${read.remedy ?? CONFIG_RESET}; nothing was started`);
      return 1;
    }
    const config = read.config;
    if (config.notes === null) {
      io.err(`shm serve: ${shown(paths.config)} names no notes folder, so there is nothing to serve; run shm setup --notes <dir>; nothing was started`);
      return 1;
    }
    const notesFact = pathFact(config.notes, { follow: true });
    if (notesFact.kind !== "dir") {
      io.err(`shm serve: the notes folder ${shown(config.notes)} is not a directory (${notesFact.kind}); run shm setup --notes <dir>; nothing was started`);
      return 1;
    }
    const unresolved = claudeFolderUnresolved(config.claudeConfigDir);
    if (unresolved !== undefined) {
      io.err(`shm serve: ${claudeFolderProblem(config.claudeConfigDir, unresolved, env.uid)} (config.json "claudeConfigDir"); nothing was started`);
      return 1;
    }
    socketPath = config.socket;
    if (await isTaken(socketPath)) return 1;
    const key = readStoreKey(paths.key, env.uid);
    if ("problem" in key) {
      io.err(`shm serve: ${key.problem}; run shm setup; nothing was started`);
      return 1;
    }
    const now = configNow(paths.config, config, env.uid), wiring = serveWiring({
      config,
      home: paths.home,
      key: key.key,
      clientVersion: packageVersion(packageRoot()),
      projects: () => now().projects,
      memories: () => now().memories,
      onUnreadable: (names) => io.err(`shm serve: ${names.length === 0 ? "every note can be read again" : `left out, because ${names.length === 1 ? "it" : "they"} can't be read: ${names.slice(0, 5).map((name) => shown(name)).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}`}`),
      onRecordError: (e) => io.err(`shm serve: what the notes were made from (${shown(join(paths.home, MADE_FROM_FILE))}): ${shown((e as Error)?.message ?? String(e))}`),
      onRecipeError: (e) => io.err(`shm serve: the recipes that the sessions chose (${shown(join(paths.home, "recipes.json"))}): ${shown((e as Error)?.message ?? String(e))}`),
      ...(deps.embedder !== undefined ? { embedder: deps.embedder } : {}),
      ...(deps.reranker !== undefined ? { reranker: deps.reranker } : {}),
      ...(deps.saihmEnv !== undefined ? { saihmEnv: deps.saihmEnv } : {}),
      ...(deps.saihmTimeouts !== undefined ? { saihmTimeouts: deps.saihmTimeouts } : idleHours !== undefined ? { saihmTimeouts: { startTimeoutMs: SLOW_START_MS } } : {}),
    });
    key.key.fill(0);
    connect = wiring.connect;
    clientSpec = config.saihm.args[1];
    clientCommand = [config.saihm.command, ...config.saihm.args].map(shellWord).join(" ");
    openSession = wiring.openSession;
    freshness = wiring.freshness;
    warm = wiring.warm;
    service = wiring.service;
    if (hookFor === undefined && deps.hook === undefined) {
      hookFor = wiring.hookFor;
      hookInputs = wiring.hookInputs;
      memories = wiring.memories;
      onClose = wiring.close;
      transcripts = { base: join(config.claudeConfigDir, "projects"), dirs: wiring.transcriptDirs, guidance: wiring.guidance, prompt: wiring.prompt, notes: config.notes };
    }
    const cache = await shmModelCacheDir(env.xdgCacheHome, env.homeDir);
    if (cache !== undefined) {
      const swept = sweepModelTemps(cache);
      if (swept.removed.length > 0) {
        io.out(`shm serve: removed ${swept.removed.length} partial model download(s) from ${shown(cache)}, left by a process that has ended`);
      }
      for (const f of swept.failed) io.err(`shm serve: could not remove a partial model download left by a process that has ended: ${shown(f.path)} (${f.code})`);
      if (swept.skipped.length > 0) {
        const first = swept.skipped[0]!;
        const more = swept.skipped.length > 1 ? ` and ${swept.skipped.length - 1} more` : "";
        io.err(`shm serve: could not look for partial model downloads in ${shown(first.path)} (${first.code})${more}; any there were left in place`);
      }
      if (swept.capped) io.err(`shm serve: stopped looking for partial model downloads after ${SWEEP_MAX_ENTRIES} entries of ${shown(cache)}; any beyond them were left in place`);
    }
  }
  const source: SignalSource = deps.signals ?? process;
  const abort = new AbortController();
  const build = new AbortController();
  let signals = 0;
  let firstStopAt = 0;
  let forcedAt: number | undefined;
  let stoppedBy = "a signal";
  let up = false;
  const byHand = (): void => {
    try {
      stoppedByHand(paths.home);
    } catch {
    }
  };
  const heardOf = STOP_SIGNALS.map((s) => [s, (): void => onSignal(s)] as const);
  let stopping = `the stop by ${stoppedBy}`;
  let finished = false;
  let forceKill: (() => void) | undefined;
  let endConnections: (() => void) | undefined;
  let giveBack: ReturnType<typeof setTimeout> | undefined;
  let released = false;
  let stopNow!: () => void;
  const stopRequested = new Promise<void>((r) => (stopNow = r));
  const tell = (line: () => string): void => {
    try {
      io.err(line());
    } catch {
    }
  };
  const endNow = (): void => {
    try {
      endConnections?.();
    } catch (e) {
      tell(() => `shm serve: the forced stop could not end the open connections (${reasonOf(e)}); the stop goes on`);
    }
  };
  const release = (): void => {
    if (released) return;
    released = true;
    if (giveBack !== undefined) clearTimeout(giveBack);
    for (const [s, heard] of heardOf) source.off(s, heard);
  };
  function onSignal(signal?: NodeJS.Signals): void {
    signals += 1;
    const at = performance.now();
    if (signals === 1) {
      if (up && (signal === "SIGINT" || signal === "SIGTERM")) byHand();
      firstStopAt = at;
      abort.abort();
      stopNow();
      return;
    }
    if (at - firstStopAt < STOP_REPEAT_MS) return;
    if (forcedAt !== undefined) return;
    forcedAt = at;
    build.abort();
    try {
      forceKill?.();
    } catch (e) {
      tell(() => `shm serve: the forced stop could not kill the SAIHM client (${reasonOf(e)}); the stop goes on`);
    }
    endNow();
    giveBack = setTimeout(release, STOP_REPEAT_MS);
    giveBack.unref();
  }
  for (const [s, heard] of heardOf) source.on(s, heard);
  void deps.outputGone?.then((loss) => {
    if (finished || signals > 0) return;
    const which = loss.stream === "stdout" ? "standard output" : "standard error";
    stoppedBy = `the loss of its ${which} (${loss.code})`;
    (loss.stream === "stdout" ? io.err : io.out)(`shm serve: its ${which} has no reader any more (${loss.code}); stopping, as on a stop signal`);
    onSignal();
  });
  try {
    const early = setInterval(() => {
      const mark = markOf(paths.home);
      if (signals > 0 || mark === undefined || mark === markBefore) return;
      stoppedBy = "shm stop";
      noTry(paths.home);
      onSignal();
      build.abort();
    }, EARLY_LOOK_MS).unref();
    const takePlace = async (): Promise<boolean> => {
      if (!replaces) return false;
      replaces = false;
      io.out("shm serve: SHM had started its service by itself; that one ends, and this one takes its place");
      if ((await (await import("./stop.js")).endService(socketPath, true)) === "runs on") throw new Error("the service that SHM had started by itself was asked to end and still answers");
      return true;
    };
    const stoppedBeforeStart = (): number => {
      io.out(`shm serve: stopped by ${stoppedBy} before the service started; nothing is running`);
      return 0;
    };
    const ownMessage = (): string => {
      const half = clientSpec === undefined ? undefined : halfInNpx(clientSpec, { env: deps.saihmEnv ?? process.env });
      return half !== undefined ? `; npm's download of the SAIHM client is incomplete, and npx doesn't mend that: delete ${shown(half)}, then start again`
        : clientCommand !== undefined ? `; the SAIHM client's own message went to its stderr, which SHM does not print (it may hold a credential): to read it, run ${shown(clientCommand)} in this terminal` : "";
    };
    const waitNoticeMs = deps.waitNoticeMs ?? WAIT_NOTICE_MS;
    let conn: SaihmConnection;
    try {
      conn = await toldIfSlow(
        connect({ signal: abort.signal, onSpawn: (c) => (forceKill = () => c.kill()) }),
        () => io.out(`shm serve: still waiting for the SAIHM client after ${waitNoticeMs / 1000} s (a first start downloads it); a stop signal ends the wait`),
        waitNoticeMs,
      );
    } catch (e) {
      if (signals > 0) return stoppedBeforeStart();
      const noNpx = /could not be started \(npx: ENOENT\)/.test(e instanceof Error ? e.message : "");
      io.err(`shm serve: the SAIHM connection could not be opened (${said(e)})${noNpx ? "; SHM starts the SAIHM client with npx, which comes with Node.js: put the folder that holds npx in PATH" : ownMessage()}; nothing was started`);
      return 1;
    }
    const opened = conn;
    if (forceKill === undefined && opened.kill !== undefined) forceKill = () => opened.kill?.();
    if (signals > 0) {
      await opened.close().catch(() => undefined);
      return stoppedBeforeStart();
    }
    let starting = true;
    void stopRequested.then(() => (starting ? opened.close().catch(() => undefined) : undefined));
    let svc: RunningService;
    try {
      svc = await startService(opened, {
        socketPath,
        openSession: async (conn, o) => {
          const until = performance.now() + ((await takePlace()) || idleHours !== undefined ? LETS_GO_MS : 0);
          for (;;) {
            try {
              return await openSession(conn, o);
            } catch (err) {
              if (!(err instanceof StoreLockedError && err.why !== "foreign-host") || abort.signal.aborted || performance.now() > until) throw err;
              await new Promise((r) => setTimeout(r, 100));
            }
          }
        },
        signal: abort.signal,
        buildSignal: build.signal,
        stopGraceMs: graceOf(deps.stopGraceMs) ?? STOP_CONNECTIONS_GRACE_MS,
        onStopGrace: (ms, ended, failure) => tell(() => stopGraceLine(stopping, ms, ended, failure)),
        ...(deps.graceTimer !== undefined ? { graceTimer: deps.graceTimer } : {}),
        waitNoticeMs,
        onAccountWait: () => io.out(`shm serve: still waiting for SAIHM to confirm your account after ${waitNoticeMs / 1000} s; a stop signal ends the wait`),
        onIndexWait: () => io.out(`shm serve: still building the index after ${waitNoticeMs / 1000} s (a first start downloads the models and takes in every note); press Ctrl-C twice to end it now`),
        onWarm: (e) =>
          e.kind === "slow"
            ? io.out(`shm serve: still loading the ranking models after ${Math.round(e.ms / 1000)} s (a first run may download them); the socket listens once they load; a stop signal ends the wait`)
            : io.err(`shm serve: the ranking models did not load (${shown(e.reason)}); serving anyway, and the next query that needs them tries again`),
        ...(freshness !== undefined ? { freshness } : {}),
        ...(warm !== undefined ? { warm } : {}),
        ...(service !== undefined ? { service } : {}),
        ...(hookFor !== undefined ? { hookFor } : deps.hook !== undefined ? { hook: deps.hook } : {}),
        ...(hookInputs !== undefined ? { hookInputs } : {}),
        ...(memories !== undefined ? { memories } : {}),
        ...(onClose !== undefined ? { onClose } : {}),
        onUse: (health) => void (health ? healthAsked++ : (usedAt = performance.now())),
        itself: idleHours !== undefined,
        onStopAsked: (again) => {
          if (!again) byHand();
          if (signals > 0) return;
          if (again) noTry(paths.home), lift(paths.home);
          stoppedBy = again ? "shm setup, or one that takes its place" : "shm stop";
          onSignal();
        },
      });
    } catch (e) {
      if (signals > 0) return stoppedBeforeStart();
      const absent = e instanceof EntitlementError && e.cause instanceof NoSaihmIdentityError ? e.cause : undefined;
      if (absent !== undefined) {
        io.err("shm serve: No SAIHM identity found here.");
        io.err(`The SAIHM client says: ${printable(absent.clientText, Infinity)}`);
        io.err(START_FREE);
        return 1;
      }
      const holder = /store is locked \(held\): .* held by pid (\d{1,10}) on this host/s.exec(e instanceof Error ? e.message : "")?.[1];
      if (holder !== undefined) {
        io.err(`shm serve: SHM's service is already running or starting here (process ${holder}); nothing was started. If it is starting, it is ready once it prints "serving on"; shm status tells whether it answers`);
        return 1;
      }
      const exit = await ownExit(opened, 500);
      io.err(`shm serve: the service did not start (${said(e)})${exit !== undefined ? `; ${shown(exit.reason)}${ownMessage()}` : ""}`);
      const why = statusFailure(e);
      if (why !== undefined) io.err(`The reason given: ${shown(why)}`);
      return 1;
    } finally {
      starting = false;
    }
    const started = svc;
    endConnections = () => started.endConnections();
    if (forcedAt !== undefined) endNow();
    if (signals > 0) {
      stopping = `the stop by ${stoppedBy} during the start`;
      await svc.close().catch(() => undefined);
      return stoppedBeforeStart();
    }
    clearInterval(early);
    const overtaken = (starting: boolean): string | undefined => {
      if (idleHours === undefined) return undefined;
      const set = readConfigFile(paths.config, env.uid), its = set.state === "ok" ? set.config : undefined, own = packageVersion(packageRoot()), other = hooksRun(paths.home) ?? its?.version;
      return starting && its?.autostart === false ? "shm setup --no-autostart came while this one started; it ends, and shm serve starts it"
        : other !== undefined && other !== own ? `SHM ${shown(other)} was set up; this one, ${own}, ends, and the next session or prompt starts that one`
        : its !== undefined && read.state === "ok" && !worksAlike(read.config, its) ? "the notes folder or a setting was changed; this one ends, and the next session or prompt starts one with the change"
        : undefined;
    };
    const mark = markOf(paths.home), instead = mark !== undefined && mark !== markBefore ? "stopped by shm stop before the service started; nothing is running" : overtaken(true);
    if (instead !== undefined) {
      stopping = "the stop during the start";
      noTry(paths.home);
      await svc.close().catch(() => undefined);
      io.out(`shm serve: ${instead}`);
      return 0;
    }
    if (mark !== undefined) lift(paths.home);
    if (idleHours === undefined) noTry(paths.home);
    else setTimeout(() => (signals === 0 ? noTry(paths.home) : undefined), deps.settledMs ?? SETTLED_MS).unref();
    up = true;
    io.out(`shm serve: serving on ${shown(socketPath)} (account tier ${shown(svc.tier)})`);
    if (idleHours !== undefined) io.out(`shm serve: started for a session; it ends by itself after ${idleHours} hours without a prompt or a recall`);
    if (transcripts !== undefined) {
      if (transcripts.notes !== null) io.out(notesStartLine(transcripts.notes));
      const present = transcripts.dirs.filter((d) => pathFact(d, { follow: true }).kind === "dir").length;
      io.out(`shm serve: hook sessions admitted from ${transcripts.dirs.length} registered project(s); transcript folders present for ${present} of them under ${shown(transcripts.base)}`);
      io.out(`shm serve: guidance before tool calls: ${transcripts.guidance ? "on" : "off"} (config.json "guidance"; shm setup --guidance or --no-guidance changes it)`);
      io.out(promptStartLine(transcripts.prompt, transcripts.notes));
    }
    const ended = opened.exited?.then((x) => (x.expected ? NEVER : x)) ?? NEVER;
    const until = deps.until !== undefined ? deps.until().then(() => "until" as const) : NEVER;
    const idleMs = deps.idleMs ?? (idleHours === undefined ? undefined : idleHours * 3_600_000), ownSocket = fileOf(socketPath);
    const isReached = async (): Promise<boolean> => {
      if (fileOf(socketPath) === ownSocket) return true;
      const before = healthAsked;
      await probeService(socketPath, 1000);
      return healthAsked > before;
    };
    let because: string | undefined;
    const looked = async (): Promise<"unwanted" | "lost" | "idle" | undefined> => {
      const since = markOf(paths.home);
      because = since !== undefined && since !== mark ? "shm stop was run while this one was too busy to answer; it ends" : overtaken(false);
      if (because !== undefined) return "unwanted";
      if (idleMs === undefined) return undefined;
      return !(await isReached()) ? "lost" : performance.now() - usedAt >= idleMs ? "idle" : undefined;
    };
    const itself = new Promise<"unwanted" | "lost" | "idle">((done) => void setInterval(() => void looked().then((why) => (why !== undefined ? done(why) : undefined)), deps.lookMs ?? Math.min(idleMs ?? LOOK_MS, LOOK_MS)).unref());
    const why = await Promise.race([stopRequested.then(() => "signal" as const), until, ended, itself]);
    if (why === "unwanted") {
      noTry(paths.home);
      io.out(`shm serve: ${because}`);
    }
    if (why === "lost") io.out("shm serve: its socket is gone, with SHM's home or for another service, so nobody can reach it; ending");
    if (why === "idle") io.out("shm serve: nobody has asked for a long time; ending. The next prompt or session starts it again");
    stopping = why === "signal" ? `the stop by ${stoppedBy}` : why === "idle" ? "the end after a long time without a prompt" : why === "lost" ? "the end without its socket" : why === "unwanted" ? "the end of a service that isn't wanted any more" : why === "until" ? "the stop its caller asked for" : "the stop after the SAIHM client ended";
    try {
      await svc.close();
    } catch (e) {
      io.err(`shm serve: stopping reported a fault (${said(e)})`);
      return 1;
    }
    if (typeof why === "object") {
      io.err(`shm serve: the SAIHM client ended (${shown(why.reason)}); the service stopped`);
      return 1;
    }
    return 0;
  } finally {
    finished = true;
    release();
  }
}
