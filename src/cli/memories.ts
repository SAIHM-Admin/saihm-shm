import { AsyncLocalStorage } from "node:async_hooks";
import { homedir } from "node:os";
import { besideNotes } from "../answer/context.js";
import { ErasedHere } from "../erasure/erased_here.js";
import { resolveFeedPath } from "../erasure/feed_watcher.js";
import { HostHookAdapter } from "../host/adapter.js";
import { oneBehindTheOther } from "../host/beside.js";
import type { CompactCountOf } from "../host/compaction.js";
import type { ConversationOf } from "../host/conversation.js";
import type { HookHandler } from "../host/session_brief.js";
import type { SessionAdmission } from "../host/sessions.js";
import { promptCues } from "../inject/prompt_cues.js";
import { SessionClosedError } from "../retrieval/session_closed.js";
import { MOST_PAGES, SaihmCellsPort, earlier, type CellsClient } from "../saihm_client/cells_port.js";
import { listsVersions } from "../saihm_client/mcp_client.js";
import type { SaihmReadPort } from "../saihm_client/types.js";
import { daysAsked } from "../retrieval/days.js";
import { pathOf } from "../service/by_recipe.js";
import { ServiceHandlers, type RecallRequest, type RecallResponse } from "../service/handlers.js";
import type { MadeFrom } from "../service/made_from.js";
import { ResidentSession } from "../service/resident.js";
import type { SessionRecipes } from "../service/session_recipes.js";
import { MORE_MEMORIES, withMemories } from "../service/with_memories.js";
import type { MemorySession } from "../session/memory_session.js";
import type { PromptInEffect, PromptSettings } from "./config.js";
import { Wanted, type MemoriesSettings, type MemoriesState } from "./memories_settings.js";

export const LOOK_EVERY_MS = 60_000;
export const LOOK_AT_START_MS = 30_000;
export const LOOK_AFTER_FAILURE_MS = 30_000;
const WATCH_MS = 2_000;

export interface LooksAtSaihm {
  begin(client: CellsClient & Pick<SaihmReadPort, "listVersionsPage">): void;
  lookAgain(ms: number): void;
  close(): Promise<void>;
}

export class SourcesAlone implements LooksAtSaihm {
  private client: (CellsClient & Pick<SaihmReadPort, "listVersionsPage">) | undefined;
  private lookedAt = -Infinity;
  private looking: Promise<void> | undefined;
  private readonly end = new AbortController();

  constructor(private readonly made: MadeFrom) {}

  begin(client: CellsClient & Pick<SaihmReadPort, "listVersionsPage">): void {
    const first = this.client === undefined;
    this.client = client;
    if (first) this.lookAgain(0);
  }

  lookAgain(ms: number): void {
    if (this.client === undefined || this.end.signal.aborted || !this.made.any || performance.now() - this.lookedAt < ms) return;
    this.lookedAt = performance.now();
    this.looking ??= this.look(this.client).catch(() => undefined).finally(() => (this.looking = undefined));
  }

  private async look(client: CellsClient & Pick<SaihmReadPort, "listVersionsPage">): Promise<void> {
    const ids = new Set<string>(), status = await client.status(), { agentIdHash } = status;
    if (typeof agentIdHash !== "string" || client.listVersionsPage === undefined || !listsVersions(status)) return;
    let asOf: string | undefined;
    for (let after: string | undefined, pages = 0; ; ) {
      if (++pages > MOST_PAGES) return;
      const page = await client.listVersionsPage(after, { signal: this.end.signal });
      asOf = earlier(asOf, page.asOf);
      for (const { cellId } of page.cells) ids.add(cellId);
      if (page.needNewer! > 0) return;
      if (page.next === null) break;
      after = page.next;
    }
    if (!this.end.signal.aborted) this.made.listed(ids, agentIdHash, asOf);
  }

  async close(): Promise<void> {
    this.end.abort();
    await this.looking;
  }
}

export interface OwnMemoriesOptions {
  readonly open: (port: SaihmCellsPort, client: CellsClient, signal: AbortSignal | undefined) => Promise<MemorySession>;
  readonly onList?: (ids: ReadonlySet<string>, agentIdHash: string, asOf?: string) => void;
  readonly listWanted?: () => boolean;
  readonly now?: () => MemoriesSettings | undefined;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly watchMs?: number;
  readonly pauseMs?: number;
  readonly retryMs?: number;
}

