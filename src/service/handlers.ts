import type { ResidentSession, ResidentHealth } from "./resident.js";
import { promptCues } from "../inject/prompt_cues.js";
import type { InjectionBudget, InjectionResult } from "../inject/proactive_injector.js";
import { deriveActionCue, type PendingAction } from "../inject/action_cue.js";
import type { Scope, ScopeSpec } from "../retrieval/scope.js";
import type { MemorySession, WorkstreamAccount } from "../session/memory_session.js";
import { DEFAULT_ANSWER_CONFIG, type Around, type Passages, type RankRetriever } from "../answer/answer_layer.js";
import { CHARACTERS, MOST_OTHERS, ON_TOP, partsOf, placeOf, shownParts } from "../inject/parts.js";
import { ANSWERS, answering, UNSAID, firstOf, placed } from "../retrieval/inside.js";
import type { RankedHit } from "../retrieval/semantic.js";
import { SessionClosedError } from "../retrieval/session_closed.js";
import { LatencyRecorder, SERVICE_TIERS, evaluateServiceLevel, evaluateTierLevel, type ServiceLevel, type ServiceLevelVerdict, type TierLevelVerdict } from "./service_level.js";
import type { Tier } from "../tiers/membership.js";
import { readNow, type BodyNow } from "../answer/bodies_now.js";
import type { RecalledBody } from "../saihm_client/types.js";

export class ServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ServiceError";
  }
}

export interface ServiceOptions {
  readonly guidanceScope?: Scope;
  readonly preact?: boolean;
  readonly bodyNow?: BodyNow;
  readonly injectBudget?: InjectionBudget;
  readonly relevanceFloor?: number;
  readonly preactBudget?: InjectionBudget;
  readonly nowEpoch?: () => number;
  readonly serviceLevels?: Readonly<Record<string, ServiceLevel>>;
  readonly latencyCapacity?: number;
  readonly tierLevels?: Readonly<Partial<Record<Tier, ServiceLevel>>>;
  readonly tierLatency?: LatencyRecorder;
}

export type ServiceHealth = ResidentHealth & { readonly serviceLevels?: readonly ServiceLevelVerdict[]; readonly tierLevels?: readonly TierLevelVerdict[] };

export const RECALL_TEXT_MAX_K = 20;
export const RECALL_TEXT_MAX_CHARS = 2000;
export const RECALL_TEXT_ON_TOP = ON_TOP;
const RECALL_SPARE = 50;

export interface RecallRequest {
  readonly q: string;
  readonly k?: number;
  readonly asOfEpoch?: number;
  readonly text?: boolean;
}

export interface RecallHit {
  readonly cellId: string;
  readonly rank: number;
  readonly score?: number;
  readonly derived?: true;
  readonly supersededBy?: string;
  readonly retiredBy?: string;
  readonly text?: string;
  readonly more?: number;
  readonly truncated?: true;
  readonly passage?: string;
  readonly others?: readonly string[];
  readonly partial?: true;
  readonly textUnavailable?: "unavailable" | "fetch-failed";
  readonly textUnavailableCause?: string;
}

export interface RecallResponse {
  readonly q: string;
  readonly k: number;
  readonly ms: number;
  readonly hits: readonly RecallHit[];
  readonly detailed: boolean;
  readonly text?: true;
}

export function parseRecallTextFlag(values: readonly string[]): boolean | undefined {
  if (values.length === 0) return undefined;
  if (values.length > 1) throw new ServiceError(400, "text given more than once");
  if (values[0] === "1") return true;
  if (values[0] === "0") return false;
  throw new ServiceError(400, "text must be 1 or 0");
}

