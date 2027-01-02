import type { ResidentSession, ResidentHealth } from "./resident.js";
import { promptCues } from "../inject/prompt_cues.js";
import { RECALL_TEXT_K, RECALL_TEXT_MAX_CHARS, RECALL_TEXT_MAX_K, RECALL_TEXT_ON_TOP } from "./recall_limits.js";
export { RECALL_TEXT_K, RECALL_TEXT_MAX_CHARS, RECALL_TEXT_MAX_K, RECALL_TEXT_ON_TOP } from "./recall_limits.js";
import type { InjectionBudget, InjectionResult } from "../inject/proactive_injector.js";
import { deriveActionCue, type PendingAction } from "../inject/action_cue.js";
import type { Scope, ScopeSpec } from "../retrieval/scope.js";
import { composeScopes } from "../retrieval/scope.js";
import type { MemorySession, WorkstreamAccount } from "../session/memory_session.js";
import { DEFAULT_ANSWER_CONFIG, type Around, type Passages, type RankRetriever } from "../answer/answer_layer.js";
import { CHARACTERS, MOST_OTHERS, ON_TOP, partsOf, placeOf, shownParts } from "../inject/parts.js";
import { ANSWERS, answering, asksInside, UNSAID, firstOf, placedByYear } from "../retrieval/inside.js";
import { inForce } from "../retrieval/replaced.js";
import { threadKey, threadName } from "../retrieval/thread_lifecycle.js";
import { daysAsked, nearestAmong } from "../retrieval/days.js";
import type { RankedHit } from "../retrieval/semantic.js";
import { SessionClosedError } from "../retrieval/session_closed.js";
import { LatencyRecorder, SERVICE_TIERS, evaluateServiceLevel, evaluateTierLevel, type ServiceLevel, type ServiceLevelVerdict, type TierLevelVerdict } from "./service_level.js";
import type { Tier } from "../tiers/membership.js";
import { readNow, type BodyNow } from "../answer/bodies_now.js";
import type { RecalledBody } from "../saihm_client/types.js";
import type { StampLookup } from "../retrieval/thread_lifecycle.js";
import { RecipeError, SERVICE_RECIPES, type ServiceLevers } from "../levers/recipes.js";
import { dayOf } from "../adapter/epoch.js";
import { choiceOf, effectOf, SessionRecipes, type InEffect } from "./session_recipes.js";
import { byBoth, mapLines, pathOf, provenanceOf, sharedOut, together, workstreamsOf, type Pointed, type WorkstreamNow, MOST_FOLLOWED, MOST_POINTED, partOf, pointersIn } from "./by_recipe.js";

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
  readonly recipes?: SessionRecipes;
  readonly promptsSet?: { readonly items?: number; readonly bytes?: number };
  readonly stampOf?: StampLookup;
  readonly changedAt?: (cellId: string) => number | undefined;
  readonly mayShow?: (cellId: string) => boolean;
}

export type ServiceHealth = ResidentHealth & { readonly serviceLevels?: readonly ServiceLevelVerdict[]; readonly tierLevels?: readonly TierLevelVerdict[] };

const RECALL_SPARE = 50;

export interface RecallRequest {
  readonly q: string;
  readonly k?: number;
  readonly asOfEpoch?: number;
  readonly text?: boolean;
  readonly recipe?: unknown;
  readonly levers?: unknown;
  readonly workstream?: unknown;
  readonly session?: string;
}

export interface RecallHit {
  readonly cellId: string;
  readonly rank: number;
  readonly score?: number;
  readonly saihm?: true;
  readonly undated?: true;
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
  readonly changedLater?: string;
  readonly changed?: string;
  readonly sources?: readonly string[];
  readonly workstream?: string;
}

export interface RecallResponse {
  readonly q: string;
  readonly k: number;
  readonly ms: number;
  readonly hits: readonly RecallHit[];
  readonly detailed: boolean;
  readonly text?: true;
  readonly recipe: string;
  readonly workstream?: string;
  readonly workstreams?: readonly WorkstreamNow[];
  readonly pointed?: readonly Pointed[];
  readonly map?: readonly string[];
  readonly asOfEpoch?: number;
  readonly since?: readonly { readonly cellId: string; readonly changed: string }[];
  readonly memoriesMissing?: true;
}