export class OwnMemories implements LooksAtSaihm {
  readonly port: SaihmCellsPort;
  readonly resident: ResidentSession;
  private client: CellsClient | undefined;
  private lookedAt = -Infinity;
  private opening: Promise<void> | undefined;
  private opened = false;
  private unopened: string | undefined;
  private watching: NodeJS.Timeout | undefined;
  private readonly end = new AbortController();
  private wanted: Wanted;

  constructor(private settings: MemoriesSettings, private readonly o: OwnMemoriesOptions) {
    this.wanted = new Wanted(settings);
    this.port = new SaihmCellsPort({
      wants: this.wanted.wants,
      ...(o.onList !== undefined ? { onList: o.onList } : {}),
      erasedOf: (identity) => new ErasedHere(resolveFeedPath({ identity, env: o.env ?? process.env, homeDir: o.homeDir ?? homedir() }), identity),
    });
    this.resident = new ResidentSession({ open: (signal) => o.open(this.port, this.client!, signal), freshness: () => this.port.freshness() });
  }

  get ready(): boolean {
    return this.opened && !this.end.signal.aborted && this.on;
  }
  private get on(): boolean {
    const now = this.o.now === undefined ? this.settings : this.o.now();
    if (now === undefined) return false;
    if (now !== this.settings && JSON.stringify(now) !== JSON.stringify(this.settings)) {
      this.wanted = new Wanted(now);
      this.port.choose(this.wanted.wants);
      this.lookAgain(0);
    }
    this.settings = now;
    return true;
  }

  begin(client: CellsClient): void {
    const first = this.client === undefined;
    this.client = client;
    if (first) this.lookAgain(0);
  }

  lookAgain(ms: number): void {
    const wait = this.port.state.failed === undefined ? ms : Math.min(ms, this.o.retryMs ?? LOOK_AFTER_FAILURE_MS);
    if (this.client !== undefined && !this.end.signal.aborted && performance.now() - this.lookedAt >= wait && (this.o.now === undefined || this.o.now() !== undefined || this.o.listWanted?.() === true)) void this.look();
  }

  private async look(): Promise<void> {
    this.lookedAt = performance.now();
    const { signal } = this.end;
    await this.port.look(this.client!, { signal });
    if (signal.aborted || this.port.state.lookedAt === undefined) return;
    this.opening ??= this.resident.start().then(() => void ((this.opened = true), (this.unopened = undefined), this.watch()), (e: unknown) => void ((this.opening = undefined), (this.unopened = e instanceof Error ? e.message : String(e))));
    await this.opening;
    await this.port.readTexts({ signal, ...(this.o.pauseMs !== undefined ? { pauseMs: this.o.pauseMs } : {}) });
  }

  private watch(): void {
    let token = this.port.freshness();
    this.watching = setInterval(() => {
      const now = this.port.freshness();
      if (now === token) return;
      token = now;
      void this.resident.use(async () => undefined).catch((e: unknown) => void (e instanceof SessionClosedError && clearInterval(this.watching)));
    }, this.o.watchMs ?? WATCH_MS);
    this.watching.unref();
  }

  get state(): MemoriesState | undefined {
    if (!this.on) return undefined;
    const { unmet } = this.wanted, { state } = this.port;
    return { ...state, ...(unmet.length > 0 && state.unread === 0 ? { unmet } : {}), ...(this.unopened !== undefined ? { unopened: this.unopened } : {}) };
  }

  async close(): Promise<void> {
    this.end.abort();
    clearInterval(this.watching);
    await this.opening;
    await this.resident.close();
  }
}

export const MEMORY_ITEMS = 2, MEMORY_LEAST_BYTES = 2_048;
export const DAY_FLOOR = -1;
export const MEMORY_WITHIN_MS = 500;
const MEMORY_REBUILD_WAIT_MS = 200;

export interface BesideNotes {
  readonly admitSession: SessionAdmission;
  readonly compactCountOf: CompactCountOf;
  readonly conversationOf: ConversationOf;
  readonly recipes: SessionRecipes;
  readonly set: PromptSettings | undefined;
  readonly prompt: PromptInEffect;
  readonly cueTimeMs: number;
}