async function withTexts(session: Pick<MemorySession, "bodies" | "bus">, hits: readonly RecallHit[], passages: Passages): Promise<RecallHit[]> {
  const erasedDuring = new Set<string>();
  const unsubscribe = session.bus.subscribeOwn((cellId) => {
    erasedDuring.add(cellId);
  });
  let fetched: readonly RecalledBody[];
  try {
    fetched = await session.bodies.fetchByIds([...new Set(hits.map((h) => h.cellId))]);
  } catch (e) {
    let name = "";
    try {
      const n: unknown = e instanceof Error ? e.name : undefined;
      if (typeof n === "string") name = n;
    } catch {
    }
    const cause = /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : "Error";
    return hits.map((h) => ({ ...h, textUnavailable: "fetch-failed" as const, textUnavailableCause: cause }));
  } finally {
    unsubscribe();
  }
  const byId = new Map<string, RecalledBody>();
  for (const b of Array.isArray(fetched) ? fetched : []) {
    if (typeof b === "object" && b !== null && typeof b.cellId === "string" && !byId.has(b.cellId)) byId.set(b.cellId, b);
  }
  return hits.map((h) => {
    const b = byId.get(h.cellId);
    if (b === undefined || typeof b.plaintext !== "string" || erasedDuring.has(h.cellId)) return { ...h, textUnavailable: "unavailable" as const };
    return { ...h, ...recallText(b.plaintext, passages.get(h.cellId), passages.around?.get(h.cellId)), ...(b.partial === true ? { partial: true as const } : {}) };
  });
}

function recallText(text: string, passage: string | undefined, around?: Around): Pick<RecallHit, "text" | "more" | "truncated" | "passage" | "others"> {
  const cut = Array.from(text.slice(0, 2 * (RECALL_TEXT_MAX_CHARS + 1))).length > RECALL_TEXT_MAX_CHARS;
  const others = (around?.also ?? []).map((o) => o.passage).filter((o) => text.includes(o)).slice(0, MOST_OTHERS), said = passage !== undefined && text.includes(passage) ? { passage, ...(others.length === 0 ? {} : { others }) } : {};
  if (!cut) return { text, ...said };
  const its = partsOf(text, RECALL_TEXT_MAX_CHARS, passage === undefined ? undefined : placeOf(text, passage, around), false, CHARACTERS, RECALL_TEXT_ON_TOP);
  return { text: shownParts(text, its), ...(its.more === undefined ? {} : { more: its.more }), truncated: true, ...said };
}

const orNone = <T>(look: Promise<readonly T[]>): Promise<readonly T[]> => look.catch((err: unknown) => {
  if (err instanceof SessionClosedError) throw err;
  return [];
});

type Found = Map<string, string> & { readonly around: Map<string, Around> };
const noneYet = (): Found => Object.assign(new Map<string, string>(), { around: new Map<string, Around>() });
function put(to: Found, cellId: string, passage: string, around: Around | undefined): void {
  to.set(cellId, passage);
  if (around !== undefined) to.around.set(cellId, around);
  else to.around.delete(cellId);
}

async function withInside(session: Pick<MemorySession, "answerRetriever" | "retriever">, q: string, hits: readonly RankedHit[], opts: { readonly asOfEpoch?: number }, by: Found): Promise<readonly RankedHit[]> {
  const rr = session.answerRetriever, best = hits[0]?.score;
  if (rr.inside === undefined || best === undefined || best >= UNSAID) return hits;
  const order = hits.map((h) => h.cellId), byId = new Map(hits.map((h) => [h.cellId, h]));
  const found = await orNone(rr.inside(q, { ...opts, also: firstOf(order) }));
  const { order: all, came } = placed(order, (id) => byId.get(id)?.score ?? -Infinity, found, -Infinity);
  for (const h of session.retriever.hitsOf(new Set(came.map((c) => c.cellId).filter((id) => !byId.has(id))), opts)) byId.set(h.cellId, h);
  for (const { cellId, passage, around } of came) if (!by.has(cellId)) put(by, cellId, passage, around);
  for (const { cellId, score } of found) {
    const hit = byId.get(cellId);
    if (hit !== undefined && (score >= ANSWERS || by.has(cellId))) byId.set(cellId, { ...hit, score: Math.max(score, hit.score ?? -Infinity) });
  }
  return all.flatMap((id) => byId.get(id) ?? []);
}

