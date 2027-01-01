import { join } from "node:path";
import { buildInjectionContext, fenceSafeId, neutralize } from "../answer/context.js";
import type { RecalledBody } from "../saihm_client/types.js";
import { deriveActionCue, type ActionCueOptions } from "../inject/action_cue.js";
import { typedAndPasted } from "../inject/prompt_cues.js";
import type { Around, Beside, Passages } from "../answer/answer_layer.js";
import { BYTES, type Measure, ON_TOP, type Parts, partsOf, type Place, placeOf, shownParts, utf8Head } from "../inject/parts.js";
import { selectNovel, type InjectionCandidate, type InjectionHistory, type NoveltyDecision } from "../inject/novelty.js";
import type { InjectedMemory, InjectionBudget, InjectionResult } from "../inject/proactive_injector.js";
import { injectionWindowId } from "../inject/window.js";
import type { Scope } from "../retrieval/scope.js";
import { TranscriptCompactionCounter, type CompactCountOf } from "./compaction.js";
import { TranscriptConversation, promptKey, type ConversationOf, type ReplyRef } from "./conversation.js";
import type { SessionAdmission } from "./sessions.js";
import { parseHostEvent, type HostEvent, type HostEventName } from "./event.js";
import { hostReply, type HostHookReply } from "./reply.js";
import { hasSeen, hasShown, inPart, versionShown } from "./shown.js";
import { modelSafeText } from "../cli/recall.js";

export const DEFAULT_HOST_TURN_ITEMS = 2;
export const DEFAULT_HOST_MAX_BYTES = 4096;
export const MAX_HOST_MAX_BYTES = 5120;
export const MAX_HOST_ITEMS = 1000;
export const MAX_HOST_COUNTED_UNITS = 2 ** 22;
export const MIN_HOST_HEAD_BYTES = 256;
export const DEFAULT_HOST_ACTION_ITEMS = 2;
export const DEFAULT_HOST_OVERFETCH = 15;
export const DEFAULT_HOST_WINDOWS = 32;
export const DEFAULT_HOST_DEADLINE_MS = 1500;
export const MAX_HOST_DEADLINE_MS = 2 ** 31 - 2;
const MAX_TIMER_MS = 2 ** 31 - 1;

export function hostDeadlineMs(value: unknown): number {
  if (typeof value !== "number") return DEFAULT_HOST_DEADLINE_MS;
  if (value > MAX_HOST_DEADLINE_MS) return Number.POSITIVE_INFINITY;
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_HOST_DEADLINE_MS;
}

export interface HostHookArrival {
  readonly arrivedAt: number;
  readonly replyBy?: number;
  readonly reportsFlush?: boolean;
}

export type HostChannel = "turn" | "action";

export interface HostTurn {
  readonly maxItems?: number;
  readonly maxBytes?: number;
  readonly moreBytes?: number;
  readonly scope?: Scope;
  readonly enabled?: boolean;
}

export interface HostHookAdapterOptions {
  readonly admitSession: SessionAdmission;
  readonly assemble: (cue: string, budget: InjectionBudget, scope: Scope | undefined, channel: HostChannel, sessionId?: string) => Promise<InjectionResult>;
  readonly wholeMemory?: (cellId: string) => string | undefined;
  readonly notesIn?: string;
  readonly turn?: HostTurn;
  readonly turnFor?: (sessionId: string | undefined) => HostTurn | undefined;
  readonly action?: { readonly maxItems?: number; readonly maxBytes?: number; readonly moreBytes?: number; readonly scope?: Scope; readonly enabled?: boolean; readonly cue?: ActionCueOptions };
  readonly overfetch?: number;
  readonly windows?: number;
  readonly compactCountOf?: CompactCountOf;
  readonly conversationOf?: ConversationOf;
  readonly onTurn?: (record: HostTurnRecord) => void;
  readonly onIgnored?: (input: HostIgnoredInput) => void;
  readonly deadlineMs?: number;
  readonly onFlush?: (record: HostFlushRecord) => void;
}

export interface HostFlushRecord {
  readonly channel: HostChannel;
  readonly eventName: HostEventName;
  readonly agentId?: string;
  readonly agentType?: string;
  readonly shownIds: readonly string[];
  readonly recorded: boolean;
  readonly reason?: "late" | "no-window" | "write-unfinished";
  readonly flushed: boolean;
  readonly elapsedMs: number;
}

export type HostTurnOutcome = "fired" | "silent" | "off" | "error";

export interface HostIgnoredInput {
  readonly eventName: HostEventName | "SessionStart" | "other";
  readonly outcome: "ignored";
  readonly reason: "empty-prompt" | "no-tool-name" | "session-start" | "not-an-event";
}