export function parseRecallTextFlag(values: readonly string[]): boolean | undefined {
  if (values.length === 0) return undefined;
  if (values.length > 1) throw new ServiceError(400, "text given more than once");
  if (values[0] === "1") return true;
  if (values[0] === "0") return false;
  throw new ServiceError(400, "text must be 1 or 0");
}

type Told = { readonly hit: RecallHit; readonly body: RecalledBody } | RecallHit;

async function withTexts(session: Pick<MemorySession, "bodies" | "bus">, hits: readonly RecallHit[]): Promise<Told[]> {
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
    return { hit: h, body: b };
  });
}

function recallText(text: string, passage: string | undefined, around: Around | undefined, most: number, onTop: number): Pick<RecallHit, "text" | "more" | "truncated" | "passage" | "others"> {
  const cut = Array.from(text.slice(0, 2 * (most + 1))).length > most;
  const others = (around?.also ?? []).map((o) => o.passage).filter((o) => text.includes(o)).slice(0, MOST_OTHERS), said = passage !== undefined && text.includes(passage) ? { passage, ...(others.length === 0 ? {} : { others }) } : {};
  if (!cut) return { text, ...said };
  const its = partsOf(text, most, passage === undefined ? undefined : placeOf(text, passage, around), false, CHARACTERS, onTop);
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
  const on = new Map<string, number>(), all = await lookedInside(session, q, hits, opts, by, on);
  for (const h of hits) if (h.on !== undefined && !on.has(h.cellId)) on.set(h.cellId, h.on);
  if (on.size < 2) return all;
  const byId = new Map(all.map((h) => [h.cellId, h]));
  return nearestAmong(q, all.map((h) => h.cellId), on).map((id) => byId.get(id)!);
}
async function lookedInside(session: Pick<MemorySession, "answerRetriever" | "retriever">, q: string, hits: readonly RankedHit[], opts: { readonly asOfEpoch?: number }, by: Found, on: Map<string, number>): Promise<readonly RankedHit[]> {
  const rr = session.answerRetriever, best = hits[0]?.score === undefined ? undefined : (hits.find(({ elsewhen }) => elsewhen !== true)?.score ?? -Infinity);
  if (rr.inside === undefined || best === undefined || (best >= UNSAID && rr.everywhere !== true && !asksInside(q, hits.map(({ cellId, ofDay, on: its, within }) => ({ cellId, ofDay: ofDay === true, on: its, within: within === true }))))) return hits;
  const order = hits.map((h) => h.cellId), byId = new Map(hits.map((h) => [h.cellId, h]));
  const found = await orNone(rr.inside(q, { ...opts, also: firstOf(order) }));
  const { order: all, came } = placedByYear(q, order, (id) => byId.get(id)?.score ?? -Infinity, found, on, -Infinity, -Infinity, new Set(hits.flatMap((h) => (h.elsewhen === true ? [h.cellId] : []))));
  for (const h of session.retriever.hitsOf(new Set(came.map((c) => c.cellId).filter((id) => !byId.has(id))), opts)) byId.set(h.cellId, h);
  for (const { cellId, passage, around } of came) if (!by.has(cellId)) put(by, cellId, passage, around);
  for (const { cellId, score } of found) {
    const hit = byId.get(cellId);
    if (hit !== undefined && (score >= ANSWERS || by.has(cellId))) byId.set(cellId, { ...hit, score: Math.max(score, hit.score ?? -Infinity) });
  }
  return all.flatMap((id) => byId.get(id) ?? []);
}

const PAGES_OF_A_DAY = 12;
const PASSAGES_BY_WORDS = 12;
const WIDER = 30;
const MOST_COMPARED = 1_000, MAP_WAIT_MS = 2_000;
const RECALL_PASSAGES = 30;
const RECALL_EACH = 5;

async function passagesOf(rr: RankRetriever, q: string, cellIds: readonly string[], opts: { readonly asOfEpoch?: number }): Promise<Passages> {
  if (rr.inside === undefined || cellIds.length === 0) return noneYet();
  return answering(await orNone(rr.inside(q, { ...opts, among: new Set(cellIds), each: Math.min(RECALL_EACH, Math.ceil(RECALL_PASSAGES / cellIds.length)), pool: RECALL_PASSAGES })));
}