const RECALL_PASSAGES = 30;
const RECALL_EACH = 5;

async function passagesOf(rr: RankRetriever, q: string, cellIds: readonly string[], opts: { readonly asOfEpoch?: number }): Promise<Passages> {
  if (rr.inside === undefined || cellIds.length === 0) return noneYet();
  return answering(await orNone(rr.inside(q, { ...opts, among: new Set(cellIds), each: Math.min(RECALL_EACH, Math.ceil(RECALL_PASSAGES / cellIds.length)), pool: RECALL_PASSAGES })));
}

export interface PreactRequest {
  readonly name: string;
  readonly input: unknown;
}

export interface PreactResponse {
  readonly cue: string;
  readonly result: InjectionResult;
  readonly rendered: string;
}

export interface ThreadsResponse {
  readonly threads: readonly { readonly slug: string; readonly members: number; readonly status: string | null }[];
  readonly scope?: string;
}

export function renderInjectionText(r: InjectionResult): string {
  if (r.injected.length === 0) return "";
  const lines = r.injected.map((m) => `[${m.cellId}] ${m.text.replace(/\s+/g, " ").trim()}`);
  return lines.join("\n");
}

const nonEmpty = (s: unknown, what: string): string => {
  if (typeof s !== "string" || s.trim() === "") throw new ServiceError(400, `missing ${what}`);
  return s.trim();
};

const SPEC_DIMENSIONS = ["threads", "kinds", "namespaces", "cellIds"] as const;

export function parseScopeSpec(raw: unknown): ScopeSpec {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new ServiceError(400, "spec must be an object");
  const o = raw as Record<string, unknown>;
  for (const key of Object.keys(o)) {
    if (key !== "name" && !(SPEC_DIMENSIONS as readonly string[]).includes(key)) {
      throw new ServiceError(400, `spec: unknown key \`${key}\` — a dimension that is not read would leave the scope wider than written`);
    }
  }
  if (o["name"] !== undefined && typeof o["name"] !== "string") throw new ServiceError(400, "spec.name must be a string");
  const out: Record<string, unknown> = {};
  if (typeof o["name"] === "string") out["name"] = o["name"];
  for (const dim of SPEC_DIMENSIONS) {
    const v = o[dim];
    if (v === undefined) continue;
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && x.trim() !== "")) {
      throw new ServiceError(400, `spec.${dim} must be a list of non-empty strings`);
    }
    out[dim] = [...(v as string[])];
  }
  if (!SPEC_DIMENSIONS.some((dim) => dim in out)) {
    throw new ServiceError(400, "spec names no dimension (threads, kinds, namespaces, cellIds) — send no spec at all for an unscoped read");
  }
  return out as ScopeSpec;
}

const INJECT_CUE_TIME_MS = 1_000;

export class ServiceHandlers {
  readonly latency: LatencyRecorder;

  constructor(
    private readonly resident: ResidentSession,
    private readonly opts: ServiceOptions = {},
  ) {
    this.latency = new LatencyRecorder(opts.latencyCapacity ?? 512);
    if (opts.tierLevels !== undefined) {
      const unknown = Object.keys(opts.tierLevels).filter((t) => !(SERVICE_TIERS as readonly string[]).includes(t));
      if (unknown.length > 0) throw new Error(`ServiceHandlers: tierLevels names unknown tier ${unknown.map((t) => JSON.stringify(t)).join(", ")} (the tiers are ${SERVICE_TIERS.join(", ")})`);
      if (opts.tierLatency === undefined) throw new Error("ServiceHandlers: tierLevels declared without tierLatency — pass the recorder the sessions were opened with");
    }
  }

