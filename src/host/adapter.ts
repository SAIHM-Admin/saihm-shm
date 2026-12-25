import { createHash } from "node:crypto";
import { join } from "node:path";
import { buildInjectionContext, fenceSafeId } from "../answer/context.js";
import type { RecalledBody } from "../saihm_client/types.js";
import { deriveActionCue, type ActionCueOptions } from "../inject/action_cue.js";
import { typedAndPasted } from "../inject/prompt_cues.js";
import { selectNovel, type InjectionCandidate, type InjectionHistory, type NoveltyDecision } from "../inject/novelty.js";
import type { InjectionBudget, InjectionResult } from "../inject/proactive_injector.js";
import { injectionWindowId } from "../inject/window.js";
import type { Scope } from "../retrieval/scope.js";
import { TranscriptCompactionCounter, type CompactCountOf } from "./compaction.js";
import { TranscriptConversation, promptKey, type ConversationOf, type ReplyRef } from "./conversation.js";
import type { SessionAdmission } from "./sessions.js";
import { parseHostEvent, type HostEvent, type HostEventName } from "./event.js";
import { hostReply, type HostHookReply } from "./reply.js";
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

export interface HostHookAdapterOptions {
  readonly admitSession: SessionAdmission;
  readonly assemble: (cue: string, budget: InjectionBudget, scope: Scope | undefined, channel: HostChannel) => Promise<InjectionResult>;
  readonly wholeMemory?: (cellId: string) => string | undefined;
  readonly turn?: { readonly maxItems?: number; readonly maxBytes?: number; readonly scope?: Scope; readonly enabled?: boolean };
  readonly action?: { readonly maxItems?: number; readonly maxBytes?: number; readonly scope?: Scope; readonly enabled?: boolean; readonly cue?: ActionCueOptions };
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
  readonly reason?: "no-session-binding" | "foreign-session" | "empty-cue" | "system-notice" | "agent-report" | "disabled" | "no-scope" | "none-cleared" | "all-shown" | "fence-empty" | "over-budget" | "late" | "fault";
  readonly cue: string;
  readonly scope?: string;
  readonly cleared: number;
  readonly ranked: readonly HostRankedMemory[];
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

function utf8Head(text: string, n: number): string {
  const units = Math.max(0, n) + 1;
  const part = text.length > units ? text.slice(0, units) : text;
  const buf = Buffer.from(part, "utf8");
  if (buf.length <= n) return text;
  let end = Math.max(0, n);
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString("utf8");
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

function cutText(text: string, head: number, size: Utf8Size, cellId: string, wholeMemory?: (cellId: string) => string | undefined): string {
  let where: string | undefined;
  try { where = wholeMemory?.(cellId); } catch { where = undefined; }
  return `${utf8Head(text, head)}\n[… cut by SHM to fit this turn: ${size.exact ? "" : "at least "}${size.bytes} bytes in all; ${where ?? `recall cell ${cellId}`} for the whole memory]`;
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

function comparable(text: string): string {
  if (!/^---\r?\n/.test(text)) return text;
  const end = text.indexOf("\n---", 3);
  return end < 0 ? text : text.slice(0, end).replace(/\nupdated:[^\n]*/gi, "") + text.slice(end);
}
const digestOf = (text: string): string => createHash("sha256").update(text).digest("base64url");

function versionShown(m: { readonly text: string; readonly epoch: number; readonly partial?: boolean }, kept: number | undefined): string {
  if (m.partial === true) return `${m.epoch}`;
  const text = comparable(m.text);
  const n = kept === undefined ? text.length : Math.max(0, kept - (m.text.length - text.length));
  return `${m.epoch}:${digestOf(text.slice(0, n))}:${n}:${kept === undefined ? "whole" : "cut"}`;
}

function hasShown(m: { readonly text: string; readonly epoch: number; readonly partial?: boolean }, version: string): boolean {
  const [hour, digest, n, how] = version.split(":");
  if (m.partial === true) return hour === String(m.epoch);
  if (digest === undefined) return false;
  const text = comparable(m.text);
  const chars = Number(n);
  return (how === "cut" ? text.length >= chars : text.length === chars) && digestOf(text.slice(0, chars)) === digest;
}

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
    const ctx = buildInjectionContext([{ cellId: id, plaintext: modelSafeText(text), epoch: 0, tier: "memory", partial: cut > 0 }]);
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
  const enough = bytesOf(cutText("x".repeat(smallest), MIN_HOST_HEAD_BYTES, { bytes: NOTE_MAX_BYTES, exact: true }, stem, where), 1, fenceSafeId(stem), most);
  return { whole: bytesOf("", 0), cut: bytesOf(cutText("x".repeat(smallest), MIN_HOST_HEAD_BYTES, { bytes: smallest, exact: true }, cellId), 1), enough };
}

export class HostHookAdapter {
  private readonly windows = new Map<string, InjectionHistory>();
  private readonly shownWith = new Map<string, WindowPrompts>();
  private readonly held = new WeakMap<object, (finished: boolean) => void>();
  private readonly maxWindows: number;
  private readonly overfetch: number;
  private readonly compactCountOf: CompactCountOf;
  private readonly conversationOf: ConversationOf | undefined;
  readonly deadlineMs: number;

  constructor(private readonly opts: HostHookAdapterOptions) {
    this.maxWindows = posIntElse(opts.windows, DEFAULT_HOST_WINDOWS);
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
    const observe = (r: Omit<HostTurnRecord, "elapsedMs">): void => {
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
      const cfg = channel === "turn" ? this.opts.turn : this.opts.action;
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

      const deadlineAt = Math.min(t0 + this.deadlineMs, replyBy);
      if (performance.now() > deadlineAt) { observe({ ...scoped, outcome: "silent", reason: "late" }); return undefined; }
      const fetchItems = Math.max(this.overfetch, Math.min(posIntElse(cfg?.maxItems, channel === "turn" ? DEFAULT_HOST_TURN_ITEMS : DEFAULT_HOST_ACTION_ITEMS), MAX_HOST_ITEMS));
      const raw = await beforeDeadline(this.opts.assemble(cue, { maxItems: fetchItems }, scope, channel), deadlineAt);
      if (raw === LATE || performance.now() > deadlineAt) { observe({ ...scoped, outcome: "silent", reason: "late" }); return undefined; }
      const renderable = raw.injected.filter((m) => m.cellId !== "");
      const counts = {
        ...scoped,
        cleared: renderable.length,
        ranked: renderable.map((m): HostRankedMemory => ({ cellId: m.cellId, rank: m.rank, epoch: m.epoch, partial: m.partial })),
        unrenderable: raw.injected.length - renderable.length,
        belowFloor: raw.dropped.filter((d) => d.reason === "below-floor").length,
        ...(raw.relevanceFloor !== undefined ? { floor: raw.relevanceFloor } : {}),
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
      const history = windowId === undefined ? undefined : this.windows.get(windowId);
      if (windowId !== undefined && history !== undefined) { this.windows.delete(windowId); this.windows.set(windowId, history); }
      const conversation = windowId === undefined ? undefined : followed;
      const takenBack = conversation?.takenBack;
      const words = event.kind === "prompt" ? promptWords(event.prompt) : undefined;
      const shownWith = windowId === undefined ? undefined : this.shownWith.get(windowId);
      const left = (cellId: string): boolean => {
        const replies = shownWith?.of.get(cellId)?.replies ?? [];
        return replies.length > 0 && replies.every((reply) => (conversation?.holds(reply) ?? (reply.promptId === undefined || takenBack?.has(reply.promptId) !== true)) === false);
      };
      const novelBut = (seenAgain: (cellId: string) => boolean): NoveltyDecision => selectNovel(renderable.map((m) => {
        const before = history?.shown?.[m.cellId];
        return { cellId: m.cellId, version: typeof before === "string" && hasShown(m, before) && !seenAgain(m.cellId) ? before : "" };
      }), history);
      let decision = novelBut(left);
      const guess = new Set<string>();
      if (decision.novel.length === 0 && takenBack !== undefined && shownWith !== undefined && words !== undefined && (shownWith.guess === undefined || shownWith.guess.some((id) => takenBack.has(id)))) {
        const alike = new Map<PromptWords, boolean>();
        decision = novelBut((cellId) => {
          const w = shownWith.of.get(cellId);
          if (w?.prompt === undefined) return false;
          if (!alike.has(w.prompt)) alike.set(w.prompt, samePrompt(w.prompt, words));
          if (alike.get(w.prompt) === true) guess.add(w.replies.at(-1)?.promptId ?? "");
          return alike.get(w.prompt)!;
        });
      }
      const cap = Math.min(posIntElse(cfg?.maxItems, channel === "turn" ? DEFAULT_HOST_TURN_ITEMS : DEFAULT_HOST_ACTION_ITEMS), MAX_HOST_ITEMS);
      const taken = decision.novel.slice(0, cap);
      const funnel = { ...counts, novel: decision.novel.length, suppressed: decision.suppressed.length, windowKnown: windowId !== undefined };
      if (taken.length === 0) { observe({ ...funnel, outcome: "silent", reason: "all-shown" }); return undefined; }

      const byId = new Map(renderable.map((m) => [m.cellId, m]));
      const sizes = new Map<object, Utf8Size>();
      const sizeOf = (m: { readonly text: string }): Utf8Size => {
        let s = sizes.get(m);
        if (s === undefined) {
          s = utf8SizeOf(m.text);
          sizes.set(m, s);
        }
        return s;
      };
      const maxBytes = byteCap(cfg?.maxBytes);
      const tooBigRendering = { ctx: { prompt: "", cellIds: [] as string[], blockCount: 0, neutralized: false, nonce: "" }, additionalContext: "", bytes: Number.POSITIVE_INFINITY, cut: 0, head: undefined as number | undefined, texts: [] as string[], counted: [] as (number | undefined)[] };
      const render = (list: readonly InjectionCandidate[], head: number | undefined, empty = false) => {
        if (head === undefined && !empty) {
          let sum = 0;
          for (const c of list) {
            const m = byId.get(c.cellId);
            if (m === undefined) continue;
            if (m.text.length > maxBytes - sum || (sum += sizeOf(m).bytes) > maxBytes) return tooBigRendering;
          }
        }
        let cut = 0;
        const counted: (number | undefined)[] = [];
        const bodies: RecalledBody[] = list.flatMap((c) => {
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
            cut += 1;
            text = cutText(m.text, head, size, m.cellId, this.opts.wholeMemory);
          }
          const isWhole = text === m.text;
          const shownText = modelSafeText(text);
          counted.push(isWhole && shownText === text ? whole : undefined);
          return [{ cellId: fenceSafeId(m.cellId), plaintext: shownText, epoch: m.epoch, tier: m.tier, partial: m.partial || !isWhole }];
        });
        const ctx = buildInjectionContext(bodies);
        const audit = auditLine({
          channel, shown: list.length, scopeName: scope?.name, cleared: renderable.length, floor: raw.relevanceFloor, suppressed: decision.suppressed.length,
          windowKnown: windowId !== undefined, cut, maxBytes, neutralized: ctx.neutralized, dropped: raw.injected.length - renderable.length,
        });
        const additionalContext = ctx.prompt === "" ? "" : `${audit}\n${ctx.prompt}`;
        return { ctx, additionalContext, bytes: Buffer.byteLength(additionalContext, "utf8"), cut, texts: bodies.map((b) => b.plaintext), counted, head };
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
      if (r.bytes > maxBytes) {
        let tries = 0;
        while (r.bytes > maxBytes) {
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
          r = render(shown, head);
          while (r.bytes > maxBytes && tries < 3) {
            tries += 1;
            head -= Math.ceil((r.bytes - maxBytes) / shown.length);
            if (head < MIN_HOST_HEAD_BYTES) break;
            r = render(shown, head);
          }
          if (r.bytes > maxBytes) {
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
        cut: r.cut, deferred: taken.length - shown.length, maxBytes,
      });
      const onScreen = shown;
      const keptOf = (m: { readonly text: string }): number | undefined => (r.head !== undefined && sizeOf(m).bytes > r.head ? utf8Head(m.text, r.head).length : undefined);
      const flushBase = { channel, eventName: event.eventName, ...who, shownIds };
      const record = (flushed: boolean): void => {
        const late = performance.now() > deadlineAt;
        if (windowId !== undefined && !late) {
          const now = this.windows.get(windowId);
          const recorded = selectNovel(onScreen.map(({ cellId }) => ({ cellId, version: versionShown(byId.get(cellId)!, keptOf(byId.get(cellId)!)) })), now);
          if (recorded.next !== undefined) this.remember(windowId, recorded.next);
          const prompts = this.shownWith.get(windowId);
          const given: ReplyRef = { nonce: r.ctx.nonce, at: performance.now(), ...(event.promptId !== undefined ? { promptId: event.promptId } : {}), ...(event.kind === "prompt" ? { prompt: promptKey(event.prompt) } : {}) };
          for (const { cellId } of onScreen) {
            const same = guess.size > 0 || now?.shown?.[cellId] === versionShown(byId.get(cellId)!, keptOf(byId.get(cellId)!));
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