function ignoredInput(payload: unknown): HostIgnoredInput {
  let name: unknown;
  try {
    name = typeof payload === "object" && payload !== null && !Array.isArray(payload) && Object.prototype.hasOwnProperty.call(payload, "hook_event_name")
      ? (payload as Record<string, unknown>)["hook_event_name"]
      : undefined;
  } catch {
    name = undefined;
  }
  if (name === "UserPromptSubmit") return { eventName: name, outcome: "ignored", reason: "empty-prompt" };
  if (name === "PreToolUse") return { eventName: name, outcome: "ignored", reason: "no-tool-name" };
  if (name === "SessionStart") return { eventName: name, outcome: "ignored", reason: "session-start" };
  return { eventName: "other", outcome: "ignored", reason: "not-an-event" };
}

export interface HostRankedMemory {
  readonly cellId: string;
  readonly rank: number;
  readonly epoch: number;
  readonly partial: boolean;
}

export interface HostTurnRecord {
  readonly channel: HostChannel;
  readonly eventName: HostEventName;
  readonly outcome: HostTurnOutcome;
  readonly reason?: "no-session-binding" | "foreign-session" | "empty-cue" | "system-notice" | "agent-report" | "asked-twice" | "disabled" | "no-scope" | "none-cleared" | "all-shown" | "fence-empty" | "over-budget" | "late" | "fault";
  readonly cue: string;
  readonly scope?: string;
  readonly cleared: number;
  readonly ranked: readonly HostRankedMemory[];
  readonly unlooked?: true;
  readonly far?: number;
  readonly novel: number;
  readonly shown: number;
  readonly suppressed: number;
  readonly unrenderable: number;
  readonly belowFloor: number;
  readonly floor?: number;
  readonly windowKnown: boolean;
  readonly agentId?: string;
  readonly agentType?: string;
  readonly shownIds: readonly string[];
  readonly neutralized: boolean;
  readonly injectedBytes: number;
  readonly shownBytes: readonly number[];
  readonly cut: number;
  readonly deferred: number;
  readonly maxBytes: number | null;
  readonly elapsedMs: number;
}

const posIntElse = (v: number | undefined, dflt: number): number =>
  Number.isInteger(v) && (v as number) > 0 ? (v as number) : dflt;

const AS_SHOWN: Measure = {
  size: (text) => Buffer.byteLength(neutralize(modelSafeText(text)).text, "utf8"),
  head: (text, n) => {
    let head = utf8Head(text, n);
    for (let size; head !== "" && (size = AS_SHOWN.size(head)) > n; ) head = utf8Head(head, Math.min(Buffer.byteLength(head, "utf8") - 1, Math.floor((Buffer.byteLength(head, "utf8") * n) / size)));
    return head;
  },
};

const byteCap = (v: number | undefined): number =>
  v === Number.POSITIVE_INFINITY ? MAX_HOST_MAX_BYTES : Math.min(posIntElse(v, DEFAULT_HOST_MAX_BYTES), MAX_HOST_MAX_BYTES);

const LATE: unique symbol = Symbol("late");

function beforeDeadline<T>(p: Promise<T>, at: number): Promise<T | typeof LATE> {
  if (at === Number.POSITIVE_INFINITY) return p;
  const left = at - performance.now();
  if (left <= 0) {
    p.catch(() => undefined);
    return Promise.resolve(LATE);
  }
  return new Promise<T | typeof LATE>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const wait = (ms: number): void => {
      timer = ms > MAX_TIMER_MS ? setTimeout(() => wait(at - performance.now()), MAX_TIMER_MS) : setTimeout(() => resolve(LATE), ms);
    };
    wait(left);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

interface Utf8Size {
  readonly bytes: number;
  readonly exact: boolean;
}

function utf8SizeOf(text: string): Utf8Size {
  if (text.length <= MAX_HOST_COUNTED_UNITS) return { bytes: Buffer.byteLength(text, "utf8"), exact: true };
  let units = MAX_HOST_COUNTED_UNITS;
  const hi = text.charCodeAt(units - 1);
  const lo = text.charCodeAt(units);
  if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) units -= 1;
  return { bytes: Buffer.byteLength(text.slice(0, units), "utf8") + (text.length - units), exact: false };
}

const BESIDE = 8, INSTEAD = 5;
function withinReach(ranked: readonly InjectedMemory[], cap: number): readonly InjectedMemory[] {
  const best = Math.max(...ranked.map((m) => m.score ?? -Infinity));
  return ranked.filter((m, i) => i === 0 || m.alsoAsked === true || m.score === undefined || m.score >= best - (i < cap ? BESIDE : INSTEAD));
}

const PASSAGES_MS = 400, REPLY_MS = 400;

const TWICE_MS = 10_000;

const MORE = 2;

const longerThan = (text: string, bytes: number): boolean => text.length > bytes || (text.length * 3 > bytes && Buffer.byteLength(text, "utf8") > bytes);