async function newer(rr: RankRetriever, q: string, asOfEpoch: number, scope: Scope | undefined, k: number): Promise<readonly { readonly cellId: string; readonly changed: string }[]> {
  const hits = (await rr.selectDetailed?.(q, { maxK: k, ...(scope !== undefined ? { scope } : {}) })) ?? [];
  return hits.flatMap(({ cellId, ingestEpoch: at }) => (at === undefined || at <= asOfEpoch ? [] : [{ cellId, changed: dayOf(at) }]));
}

function wordsOf(session: Pick<MemorySession, "passagesByWords">, q: string, cellIds: readonly string[], opts: { readonly asOfEpoch?: number }): Found {
  const its = noneYet();
  for (const p of session.passagesByWords(q, { most: cellIds.length, among: new Set(cellIds) }, opts)) if (!its.has(p.cellId)) put(its, p.cellId, p.text, p.around);
  return its;
}

export interface RecipeResponse {
  readonly recipe: string;
  readonly title: string;
  readonly does: string;
  readonly levers: ServiceLevers;
  readonly own: ServiceLevers;
  readonly workstream?: string;
  readonly from: InEffect["from"];
  readonly recipes: readonly { readonly name: string; readonly title: string; readonly does: string }[];
  readonly noNotes?: true;
  readonly promptsSet?: { readonly items?: number; readonly bytes?: number };
}
const recipeResponse = ({ recipe: { name, title, does }, levers, own, workstream, from }: InEffect, promptsSet?: RecipeResponse["promptsSet"]): RecipeResponse =>
  ({ recipe: name, title, does, levers, own, ...(workstream !== undefined ? { workstream } : {}), from, ...(promptsSet !== undefined ? { promptsSet } : {}), recipes: SERVICE_RECIPES.map((r) => ({ name: r.name, title: r.title, does: r.does })) });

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
  readonly recipes: SessionRecipes;

  constructor(
    private readonly resident: ResidentSession,
    private readonly opts: ServiceOptions = {},
  ) {
    this.latency = new LatencyRecorder(opts.latencyCapacity ?? 512);
    this.recipes = opts.recipes ?? new SessionRecipes();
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

  private ruleOf(req: Pick<RecallRequest, "recipe" | "levers" | "workstream" | "session">): InEffect {
    const now = this.recipes.inEffect(req.session);
    if (req.recipe === undefined && req.levers === undefined && req.workstream === undefined) return now;
    try {
      return effectOf(choiceOf(req, { recipe: now.recipe.name, levers: now.own, ...(now.workstream !== undefined ? { workstream: now.workstream } : {}) }), now.from);
    } catch (err) {
      if (err instanceof RecipeError) throw new ServiceError(400, err.message);
      throw err;
    }
  }

  private async recallBody(req: RecallRequest): Promise<RecallResponse> {
    const q = nonEmpty(req.q, "q");
    const by = this.ruleOf(req), { levers } = by;
    if (req.text !== undefined && typeof req.text !== "boolean") throw new ServiceError(400, "text must be true or false");
    const withText = req.text === true;
    const k = Number.isFinite(req.k) && (req.k as number) >= 1 ? Math.floor(req.k as number) : (levers.hits ?? (withText ? RECALL_TEXT_K : DEFAULT_ANSWER_CONFIG.topK));
    if (withText && k > RECALL_TEXT_MAX_K) throw new ServiceError(400, `k must be at most ${RECALL_TEXT_MAX_K} when text is asked for`);
    return this.resident.use(async (session) => {
      const t0 = Date.now();
      const scope = by.workstream === undefined ? undefined : this.onlyOf(session, by.workstream, req.workstream === undefined ? this.recipes.inEffect(req.session).from : undefined);
      const selOpts = { ...(req.asOfEpoch !== undefined ? { asOfEpoch: req.asOfEpoch } : {}), ...(scope !== undefined ? { scope } : {}) };
      const rr = session.retrieverBy(pathOf(levers, "recall")), stampOf = this.opts.stampOf;
      const detailed = typeof rr.selectDetailed === "function";
      const found = noneYet();
      const joined = levers.threads === true && stampOf !== undefined ? <T extends { readonly cellId: string }>(hits: readonly T[]): readonly T[] => together(hits, stampOf) : <T>(hits: readonly T[]): readonly T[] => hits;
      const ranked = async (maxK: number): Promise<RecallHit[]> => {
        const wide = levers.threads === true || levers.judge === false ? Math.max(maxK, WIDER) : maxK;
        if (typeof rr.selectDetailed !== "function") return joined((await rr.select(q, { ...selOpts, maxK: wide })).map((cellId) => ({ cellId }))).slice(0, maxK).map(({ cellId }, i) => ({ cellId, rank: i + 1 }));
        const hits = await rr.selectDetailed(q, { ...selOpts, maxK: daysAsked(q).length > 0 ? Math.max(wide, PAGES_OF_A_DAY) : wide });
        const all = levers.judge === false
          ? byBoth(hits, session.passagesByWords(q, { most: PASSAGES_BY_WORDS }, selOpts), (ids) => session.retriever.hitsOf(ids, selOpts))
          : await withInside({ answerRetriever: rr, retriever: session.retriever }, q, hits, selOpts, found);
        return inForce(joined(all), (id) => session.newerOf(id, selOpts), maxK).slice(0, maxK).map((h, i) => ({
          cellId: h.cellId,
          rank: i + 1,
          ...(h.score !== undefined ? { score: Math.round(h.score * 100) / 100 } : {}),
          ...(h.derived === true ? { derived: true as const } : {}),
          ...((by) => (by !== undefined ? { supersededBy: by } : {}))(h.supersededBy ?? session.newerOf(h.cellId, selOpts)?.cellId),
          ...(h.retiredBy !== undefined ? { retiredBy: h.retiredBy } : {}),
          ...((at) => (at !== undefined && at > req.asOfEpoch! ? { changedLater: dayOf(at) } : {}))(req.asOfEpoch === undefined ? undefined : this.opts.changedAt?.(h.cellId)),
          ...(levers.threads === true && stampOf?.(h.cellId).thread !== undefined ? { workstream: stampOf(h.cellId).thread! } : {}),
        }));
      };
      const may = this.opts.mayShow ?? (() => true);
      let hits = await ranked(k);
      if (!hits.every((h) => may(h.cellId))) hits = (await ranked(k + RECALL_SPARE)).filter((h) => may(h.cellId)).slice(0, k).map((h, i) => ({ ...h, rank: i + 1 }));
      const ms = Date.now() - t0;
      const beside = async (shown: readonly RecallHit[], texts: readonly { readonly cellId: string; readonly text: string }[]): Promise<Pick<RecallResponse, "recipe" | "workstream" | "workstreams" | "pointed" | "map" | "asOfEpoch" | "since">> => {
        const its = levers.threads === true && stampOf !== undefined ? workstreamsOf(session, shown.map((h) => h.cellId), stampOf) : [];
        const pointed = levers.pointers === true && texts.length > 0 ? await this.pointedFrom(session, rr, q, texts, selOpts) : undefined;
        return {
          recipe: by.recipe.name,
          ...(by.workstream !== undefined ? { workstream: by.workstream } : {}),
          ...(its.length > 0 ? { workstreams: its } : {}),
          ...(pointed !== undefined && pointed.length > 0 ? { pointed } : {}),
          ...(levers.map === true ? { map: await this.mapOf(session) } : {}),
          ...(req.asOfEpoch !== undefined ? { asOfEpoch: req.asOfEpoch, since: (await newer(rr, q, req.asOfEpoch, scope, k)).filter((h) => may(h.cellId)) } : {}),
        };
      };
      if (!withText) return { q, k, ms, detailed, hits, ...(await beside(hits, [])) };
      const texts = async (some: readonly RecallHit[]): Promise<{ readonly told: readonly Told[]; readonly passages: Passages }> => {
        const ids = some.slice(0, RECALL_TEXT_MAX_K).map((h) => h.cellId), its = levers.judge === false ? wordsOf(session, q, ids, selOpts) : await passagesOf(rr, q, ids, selOpts), all = noneYet();
        for (const one of [found, its]) for (const [cellId, passage] of one) put(all, cellId, passage, one.around?.get(cellId));
        return { told: await this.textsOf(session, some), passages: all };
      };
      let { told, passages } = await texts(hits.slice(0, k));
      if (told.length < k && hits.length >= k) ({ told, passages } = await texts(await ranked(k + RECALL_SPARE)));
      told = told.slice(0, k);
      const shown = this.shownOf(told, passages, levers);
      return { q, k, ms, detailed, hits: shown, text: true, ...(await beside(shown, told.flatMap((t) => ("body" in t ? [{ cellId: t.hit.cellId, text: t.body.plaintext }] : [])))) };
    });
  }

  private async pointedFrom(session: MemorySession, rr: RankRetriever, q: string, texts: readonly { readonly cellId: string; readonly text: string }[], selOpts: { readonly asOfEpoch?: number; readonly scope?: Scope }): Promise<readonly Pointed[]> {
    const idOf = session.idsByName(), own = new Set(texts.map((t) => t.cellId)), from = new Map<string, string>();
    for (const { cellId, text } of texts) for (const name of pointersIn(text)) {
      const id = idOf(name);
      if (id !== undefined && !own.has(id) && !from.has(id) && from.size < MOST_FOLLOWED) from.set(id, cellId);
    }
    if (from.size === 0) return [];
    const its = session.retriever.hitsOf(new Set(from.keys()), selOpts).map(({ cellId }, i) => ({ cellId, rank: i + 1 })), bodies = new Map((await this.textsOf(session, its)).flatMap((t) => ("body" in t ? [[t.hit.cellId, t.body.plaintext] as const] : [])));
    const ids = new Set(bodies.keys()), found = ids.size === 0 ? [] : rr.inside !== undefined ? await orNone(rr.inside(q, { ...selOpts, among: ids, pool: ids.size })) : session.passagesByWords(q, { most: ids.size, among: ids }, selOpts).map(({ cellId, text }) => ({ cellId, passage: text }));
    const best = new Map<string, string>();
    for (const h of found) if (!best.has(h.cellId)) best.set(h.cellId, h.passage);
    return [...new Set([...best.keys(), ...[...from.keys()].filter((id) => ids.has(id))])].slice(0, MOST_POINTED).map((id) => ({ from: from.get(id)!, to: `${id}.md`, ...partOf(bodies.get(id)!, best.get(id)) }));
  }

  private onlyOf(session: MemorySession, workstream: string, chosen?: InEffect["from"]): Scope {
    const all = [...session.threads().keys()], its = all.filter((t) => t === threadName(workstream)), names = its.length > 0 ? its : all.filter((t) => threadKey(t) === threadKey(workstream));
    if (names.length === 0) throw new ServiceError(400, `no note says \`thread: ${workstream}\`${chosen === undefined ? "" : ` now, and ${chosen === "all" ? "all sessions keep" : "this session keeps"} to that workstream: shm recipe default${chosen === "all" ? " --all" : ""} goes back to all notes`}${all.length > 0 ? `; there are ${all.sort().slice(0, 20).join(", ")}${all.length > 20 ? " and more" : ""}` : ""}`);
    return session.scope({ name: `workstream:${names[0]!}`, threads: names });
  }

  private readonly maps = new WeakMap<MemorySession, Promise<readonly string[]>>();
  private async mapOf(session: MemorySession): Promise<readonly string[]> {
    const nowEpoch = this.nowEpoch(), plain = mapLines(await session.fleet({ nowEpoch, clusters: false }), nowEpoch);
    if (session.retriever.enumerate(composeScopes()).length > MOST_COMPARED) return [...plain, `which notes are described alike isn't counted among more than ${MOST_COMPARED}`];
    let its = this.maps.get(session);
    if (its === undefined) {
      this.maps.set(session, (its = session.fleet({ nowEpoch }).then((r) => mapLines(r, nowEpoch))));
      its.catch(() => this.maps.delete(session));
    }
    const late = new Promise<readonly string[]>((go) => void setTimeout(go, MAP_WAIT_MS, [...plain, "which notes are described alike is still being counted: ask again in a moment"]).unref?.());
    return Promise.race([its.catch(() => plain), late]);
  }

  private nowEpoch(): number {
    return this.opts.nowEpoch !== undefined ? this.opts.nowEpoch() : Math.floor(Date.now() / 3_600_000);
  }

  private shownOf(told: readonly Told[], passages: Passages, levers: InEffect["levers"]): RecallHit[] {
    const budget = levers.recallTokens, caps = budget === undefined ? undefined : sharedOut(told.map((t) => ("body" in t ? Math.min(t.body.plaintext.length, RECALL_TEXT_MAX_CHARS) : 0)), 4 * budget, RECALL_TEXT_MAX_CHARS);
    return told.map((t, i) => {
      if (!("body" in t)) return { ...t, rank: i + 1 };
      const { hit, body } = t, most = caps?.[i] ?? RECALL_TEXT_MAX_CHARS;
      return {
        ...hit,
        rank: i + 1,
        ...(levers.provenance === true ? provenanceOf(body.plaintext, body.epoch) : {}),
        ...recallText(body.plaintext, passages.get(hit.cellId), passages.around?.get(hit.cellId), most, caps === undefined ? RECALL_TEXT_ON_TOP : 0),
        ...(body.partial === true ? { partial: true as const } : {}),
      };
    });
  }

  private async textsOf(session: MemorySession, hits: readonly RecallHit[]): Promise<readonly Told[]> {
    const { bodyNow } = this.opts;
    if (bodyNow === undefined) return withTexts(session, hits);
    const { now, unread } = await readNow(hits.map((h) => h.cellId), bodyNow);
    const kept = unread.size === 0 ? [] : await withTexts(session, hits.filter((h) => unread.has(h.cellId)));
    return hits.flatMap((h): readonly Told[] => {
      const body = now.get(h.cellId);
      return body !== undefined ? [{ hit: h, body }] : kept.filter((x) => ("body" in x ? x.hit : x).cellId === h.cellId).slice(0, 1);
    });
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

  async recipe(req: { readonly session?: string } = {}): Promise<RecipeResponse> {
    const now = this.recipes.inEffect(req.session), { workstream } = now;
    const none = workstream === undefined ? false : await this.resident.use(async (s) => void this.onlyOf(s, workstream)).then(() => false, (err: unknown) => err instanceof ServiceError && err.status === 400);
    return { ...recipeResponse(now, this.opts.promptsSet), ...(none ? { noNotes: true as const } : {}) };
  }

  async choose(req: { readonly session?: unknown; readonly all?: unknown; readonly recipe?: unknown; readonly levers?: unknown; readonly workstream?: unknown }): Promise<RecipeResponse> {
    const session = req.all === true ? undefined : nonEmpty(req.session, "session");
    try {
      if (typeof req.workstream === "string" && req.workstream !== "") await this.resident.use(async (s) => this.onlyOf(s, req.workstream as string));
      const now = req.recipe === null ? this.recipes.forget(session) : this.recipes.choose(session, req);
      await this.recipes.saved();
      return recipeResponse(now, this.opts.promptsSet);
    } catch (err) {
      if (err instanceof RecipeError) throw new ServiceError(400, err.message);
      throw err;
    }
  }

  async threads(req: { readonly spec?: ScopeSpec } = {}): Promise<ThreadsResponse> {
    return this.timed("threads", async () => {
      const spec = req.spec === undefined ? undefined : parseScopeSpec(req.spec);
      return this.resident.use(async (session) => {
        const scope = spec === undefined ? undefined : session.scope(spec), its = this.admittedNow(scope), under = its === undefined ? {} : { scope: its };
        const rows = [...session.threads(under).entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([slug, members]) => ({ slug, members, status: session.thread(slug, under).status ?? null }));
        return scope === undefined ? { threads: rows } : { threads: rows, scope: scope.name };
      });
    });
  }

  async thread(req: { readonly slug: string; readonly spec?: ScopeSpec }): Promise<WorkstreamAccount> {
    return this.timed("thread", async () => {
      const slug = nonEmpty(req.slug, "slug");
      const spec = req.spec === undefined ? undefined : parseScopeSpec(req.spec);
      const nowEpoch = this.nowEpoch();
      return this.resident.use(async (session) => {
        const scope = this.admittedNow(spec === undefined ? undefined : session.scope(spec)), { scoped, ...account } = session.thread(slug, scope === undefined ? { nowEpoch } : { nowEpoch, scope });
        return spec === undefined || scoped === undefined ? account : { ...account, scoped };
      });
    });
  }

  private admittedNow(scope: Scope | undefined): Scope | undefined {
    const may = this.opts.mayShow;
    return may === undefined ? scope : { name: scope?.name ?? "shown", admits: (id) => may(id) && (scope?.admits(id) ?? true) };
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