  health(): ServiceHealth {
    const base = this.resident.health();
    const levels = this.opts.serviceLevels;
    const tierLevels = this.opts.tierLevels;
    const tierLatency = this.opts.tierLatency;
    if (levels === undefined && tierLevels === undefined) return base;
    const routeVerdicts =
      levels === undefined
        ? undefined
        : Object.keys(levels)
            .sort()
            .map((route) => evaluateServiceLevel(route, levels[route]!, this.latency.stats(route)));
    const tierVerdicts =
      tierLevels === undefined || tierLatency === undefined
        ? undefined
        : SERVICE_TIERS.filter((t) => tierLevels[t] !== undefined).map((t) => evaluateTierLevel(t, tierLevels[t]!, tierLatency.stats(t)));
    return { ...base, ...(routeVerdicts !== undefined ? { serviceLevels: routeVerdicts } : {}), ...(tierVerdicts !== undefined ? { tierLevels: tierVerdicts } : {}) };
  }

  private async timed<T>(route: string, body: () => Promise<T>): Promise<T> {
    const t0 = performance.now();
    try {
      return await body();
    } finally {
      this.latency.record(route, performance.now() - t0);
    }
  }

  async recall(req: RecallRequest): Promise<RecallResponse> {
    return this.timed(req.text === true ? "recall-text" : "recall", () => this.recallBody(req));
  }

  private async recallBody(req: RecallRequest): Promise<RecallResponse> {
    const q = nonEmpty(req.q, "q");
    const k = Number.isFinite(req.k) && (req.k as number) >= 1 ? Math.floor(req.k as number) : DEFAULT_ANSWER_CONFIG.topK;
    if (req.text !== undefined && typeof req.text !== "boolean") throw new ServiceError(400, "text must be true or false");
    const withText = req.text === true;
    if (withText && k > RECALL_TEXT_MAX_K) throw new ServiceError(400, `k must be at most ${RECALL_TEXT_MAX_K} when text is asked for`);
    return this.resident.use(async (session) => {
      const t0 = Date.now();
      const selOpts = { ...(req.asOfEpoch !== undefined ? { asOfEpoch: req.asOfEpoch } : {}) };
      const rr = session.answerRetriever;
      const detailed = typeof rr.selectDetailed === "function";
      const by = noneYet();
      const ranked = async (maxK: number): Promise<RecallHit[]> => {
        if (typeof rr.selectDetailed !== "function") return (await rr.select(q, { ...selOpts, maxK })).map((cellId, i) => ({ cellId, rank: i + 1 }));
        const hits = await rr.selectDetailed(q, { ...selOpts, maxK });
        return (await withInside(session, q, hits, selOpts, by)).slice(0, maxK).map((h, i) => ({
          cellId: h.cellId,
          rank: i + 1,
          ...(h.score !== undefined ? { score: Math.round(h.score * 100) / 100 } : {}),
          ...(h.derived === true ? { derived: true as const } : {}),
          ...(h.supersededBy !== undefined ? { supersededBy: h.supersededBy } : {}),
          ...(h.retiredBy !== undefined ? { retiredBy: h.retiredBy } : {}),
        }));
      };
      const hits = await ranked(k);
      const ms = Date.now() - t0;
      if (!withText) return { q, k, ms, detailed, hits };
      const texts = async (some: readonly RecallHit[]): Promise<RecallHit[]> => {
        const its = await passagesOf(rr, q, some.slice(0, RECALL_TEXT_MAX_K).map((h) => h.cellId), selOpts), all = noneYet();
        for (const found of [by, its]) for (const [cellId, passage] of found) put(all, cellId, passage, found.around?.get(cellId));
        return this.textsOf(session, some, all);
      };
      let shown = await texts(hits.slice(0, k));
      if (shown.length < k && hits.length >= k) shown = (await texts(await ranked(k + RECALL_SPARE))).slice(0, k);
      return { q, k, ms, detailed, hits: shown, text: true };
    });
  }