async function passagesFor(raw: InjectionResult, ranked: readonly InjectedMemory[], had: (m: InjectedMemory) => string | undefined, cap: number, maxBytes: number, deadlineAt: number): Promise<Passages> {
  const long: string[] = [], known = new Map<string, string>(), around = new Map<string, Around>();
  let news = 0, old = 0;
  for (const m of ranked) {
    if (news === cap) break;
    const before = had(m), whole = m.partial || !longerThan(m.text, maxBytes / (cap + 1));
    if (before === undefined) news++;
    if (whole || (before !== undefined && !inPart(before))) continue;
    if (m.passage !== undefined) known.set(m.cellId, m.passage);
    if (m.around !== undefined) around.set(m.cellId, m.around);
    if (before === undefined || ++old <= MORE) long.push(m.cellId);
  }
  const asKnown = Object.assign(known, { around });
  if (raw.passages === undefined || long.length === 0) return asKnown;
  try {
    const until = Math.min(performance.now() + PASSAGES_MS, deadlineAt - REPLY_MS), found = await beforeDeadline(raw.passages(long, until), until);
    if (found === LATE) return asKnown;
    return Object.assign(new Map([...known, ...found]), { around: new Map([...[...around].filter(([id]) => !found.has(id)), ...(found.around ?? [])]) });
  } catch {
    return asKnown;
  }
}

interface AuditFacts {
  readonly channel: HostChannel;
  readonly shown: number;
  readonly scopeName: string | undefined;
  readonly cleared: number;
  readonly floor: number | undefined;
  readonly suppressed: number;
  readonly windowKnown: boolean;
  readonly cut: number;
  readonly maxBytes: number;
  readonly neutralized: boolean;
  readonly dropped: number;
}

function auditLine(a: AuditFacts): string {
  return (
    (a.channel === "action" ? `⇱ SHM standing guidance before this action: ${a.shown}${a.scopeName !== undefined ? ` [${a.scopeName}]` : ""}` : `⇱ SHM surfaced ${a.shown} unasked`) +
    ` (${a.cleared} cleared the relevance floor ${a.floor ?? "off"},` +
    ` ${a.suppressed} already in context${a.windowKnown ? "" : ", window UNKNOWN"})` +
    `${a.cut > 0 ? ` ✂ ${a.cut} cut to fit ${a.maxBytes} bytes` : ""}` +
    `${a.neutralized ? " ⚠ a body tried to forge a delimiter" : ""}` +
    `${a.dropped > 0 ? ` ⚠ ${a.dropped} dropped for an unrenderable id` : ""}`
  );
}

function cutText(shown: string, size: Utf8Size, cellId: string, wholeMemory?: (cellId: string) => string | undefined): string {
  let where: string | undefined;
  try { where = wholeMemory?.(cellId); } catch { where = undefined; }
  return `${shown}\n[… cut by SHM to fit this turn: ${size.exact ? "" : "at least "}${size.bytes} bytes in all; ${where ?? `recall cell ${cellId}`} for the whole memory]`;
}

export const HOST_SYSTEM_NOTICE = "[SYSTEM NOTIFICATION - NOT USER INPUT]";

export const HOST_TASK_NOTICE = "<task-notification>";

const HOST_AGENT_REPORT = /^\s*<agent-message\b[^>]*>\s*\[Subagent hand-back\]/;

export function hostWrittenPrompt(prompt: string): "system-notice" | "agent-report" | undefined {
  const p = prompt.trimStart();
  if (p.startsWith(HOST_SYSTEM_NOTICE) || p.startsWith(HOST_TASK_NOTICE)) return "system-notice";
  return HOST_AGENT_REPORT.test(prompt) ? "agent-report" : undefined;
}

export const SAIHM_CELL_ID_LENGTH = 32;

export const NOTE_NAME_MAX_BYTES = 255;
export const NOTE_EXTENSION = ".md";
export const NOTE_MAX_BYTES = 1_048_576;

const MAX_REPLIES_KEPT = 8;

interface ShownWith {
  readonly replies: readonly ReplyRef[];
  readonly prompt?: PromptWords;
}

interface WindowPrompts {
  readonly of: Map<string, ShownWith>;
  guess?: readonly string[];
}

interface PromptWords {
  readonly typed: string;
  readonly pasted: string;
}
const promptWords = (prompt: string): PromptWords => {
  const [typed, pasted] = typedAndPasted(prompt).map((text) => text.trimStart().slice(0, 2_000).normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 500)) as [string, string];
  return { typed, pasted };
};