const sessionOf = (payload: unknown): string | undefined => ((id: unknown) => (typeof id === "string" ? id : undefined))((payload as { readonly session_id?: unknown } | null | undefined)?.session_id);
const shownIn = (context: string): { readonly of: string; readonly text: string }[] => Array.from(context.matchAll(/<<<SHM-DATA-([0-9a-f]{12}) (?:note|cell)=([^>\n]*)>>>\n([\s\S]*?)\n<<<END-SHM-DATA-\1>>>/g), (m) => ({ of: m[2]!, text: m[3]! }));

export function promptsWithMemories(own: OwnMemories, notes: HookHandler, w: BesideNotes): HookHandler {
  const most = (session: string | undefined): { readonly items: number; readonly bytes: number; readonly alone: boolean } => {
    const { levers, workstream } = w.recipes.inEffect(session);
    return { items: w.set?.maxItems ?? levers.items ?? Infinity, bytes: w.set?.maxBytes ?? (levers.tokens === undefined ? Infinity : 4 * levers.tokens), alone: workstream !== undefined };
  };
  const room = w.prompt.maxBytes + w.prompt.moreBytes, left = new AsyncLocalStorage<{ readonly items: number; readonly bytes: number }>();
  const memories = new HostHookAdapter({
    admitSession: w.admitSession,
    compactCountOf: w.compactCountOf,
    conversationOf: w.conversationOf,
    assemble: (cue, budget, scope, _channel, sessionId) =>
      own.resident.use((session) => session.proactiveInjector({ relevanceFloor: daysAsked(cue).length > 0 ? Math.max(DAY_FLOOR, w.prompt.relevanceFloor) : w.prompt.relevanceFloor, deriveCue: promptCues, cueTimeMs: w.cueTimeMs, levers: pathOf(w.recipes.inEffect(sessionId).levers, "prompt"), bodyNow: own.port.bodyNow }).assemble(cue, budget, undefined, scope), { rebuildWaitMs: MEMORY_REBUILD_WAIT_MS }),
    wholeMemory: (cellId) => `saihm_recall with cellId ${cellId}`,
    turn: { enabled: w.prompt.enabled, maxItems: MEMORY_ITEMS, moreBytes: 0 },
    turnFor: () => ({ maxItems: Math.min(MEMORY_ITEMS, left.getStore()!.items), maxBytes: left.getStore()!.bytes }),
    action: { enabled: false },
  });
  return oneBehindTheOther(notes, memories, {
    withinMs: MEMORY_WITHIN_MS,
    when: (payload, first) => {
      const { items, alone } = most(sessionOf(payload));
      return own.ready && !alone && (payload as { readonly hook_event_name?: unknown }).hook_event_name === "UserPromptSubmit" && (first === undefined || shownIn(first).length < items);
    },
    around: (payload, first = "", ask) => {
      const { items, bytes } = most(sessionOf(payload)), took = Buffer.byteLength(first, "utf8");
      return left.run({ items: items - shownIn(first).length, bytes: bytes === Infinity ? Math.max(MEMORY_LEAST_BYTES, room - took) : Math.max(1, bytes - took) }, ask);
    },
    join: (_payload, first, second) => {
      const notesHere = shownIn(first), twice = shownIn(second).every((its) => notesHere.some((n) => n.text.includes(its.of) && n.text.length >= its.text.length));
      return twice ? undefined : `${first}\n\n${besideNotes(second)}`;
    },
  });
}

export const MEMORIES_WITHIN_MS = 2_000;
export function recallsWithMemories(own: OwnMemories, recipes: SessionRecipes): (req: RecallRequest, notes: RecallResponse) => Promise<RecallResponse> {
  const handlers = new ServiceHandlers(own.resident, { recipes, bodyNow: own.port.bodyNow, mayShow: own.port.holds });
  return async (req, notes) => {
    if (!own.ready || notes.workstream !== undefined) return notes;
    const k = Number.isFinite(req.k) && req.k! >= 1 ? Math.floor(req.k!) : undefined;
    let timer: NodeJS.Timeout | undefined;
    const theirs = await Promise.race([
      handlers.recall({ ...req, k: k ?? MORE_MEMORIES }).catch(() => undefined),
      new Promise<undefined>((go) => (timer = setTimeout(go, MEMORIES_WITHIN_MS, undefined))),
    ]);
    clearTimeout(timer);
    return theirs === undefined ? { ...notes, memoriesMissing: true } : withMemories(notes, theirs, { ...(k !== undefined ? { k } : {}), undated: own.port.undated });
  };
}