  private async textsOf(session: MemorySession, hits: readonly RecallHit[], passages: Passages): Promise<RecallHit[]> {
    const { bodyNow } = this.opts;
    if (bodyNow === undefined) return withTexts(session, hits, passages);
    const { now, unread } = await readNow(hits.map((h) => h.cellId), bodyNow);
    const kept = unread.size === 0 ? [] : await withTexts(session, hits.filter((h) => unread.has(h.cellId)), passages);
    const shown = hits.flatMap((h) => {
      const body = now.get(h.cellId);
      return body !== undefined ? [{ ...h, ...recallText(body.plaintext, passages.get(h.cellId), passages.around?.get(h.cellId)) }] : kept.filter((x) => x.cellId === h.cellId).slice(0, 1);
    });
    return shown.map((h, i) => ({ ...h, rank: i + 1 }));
  }

  private injectorOptions(budget: InjectionBudget | undefined): { budget?: InjectionBudget; relevanceFloor?: number; bodyNow?: BodyNow } {
    const { relevanceFloor, bodyNow } = this.opts;
    return { ...(budget !== undefined ? { budget } : {}), ...(relevanceFloor !== undefined ? { relevanceFloor } : {}), ...(bodyNow !== undefined ? { bodyNow } : {}) };
  }

  async inject(req: { readonly taskContext: string; readonly budget?: InjectionBudget }): Promise<InjectionResult> {
    return this.timed("inject", async () => {
      const task = nonEmpty(req.taskContext, "taskContext");
      const budget = req.budget ?? this.opts.injectBudget;
      return this.resident.use((session) => session.proactiveInjector({ ...this.injectorOptions(budget), deriveCue: promptCues, cueTimeMs: INJECT_CUE_TIME_MS }).assemble(task));
    });
  }

  async preact(req: PreactRequest): Promise<PreactResponse | undefined> {
    return this.timed("preact", async () => {
      if (this.opts.preact === false || this.opts.guidanceScope === undefined) return undefined;
      const cue = deriveActionCue(req as PendingAction);
      if (cue === "") return undefined;
      const budget = this.opts.preactBudget;
      const result = await this.resident.use((session) =>
        session.proactiveInjector(this.injectorOptions(budget)).assemble(cue, undefined, undefined, this.opts.guidanceScope),
      );
      if (result.injected.length === 0) return undefined;
      return { cue, result, rendered: renderInjectionText(result) };
    });
  }

  async threads(req: { readonly spec?: ScopeSpec } = {}): Promise<ThreadsResponse> {
    return this.timed("threads", async () => {
      const spec = req.spec === undefined ? undefined : parseScopeSpec(req.spec);
      return this.resident.use(async (session) => {
        const under = spec === undefined ? {} : { scope: session.scope(spec) };
        const rows = [...session.threads(under).entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([slug, members]) => ({ slug, members, status: session.thread(slug, under).status ?? null }));
        return under.scope === undefined ? { threads: rows } : { threads: rows, scope: under.scope.name };
      });
    });
  }

  async thread(req: { readonly slug: string; readonly spec?: ScopeSpec }): Promise<WorkstreamAccount> {
    return this.timed("thread", async () => {
      const slug = nonEmpty(req.slug, "slug");
      const spec = req.spec === undefined ? undefined : parseScopeSpec(req.spec);
      const nowEpoch = this.opts.nowEpoch !== undefined ? this.opts.nowEpoch() : Math.floor(Date.now() / 3_600_000);
      return this.resident.use(async (session) => session.thread(slug, spec === undefined ? { nowEpoch } : { nowEpoch, scope: session.scope(spec) }));
    });
  }

  async census(spec: ScopeSpec): Promise<{ readonly scope: string; readonly admitted: number; readonly excluded: number; readonly total: number }> {
    return this.timed("census", async () => {
      const checked = parseScopeSpec(spec);
      return this.resident.use(async (session) => {
        const scope = session.scope(checked);
        return { scope: scope.name, ...session.census(scope) };
      });
    });
  }
}