function samePrompt({ typed: a, pasted }: PromptWords, { typed: b, pasted: other }: PromptWords): boolean {
  if (pasted !== other) return false;
  if (a === b) return true;
  const runs = (s: string): Set<string> => new Set(Array.from({ length: Math.max(0, s.length - 2) }, (_, i) => s.slice(i, i + 3)));
  const [few, many] = [runs(a), runs(b)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  if (few.size < 5) return false;
  let shared = 0;
  for (const run of few) if (many.has(run)) shared += 1;
  return shared >= few.size * 0.8;
}

export function promptReplyFraming(o: {
  readonly maxBytes: number;
  readonly relevanceFloor: number | undefined;
  readonly idLength?: number;
  readonly notes?: string;
  readonly maxItems?: number;
}): { readonly whole: number; readonly cut: number; readonly enough: number } {
  const cellId = "0".repeat(Math.max(1, Math.floor(o.idLength ?? SAIHM_CELL_ID_LENGTH)));
  type Audit = Pick<AuditFacts, "cleared" | "floor" | "suppressed" | "windowKnown" | "maxBytes">;
  const fewest: Audit = { cleared: 1, floor: o.relevanceFloor, suppressed: 0, windowKnown: true, maxBytes: o.maxBytes };
  const bytesOf = (text: string, cut: number, id = cellId, a: Audit = fewest): number => {
    const ctx = buildInjectionContext([{ cellId: id, plaintext: modelSafeText(text), epoch: 0, tier: "memory", partial: cut > 0 }], o.notes === undefined ? undefined : modelSafeText(o.notes));
    const audit = auditLine({ channel: "turn", shown: 1, scopeName: undefined, ...a, cut, neutralized: ctx.neutralized, dropped: 0 });
    return Buffer.byteLength(`${audit}\n${ctx.prompt}`, "utf8");
  };
  const smallest = MIN_HOST_HEAD_BYTES + 1;
  const asked = Math.max(DEFAULT_HOST_OVERFETCH, Math.min(Math.max(1, Math.floor(o.maxItems ?? DEFAULT_HOST_TURN_ITEMS)), MAX_HOST_ITEMS));
  const floor = o.relevanceFloor !== undefined && String(o.relevanceFloor).length >= "off".length ? o.relevanceFloor : undefined;
  const most: Audit = { cleared: asked, floor, suppressed: asked, windowKnown: false, maxBytes: MAX_HOST_MAX_BYTES };
  const noteId = NOTE_NAME_MAX_BYTES - Buffer.byteLength(NOTE_EXTENSION, "utf8");
  const stem = "x".repeat(o.notes !== undefined ? noteId : Math.max(noteId, cellId.length));
  const where = o.notes !== undefined ? (): string => `read ${join(o.notes!, `${stem}${NOTE_EXTENSION}`)}` : undefined;
  const least = "x".repeat(Math.min(smallest, MIN_HOST_HEAD_BYTES));
  const enough = bytesOf(cutText(least, { bytes: NOTE_MAX_BYTES, exact: true }, stem, where), 1, fenceSafeId(stem), most);
  return { whole: bytesOf("", 0), cut: bytesOf(cutText(least, { bytes: smallest, exact: true }, cellId), 1), enough };
}

export class HostHookAdapter {
  private readonly windows = new Map<string, InjectionHistory>();
  private readonly shownWith = new Map<string, WindowPrompts>();
  private readonly held = new WeakMap<object, (finished: boolean) => void>();
  private readonly asked = new Map<string, number>();
  private readonly maxWindows: number;
  private readonly folder?: string;
  private readonly overfetch: number;
  private readonly compactCountOf: CompactCountOf;
  private readonly conversationOf: ConversationOf | undefined;
  readonly deadlineMs: number;

  constructor(private readonly opts: HostHookAdapterOptions) {
    this.maxWindows = posIntElse(opts.windows, DEFAULT_HOST_WINDOWS);
    if (opts.notesIn !== undefined) this.folder = modelSafeText(opts.notesIn);
    this.deadlineMs = hostDeadlineMs(opts.deadlineMs);
    this.overfetch = Math.min(posIntElse(opts.overfetch, DEFAULT_HOST_OVERFETCH), MAX_HOST_ITEMS);
    if (opts.compactCountOf !== undefined) {
      this.compactCountOf = opts.compactCountOf;
    } else {
      const counter = new TranscriptCompactionCounter();
      this.compactCountOf = (p, s, a) => counter.count(p, s, a);
    }
    if (opts.conversationOf !== undefined || opts.compactCountOf !== undefined) {
      this.conversationOf = opts.conversationOf;
    } else {
      const conversation = new TranscriptConversation();
      this.conversationOf = (p, s, asking) => conversation.now(p, s, asking);
    }
  }

  private turnOf(sessionId: string | undefined): HostTurn | undefined {
    let its: HostTurn | undefined;
    try {
      its = this.opts.turnFor?.(sessionId);
    } catch {
      its = undefined;
    }
    return its === undefined ? this.opts.turn : { ...this.opts.turn, ...its };
  }

  async handle(payload: unknown, arrival?: HostHookArrival): Promise<HostHookReply | undefined> {
    const called = performance.now();
    let at: unknown;
    let by: unknown;
    let reportsFlush = false;
    try {
      at = arrival?.arrivedAt;
      by = arrival?.replyBy;
      reportsFlush = arrival?.reportsFlush === true;
    } catch {
      at = undefined;
      by = undefined;
      reportsFlush = false;
    }
    const t0 = typeof at === "number" && Number.isFinite(at) && at <= called ? at : called;
    const replyBy = typeof by === "number" && Number.isFinite(by) ? by : Number.POSITIVE_INFINITY;
    let event: HostEvent | undefined;
    let unreadable = false;
    try {
      event = parseHostEvent(payload);
    } catch {
      event = undefined;
      unreadable = true;
    }
    if (event === undefined) {
      try {
        this.opts.onIgnored?.(unreadable ? { eventName: "other", outcome: "ignored", reason: "not-an-event" } : ignoredInput(payload));
      } catch { }
      return undefined;
    }
    const channel: HostChannel = event.kind === "prompt" ? "turn" : "action";
    const base = {
      channel,
      eventName: event.eventName,
      cue: "",
      cleared: 0, ranked: [] as readonly HostRankedMemory[], novel: 0, shown: 0, suppressed: 0, unrenderable: 0, belowFloor: 0,
      windowKnown: false, shownIds: [] as readonly string[], neutralized: false,
      injectedBytes: 0, shownBytes: [] as readonly number[], cut: 0, deferred: 0, maxBytes: null as number | null,
    };
    let asked: string | undefined;
    const observe = (r: Omit<HostTurnRecord, "elapsedMs">): void => {
      if (asked !== undefined && (r.outcome === "error" || r.reason === "late")) this.asked.delete(asked);
      try { this.opts.onTurn?.({ ...r, elapsedMs: Math.round(performance.now() - t0) }); } catch { }
    };
    try {
      const admit = this.opts.admitSession;
      if (typeof admit !== "function") { observe({ ...base, outcome: "off", reason: "no-session-binding" }); return undefined; }
      let admitted = false;
      try { admitted = admit(event) === true; } catch { admitted = false; }
      if (!admitted) { observe({ ...base, outcome: "off", reason: "foreign-session" }); return undefined; }
      const who = {
        ...(event.agentId !== undefined ? { agentId: event.agentId } : {}),
        ...(event.agentType !== undefined ? { agentType: event.agentType } : {}),
      };
      const cfg: HostTurn | undefined = channel === "turn" ? this.turnOf(event.sessionId) : this.opts.action;
      if (cfg?.enabled === false) { observe({ ...base, ...who, outcome: "off", reason: "disabled" }); return undefined; }
      const scope = cfg?.scope;
      if (channel === "action" && scope === undefined) { observe({ ...base, ...who, outcome: "off", reason: "no-scope" }); return undefined; }
      const cue = event.kind === "prompt"
        ? event.prompt
        : deriveActionCue({ name: event.toolName, input: event.toolInput }, this.opts.action?.cue);
      const scoped = { ...base, ...who, cue, ...(scope !== undefined ? { scope: scope.name } : {}) };
      if (cue.trim() === "") { observe({ ...scoped, outcome: "silent", reason: "empty-cue" }); return undefined; }
      const written = event.kind === "prompt" ? hostWrittenPrompt(cue) : undefined;
      if (written !== undefined) { observe({ ...scoped, outcome: "silent", reason: written }); return undefined; }

      if (event.kind === "prompt" && event.promptId !== undefined) {
        const key = JSON.stringify([event.sessionId, event.agentId, event.promptId, event.prompt]);
        if (this.askedTwice(key)) { observe({ ...scoped, outcome: "silent", reason: "asked-twice" }); return undefined; }
        asked = key;
      }

      const deadlineAt = Math.min(t0 + this.deadlineMs, replyBy);
      if (performance.now() > deadlineAt) { observe({ ...scoped, outcome: "silent", reason: "late" }); return undefined; }
      const fetchItems = Math.max(this.overfetch, Math.min(posIntElse(cfg?.maxItems, channel === "turn" ? DEFAULT_HOST_TURN_ITEMS : DEFAULT_HOST_ACTION_ITEMS), MAX_HOST_ITEMS));
      const raw = await beforeDeadline(this.opts.assemble(cue, { maxItems: fetchItems }, scope, channel, event.sessionId), deadlineAt);
      if (raw === LATE || performance.now() > deadlineAt) { observe({ ...scoped, outcome: "silent", reason: "late" }); return undefined; }
      const renderable = raw.injected.filter((m) => m.cellId !== "");
      const counts = {
        ...scoped,
        cleared: renderable.length,
        ranked: renderable.map((m): HostRankedMemory => ({ cellId: m.cellId, rank: m.rank, epoch: m.epoch, partial: m.partial })),
        unrenderable: raw.injected.length - renderable.length,
        belowFloor: raw.dropped.filter((d) => d.reason === "below-floor").length,
        ...(raw.relevanceFloor !== undefined ? { floor: raw.relevanceFloor } : {}),
        ...(raw.unlooked === true ? { unlooked: true as const } : {}),
      };
      const followed = event.agentId !== undefined ? undefined : this.conversationOf?.(event.transcriptPath, event.sessionId, event.promptId);
      if (renderable.length === 0) { observe({ ...counts, outcome: "silent", reason: "none-cleared" }); return undefined; }

      const windowId = injectionWindowId({
        ...(event.sessionId !== undefined ? { sessionId: event.sessionId } : {}),
        ...(event.agentId !== undefined ? { agentId: event.agentId } : {}),
        ...((): { compactCount?: number } => {
          const n = this.compactCountOf(event.transcriptPath, event.sessionId, event.agentId);
          return n !== undefined ? { compactCount: n } : {};
        })(),
      });
      let history = windowId === undefined ? undefined : this.windows.get(windowId);
      if (windowId !== undefined && history !== undefined) { this.windows.delete(windowId); this.windows.set(windowId, history); }
      const conversation = windowId === undefined ? undefined : followed;
      const takenBack = conversation?.takenBack;
      const words = event.kind === "prompt" ? promptWords(event.prompt) : undefined;
      let shownWith = windowId === undefined ? undefined : this.shownWith.get(windowId);
      const gone = new Map<string, boolean>();
      const left = (cellId: string): boolean => {
        const known = gone.get(cellId);
        if (known !== undefined) return known;
        const replies = shownWith?.of.get(cellId)?.replies ?? [];
        const out = replies.length > 0 && replies.every((reply) => (conversation?.holds(reply) ?? (reply.promptId === undefined || takenBack?.has(reply.promptId) !== true)) === false);
        gone.set(cellId, out);
        return out;
      };
      const cap = Math.min(posIntElse(cfg?.maxItems, channel === "turn" ? DEFAULT_HOST_TURN_ITEMS : DEFAULT_HOST_ACTION_ITEMS), MAX_HOST_ITEMS);
      const maxBytes = byteCap(cfg?.maxBytes);
      const again = new Set<string>();
      const had = (m: InjectedMemory): string | undefined => {
        const before = history?.shown?.[m.cellId];
        return typeof before === "string" && hasShown(m, before) && !left(m.cellId) && !again.has(m.cellId) ? before : undefined;
      };
      const near = withinReach(renderable, cap);
      const found = await passagesFor(raw, near, had, cap, maxBytes, deadlineAt), passageOf = new Map(found), around = new Map(found.around ?? []);
      if (windowId !== undefined && this.windows.get(windowId) !== history) {
        history = this.windows.get(windowId);
        shownWith = this.shownWith.get(windowId);
        gone.clear();
      }
      for (const m of near) {
        const before = history?.shown?.[m.cellId], its = around.get(m.cellId)?.also;
        if (its === undefined || typeof before !== "string" || left(m.cellId) || !hasShown(m, before)) continue;
        const news = its.filter((o) => !hasSeen(m, before, o.passage, true));
        if (!hasSeen(m, before, passageOf.get(m.cellId)!)) { around.set(m.cellId, { ...around.get(m.cellId), also: news }); continue; }
        if (news.length === 0) continue;
        const [{ passage, ...of }, ...also] = news as [Beside, ...Beside[]];
        passageOf.set(m.cellId, passage);
        around.set(m.cellId, { ...of, also });
      }
      const free = Math.min(posIntElse(cfg?.moreBytes, cfg?.moreBytes === undefined && cfg?.maxBytes === undefined ? ON_TOP : 0), ON_TOP, MAX_HOST_MAX_BYTES - maxBytes);
      let onTop = free > 0 ? free : near.some((m) => (around.get(m.cellId)?.also ?? []).length > 0) ? Math.min(ON_TOP, Math.max(0, maxBytes - ON_TOP) >> 2) : 0;
      const novelBut = (seenAgain: (cellId: string) => boolean): NoveltyDecision => selectNovel(near.map((m) => {
        const before = history?.shown?.[m.cellId];
        const passage = passageOf.get(m.cellId);
        return { cellId: m.cellId, version: typeof before === "string" && hasShown(m, before) && !seenAgain(m.cellId) && (passage === undefined || hasSeen(m, before, passage)) ? before : "" };
      }), history);
      let decision = novelBut(left);
      const guess = new Set<string>();
      if (decision.novel.length === 0 && takenBack !== undefined && shownWith !== undefined && words !== undefined && (shownWith.guess === undefined || shownWith.guess.some((id) => takenBack.has(id)))) {
        const alike = new Map<PromptWords, boolean>();
        decision = novelBut((cellId) => {
          const w = shownWith.of.get(cellId);
          if (w?.prompt === undefined) return false;
          if (!alike.has(w.prompt)) alike.set(w.prompt, samePrompt(w.prompt, words));
          if (alike.get(w.prompt) === true) {
            guess.add(w.replies.at(-1)?.promptId ?? "");
            again.add(cellId);
          }
          return alike.get(w.prompt)!;
        });
      }
      const taken = decision.novel.slice(0, cap);
      const funnel = { ...counts, ...(near.length < renderable.length ? { far: renderable.length - near.length } : {}), novel: decision.novel.length, suppressed: decision.suppressed.length, windowKnown: windowId !== undefined };
      if (taken.length === 0) { observe({ ...funnel, outcome: "silent", reason: "all-shown" }); return undefined; }

      const byId = new Map(renderable.map((m) => [m.cellId, m]));
      const sizes = new Map<object, Utf8Size>(), places = new Map<string, Place | undefined>();
      const placeIn = (m: { readonly cellId: string; readonly text: string }): Place | undefined => {
        if (!places.has(m.cellId)) places.set(m.cellId, passageOf.get(m.cellId) === undefined ? undefined : placeOf(m.text, passageOf.get(m.cellId)!, around.get(m.cellId)));
        return places.get(m.cellId);
      };
      const sizeOf = (m: { readonly text: string }): Utf8Size => {
        let s = sizes.get(m);
        if (s === undefined) {
          s = utf8SizeOf(m.text);
          sizes.set(m, s);
        }
        return s;
      };
      const tooBigRendering = { parts: new Map<string, Parts>(), ctx: { prompt: "", cellIds: [] as string[], blockCount: 0, neutralized: false, nonce: "" }, additionalContext: "", bytes: Number.POSITIVE_INFINITY, more: 0, cut: 0, head: undefined as number | undefined, texts: [] as string[], counted: [] as (number | undefined)[] };
      const render = (list: readonly InjectionCandidate[], head: number | undefined, empty = false) => {
        if (head === undefined && !empty) {
          let sum = 0;
          for (const c of list) {
            const m = byId.get(c.cellId);
            if (m === undefined) continue;
            if (m.text.length > maxBytes - sum || (sum += sizeOf(m).bytes) > maxBytes) return tooBigRendering;
          }
        }
        const parts = new Map<string, Parts>();
        const told = list.map((c) => {
          const m = byId.get(c.cellId), place = m === undefined || head === undefined || head === 0 || sizeOf(m).bytes <= head ? undefined : placeIn(m);
          return place === undefined ? 0 : partsOf(m!.text, head!, { ...place, also: [], length: 0 }, had(m!) !== undefined, BYTES, onTop, AS_SHOWN).more ?? 0;
        });
        let more = 0, toCome = told.reduce((a, b) => a + b, 0);
        const counted: (number | undefined)[] = [];
        const bodies: RecalledBody[] = list.flatMap((c, i) => {
          toCome -= told[i]!;
          const m = byId.get(c.cellId);
          if (m === undefined) return [];
          if (empty) {
            counted.push(0);
            return [{ cellId: fenceSafeId(m.cellId), plaintext: "", epoch: m.epoch, tier: m.tier, partial: false }];
          }
          const size = sizeOf(m);
          const whole = size.bytes;
          let text = m.text;
          if (head !== undefined && whole > head) {
            const its = partsOf(m.text, head, placeIn(m), had(m) !== undefined, BYTES, head === 0 ? 0 : Math.max(0, onTop - more - toCome), AS_SHOWN);
            parts.set(m.cellId, its);
            more += its.more ?? 0;
            text = cutText(shownParts(m.text, its), size, m.cellId, this.opts.wholeMemory);
          }
          const isWhole = text === m.text;
          const shownText = modelSafeText(text);
          counted.push(isWhole && shownText === text ? whole : undefined);
          return [{ cellId: fenceSafeId(m.cellId), plaintext: shownText, epoch: m.epoch, tier: m.tier, partial: m.partial || !isWhole }];
        });
        const ctx = buildInjectionContext(bodies, this.folder), cut = parts.size;
        const audit = auditLine({
          channel, shown: list.length, scopeName: scope?.name, cleared: renderable.length, floor: raw.relevanceFloor, suppressed: decision.suppressed.length,
          windowKnown: windowId !== undefined, cut, maxBytes: more === 0 ? maxBytes : maxBytes + free, neutralized: ctx.neutralized, dropped: raw.injected.length - renderable.length,
        });
        const additionalContext = ctx.prompt === "" ? "" : `${audit}\n${ctx.prompt}`;
        return { ctx, additionalContext, bytes: Buffer.byteLength(additionalContext, "utf8"), more, cut, texts: bodies.map((b) => b.plaintext), counted, parts };
      };

      let count = taken.length;
      if (count > 1 && render(taken, 0, true).bytes > maxBytes) {
        let lo = 1;
        let hi = count - 1;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (render(taken.slice(0, mid), 0, true).bytes > maxBytes) hi = mid - 1;
          else lo = mid;
        }
        count = lo;
      }
      let shown = taken.slice(0, count);
      let r = render(shown, undefined);
      const over = (x: typeof r): number => x.bytes - maxBytes - (free > 0 ? x.more : 0);
      if (over(r) > 0) {
        let tries = 0;
        while (over(r) > 0) {
          if (shown.length > 1 && Math.floor((maxBytes - render(shown, 0, true).bytes) / shown.length) < MIN_HOST_HEAD_BYTES) {
            shown = shown.slice(0, -1);
            r = render(shown, undefined);
            continue;
          }
          const fixed = render(shown, 0).bytes;
          let head = Math.floor((maxBytes - fixed) / shown.length);
          if (head < MIN_HOST_HEAD_BYTES) {
            if (shown.length > 1) { shown = shown.slice(0, -1); r = render(shown, undefined); continue; }
            observe({ ...funnel, outcome: "silent", reason: "over-budget", deferred: taken.length, maxBytes });
            return undefined;
          }
          if (free === 0) onTop = Math.max(0, Math.min(onTop, (head - MIN_HOST_HEAD_BYTES) * shown.length));
          const least = head - Math.ceil(onTop / shown.length);
          r = render(shown, head);
          while (over(r) > 0 && tries < 3) {
            tries += 1;
            head -= Math.ceil(over(r) / shown.length);
            if (free === 0 && tries === 3) head = Math.min(head, least);
            if (head < MIN_HOST_HEAD_BYTES) break;
            r = render(shown, head);
          }
          if (over(r) > 0 && free === 0 && onTop > 0) { onTop = 0; tries = 0; continue; }
          if (over(r) > 0) {
            if (shown.length > 1) { shown = shown.slice(0, -1); r = render(shown, undefined); tries = 0; continue; }
            observe({ ...funnel, outcome: "silent", reason: "over-budget", deferred: taken.length, maxBytes });
            return undefined;
          }
        }
      }
      if (r.ctx.prompt === "") { observe({ ...funnel, outcome: "silent", reason: "fence-empty" }); return undefined; }
      if (performance.now() > deadlineAt) { observe({ ...funnel, outcome: "silent", reason: "late" }); return undefined; }

      const shownIds = shown.map((c) => c.cellId);
      observe({
        ...funnel, outcome: "fired", shown: shown.length, shownIds, neutralized: r.ctx.neutralized,
        injectedBytes: r.bytes,
        shownBytes: r.texts.map((x, i) => r.counted[i] ?? Buffer.byteLength(x, "utf8")),
        cut: r.cut, deferred: taken.length - shown.length, maxBytes: r.more === 0 ? maxBytes : maxBytes + free,
      });
      const onScreen = shown;
      const versionOf = (cellId: string): string => versionShown(byId.get(cellId)!, r.parts.get(cellId), had(byId.get(cellId)!));
      const flushBase = { channel, eventName: event.eventName, ...who, shownIds };
      const record = (flushed: boolean): void => {
        const late = performance.now() > deadlineAt;
        if (windowId !== undefined && !late) {
          const now = this.windows.get(windowId);
          const recorded = selectNovel(onScreen.map(({ cellId }) => ({ cellId, version: versionOf(cellId) })), now);
          if (recorded.next !== undefined) this.remember(windowId, recorded.next);
          const prompts = this.shownWith.get(windowId);
          const given: ReplyRef = { nonce: r.ctx.nonce, at: performance.now(), ...(event.promptId !== undefined ? { promptId: event.promptId } : {}), ...(event.kind === "prompt" ? { prompt: promptKey(event.prompt) } : {}) };
          for (const { cellId } of onScreen) {
            const same = guess.size > 0 || now?.shown?.[cellId] === versionOf(cellId);
            const still = same ? (prompts?.of.get(cellId)?.replies ?? []).slice(1 - MAX_REPLIES_KEPT) : [];
            prompts?.of.set(cellId, { replies: [...still, given], ...(words !== undefined ? { prompt: words } : {}) });
          }
          if (guess.size > 0 && prompts !== undefined) prompts.guess = [...guess];
        }
        const outcome = windowId === undefined
          ? { recorded: false, reason: "no-window" as const }
          : late ? { recorded: false, reason: "late" as const } : { recorded: true };
        try { this.opts.onFlush?.({ ...flushBase, ...outcome, flushed, elapsedMs: Math.round(performance.now() - t0) }); } catch { }
      };
      const unfinished = (): void => {
        if (asked !== undefined) this.asked.delete(asked);
        try { this.opts.onFlush?.({ ...flushBase, recorded: false, reason: "write-unfinished", flushed: false, elapsedMs: Math.round(performance.now() - t0) }); } catch { }
      };
      const reply = hostReply(event.eventName, r.additionalContext);
      if (reportsFlush) this.held.set(reply, (finished) => (finished ? record(true) : unfinished()));
      else record(false);
      return reply;
    } catch {
      observe({ ...base, outcome: "error", reason: "fault" });
      return undefined;
    }
  }

  flushed(reply: HostHookReply<string>): void {
    try {
      const run = this.held.get(reply);
      if (run === undefined) return;
      this.held.delete(reply);
      run(true);
    } catch {
    }
  }

  unflushed(reply: HostHookReply<string>): void {
    try {
      const run = this.held.get(reply);
      if (run === undefined) return;
      this.held.delete(reply);
      run(false);
    } catch {
    }
  }

  private askedTwice(key: string): boolean {
    const now = performance.now();
    for (const [k, at] of this.asked) if (now - at > TWICE_MS) this.asked.delete(k); else break;
    if (this.asked.has(key)) return true;
    this.asked.set(key, now);
    return false;
  }

  private remember(windowId: string, history: InjectionHistory): void {
    this.windows.delete(windowId);
    this.windows.set(windowId, history);
    if (!this.shownWith.has(windowId)) this.shownWith.set(windowId, { of: new Map() });
    while (this.windows.size > this.maxWindows) {
      const oldest = this.windows.keys().next().value;
      if (oldest === undefined) break;
      this.windows.delete(oldest);
      this.shownWith.delete(oldest);
    }
  }
}
