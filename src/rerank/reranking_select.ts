import type { InsideHit, InsideOpts, RankRetriever, ScoredHit } from "../answer/answer_layer.js";
import { admissionOf, withPool, type AdmissionOpts, type SelectOpts } from "../retrieval/scope.js";
import type { RerankCandidate, Reranker } from "./types.js";
import type { LabelLookup } from "./reranking_retriever.js";
import { DEFAULT_RERANK } from "./reranking_retriever.js";
import type { RankedHit } from "../retrieval/semantic.js";
import { SessionClosedError } from "../retrieval/session_closed.js";
import { asksFor, asksHeld, type Day, dayPoints, daysAsked, isBeside, isDay, meantBy, monthsOf, nearest, onlyDays, onOf, timesOf, undated, withDay, yearlyOf } from "../retrieval/days.js";
import { holding, wordsOf } from "../retrieval/words.js";
import { ANSWERS, REPEATS, SAID_LESS, SURE, saidBy, sentenceOn, type Passage, type Wanted } from "../retrieval/inside.js";

export type PoolTextSource = (cellIds: readonly string[]) => Promise<Map<string, string>>;

export type PassageSource = (question: string, wanted: Wanted & Pick<InsideOpts, "among" | "told" | "toldToo">, on: AdmissionOpts | undefined) => readonly Passage[];

const INSIDE_POOL = 8;
const OTHER_TIME = -6;
const NOT_OF_IT = ANSWERS - SURE - 0.5;
const CLEARLY = 1.5;
const LABEL_BEFORE = 60;
const after = (score: number, less: number): number => (score >= ANSWERS ? Math.max(ANSWERS, score - less) : score - less);

const CLOSER = 4;
const NEAR = -6;
const ALONE: readonly [one: number, two: number] = [-2, 0];
const answersBy = (score: number, having = Infinity): number => (score < ANSWERS && score >= (ALONE[having - 1] ?? ANSWERS) ? ANSWERS : score);

const CALLED = -5;

const OWN_WORDS = 4;

const LAST_CALLS = 4;
const LABELS_FIRST = 10;

const MOST_CHARS = 2_000;
const charsOf = (query: string, candidates: readonly RerankCandidate[]): number => candidates.length * Math.min(MOST_CHARS, query.length + candidates.reduce((most, { text }) => Math.max(most, text.length), 1));

type Asked = RerankCandidate & { readonly cue: string };
function byCue(asked: readonly Asked[]): ReadonlyMap<string, readonly number[]> {
  const of = new Map<string, number[]>();
  for (const [i, { cue }] of asked.entries()) of.set(cue, [...(of.get(cue) ?? []), i]);
  return of;
}
const charsOfEach = (asked: readonly Asked[]): number => [...byCue(asked)].reduce((sum, [cue, of]) => sum + charsOf(cue, of.map((i) => asked[i]!)), 0);

function inTurn(found: readonly Passage[], also: ReadonlySet<string> | undefined): { readonly passages: readonly Passage[]; readonly together: number } {
  const of = new Map<string, number>();
  const turns = found.map((passage, i) => {
    const nth = of.get(passage.cellId) ?? 0;
    of.set(passage.cellId, nth + 1);
    return { passage, turn: i === 0 ? 0 : also?.has(passage.cellId) === true ? 1 : 2 + nth };
  }).sort((a, b) => a.turn - b.turn);
  return { passages: turns.map((t) => t.passage), together: turns.filter((t) => t.turn < 2).length };
}

export class RerankingRankRetriever implements RankRetriever {
  readonly things?: NonNullable<RankRetriever["things"]>;
  readonly inside?: NonNullable<RankRetriever["inside"]>;
  readonly everywhere?: true;
  private readonly rerankK: number;
  private readonly poolAtMost: number;
  private readonly textOf: PoolTextSource | undefined;
  private readonly onFallback: ((err: unknown) => void) | undefined;
  private attempts = 0;
  private fallbacks = 0;

  constructor(
    private readonly base: RankRetriever,
    private readonly reranker: Reranker,
    private readonly labelOf: LabelLookup,
    cfg: { rerankK?: number; textOf?: PoolTextSource; passages?: PassageSource; onFallback?: (err: unknown) => void; insidePool?: number; everywhere?: boolean; poolAtMost?: number } = {},
  ) {
    this.rerankK =
      Number.isFinite(cfg.rerankK) && (cfg.rerankK as number) >= 1
        ? Math.floor(cfg.rerankK as number)
        : DEFAULT_RERANK.rerankK;
    this.textOf = cfg.textOf;
    this.poolAtMost = cfg.poolAtMost ?? Infinity;
    this.onFallback = cfg.onFallback;
    if (base.things !== undefined) this.things = (words, opts) => base.things!(words, opts);
    const passages = cfg.passages, atLeast = cfg.insidePool ?? 0;
    if (passages !== undefined) this.inside = (question, opts) => this.judged(question, () => passages(question, { ...opts, most: Math.max(opts?.pool ?? INSIDE_POOL, atLeast) }, admissionOf(opts)), opts);
    if (passages !== undefined && cfg.everywhere === true) this.everywhere = true;
  }

  private readonly calls: { readonly chars: number; readonly took: number }[] = [];
  private get pace(): number {
    const last = this.calls.at(-1);
    return last === undefined ? 0 : last.took / last.chars;
  }
  private get least(): number {
    return this.calls.length === 0 ? 0 : Math.min(...this.calls.map(({ took }) => took));
  }
  private alike = false;

  private async paced<T>(chars: number, judge: () => Promise<T>): Promise<T> {
    const began = performance.now(), scores = await judge();
    if (chars > 0) {
      if (this.calls.push({ chars, took: performance.now() - began }) > LAST_CALLS) this.calls.shift();
      const took = this.calls.map((c) => c.took), steady = Math.max(...took) <= 1.25 * Math.min(...took);
      const pairs = this.calls.reduce((n, more) => n + this.calls.filter((few) => more.chars >= 1.5 * few.chars).length, 0);
      this.alike = steady && (this.alike || pairs > 2);
    }
    return scores;
  }

  private async inPortions<T>(all: readonly T[], scores: number[], judge: (some: readonly T[]) => Promise<readonly number[]>, chars: (some: readonly T[]) => number, { until = Infinity, sure = 0, together = 1 }: { readonly until?: number | undefined; readonly sure?: number; readonly together?: number }): Promise<void> {
    while (scores.length < all.length) {
      const from = scores.length, left = until - performance.now();
      let to = all.length;
      if (until !== Infinity && from === 0 && sure > 0) to = this.alike ? to : Math.min(sure, to);
      else {
        while (to > from && 2 * this.pace * chars(all.slice(from, to)) > left) to--;
        if (!(left > 0) || this.least > left || to < (from === 0 ? together : from + 1)) return;
      }
      const now = all.slice(from, to);
      try {
        const some = await this.paced(chars(now), () => judge(now));
        for (let i = 0; i < now.length; i++) scores.push(RerankingRankRetriever.coerce(some[i]));
      } catch (err) {
        if (from === 0 || err instanceof SessionClosedError) throw err;
        this.fallbacks++;
        this.notifyFallback(err);
        return;
      }
    }
  }

  private async judged(question: string, look: () => readonly Passage[], { also, among, until, unjudged }: InsideOpts = {}): Promise<readonly InsideHit[]> {
    const very = new Map<string, readonly Day[]>();
    const surely = (cue: string): readonly Day[] => { let days = very.get(cue); if (days === undefined) very.set(cue, (days = ((all) => (all.every((d) => asksFor(cue, d)) ? all : []))(daysAsked(cue)))); return days; };
    const read = (p: Passage): string => { const days = (p.more ?? 0) > 0 ? [] : surely(p.asks ?? question); return days.length === 0 ? said(p) : said({ ...p, text: undated(p.text, (d) => days.some((q) => isDay(q, d) || isBeside(q, d))) }); };
    const said = ({ cellId, text, name, below }: Passage): string => {
      const label = (this.labelOf(cellId) ?? "").slice(0, LABEL_BEFORE), called = name === undefined || label.toLowerCase().startsWith(name.toLowerCase()) ? "" : `${name}: `;
      return `${called}${label} … ${below === undefined ? "" : `${below}: `}${text.replace(/\s+/g, " ")}`;
    };
    const sure: InsideHit[] = [], alike: InsideHit[] = [], scores: number[] = [];
    const all = (hits: readonly InsideHit[]): readonly InsideHit[] => [...sure, ...hits, ...alike.filter(({ cellId }) => !hits.some((h) => h.cellId === cellId && h.score >= ANSWERS))].sort((a, b) => b.score - a.score);
    let passages: readonly Passage[] = [], texts: readonly string[] = [], beside: readonly Passage[] = [];
    try {
      const looked = look(), some = looked.filter((p) => p.beside !== true);
      beside = looked.filter((p) => p.beside === true);
      for (const p of some) if (p.repeats !== undefined && !saidBy(this.labelOf(p.cellId) ?? "", p.repeats)) {
        if (p.another === true) alike.push({ cellId: p.cellId, score: REPEATS, text: read(p), passage: p.text, said: true });
        else sure.push({ cellId: p.cellId, score: REPEATS, text: read(p), passage: p.text, repeats: true });
      }
      const { passages: found, together } = inTurn(some.filter((p) => p.repeats === undefined && !sure.some(({ cellId }) => cellId === p.cellId)), also);
      if (found.length === 0) return all([]);
      passages = found;
      this.attempts++;
      texts = passages.map(read);
      await this.inPortions(passages.map(({ cellId, asks }, i) => ({ cellId, text: texts[i]!, cue: asks ?? question })), scores, (some) => this.scoreEach(some), charsOfEach, { until, together });
    } catch (err) {
      if (err instanceof SessionClosedError) throw err;
      this.fallbacks++;
      this.notifyFallback(err);
      return all([]);
    }
    if (scores.length < passages.length) unjudged?.(passages.length - scores.length);
    const more = async (some: readonly { readonly cellId: string; readonly text: string; readonly cue: string }[]): Promise<readonly number[]> => {
      const its: number[] = [];
      if (some.length > 0) try {
        await this.inPortions(some, its, (part) => this.scoreEach(part), charsOfEach, { until });
      } catch (err) {
        if (err instanceof SessionClosedError) throw err;
        this.fallbacks++;
        this.notifyFallback(err);
      }
      return its;
    };
    const other = beside.map((p) => ({ p, i: passages.findIndex((q) => q.cellId === p.cellId && q.around?.also !== undefined) })).filter(({ i }) => i >= 0 && i < scores.length).sort((a, b) => scores[b.i]! - scores[a.i]!).slice(0, CLOSER);
    for (const [n, score] of (await more(other.map(({ p }) => ({ cellId: p.cellId, text: read(p), cue: p.asks ?? question })))).entries()) scores[other[n]!.i] = Math.max(scores[other[n]!.i]!, score);
    if (!scores.some((s, i) => passages[i]!.named === true || withDay(s, passages[i]!.more ?? 0) >= ANSWERS)) {
      const near = scores.map((score, i) => ({ score, i })).filter(({ score }) => score >= NEAR).sort((a, b) => b.score - a.score).slice(0, CLOSER);
      const ones = near.flatMap(({ i }) => { const { cellId, text, asks: cue = question } = passages[i]!, one = sentenceOn(cue, text); return one === undefined || onlyDays(cue) ? [] : [{ i, cellId, text: one, cue }]; });
      for (const [n, score] of (await more(ones)).entries()) scores[ones[n]!.i] = Math.max(scores[ones[n]!.i]!, answersBy(score, passages[ones[n]!.i]!.having));
    }
    const only = new Set([...new Set(passages.filter(({ more = 0 }) => more > 0).map(({ asks = question }) => asks))].filter((cue) => asksHeld(daysAsked(cue)))), ofIt = (cue: string, more: number): boolean => more > 0 && only.has(cue);
    const meant = new Map<string, number>();
    for (const [i, s] of scores.entries()) if ((passages[i]!.more ?? 0) > 0 && passages[i]!.second !== true) meant.set(passages[i]!.cellId, Math.max(s, meant.get(passages[i]!.cellId) ?? -Infinity));
    const alone = new Set([...new Set(passages.flatMap(({ more = 0, asks = question }) => (more > 0 ? [asks] : [])))].filter(onlyDays)), unlessOf = (asks: string, more: number, score: number): number => (more > 0 || !alone.has(asks) ? score : Math.min(score, NOT_OF_IT));
    const behind = passages.map((p, i) => p.behind === true || (p.second === true && scores[i]! < (meant.get(p.cellId) ?? -Infinity) + CLEARLY)), rivals = behind.includes(true), of = passages.slice(0, scores.length).map(({ cellId, text, found = text, asks = question, less = 0, named, called, more = 0, on, around }, i) => ({ cellId, score: unlessOf(asks, more, after(Math.max(named === true ? ANSWERS + (rivals && !behind[i]! ? 1 : 0) : called === true && scores[i]! >= CALLED ? ANSWERS : -Infinity, withDay(scores[i]!, more, ofIt(asks, more)) + (ofIt(asks, more) ? SURE - 0.5 : 0) + (asks === question ? 0 : SAID_LESS)), among === undefined ? less : 0)), text: texts[i]!, passage: found, ...(around === undefined ? {} : { around }), ...(asks === question ? {} : { said: true as const }), ...(more > 0 ? { ofDay: true as const } : {}), ...(on === undefined ? {} : { on }), ...(behind[i]! ? { behind: true as const } : {}) }));
    const best = new Map<string, number>(), ahead = new Map<string, InsideHit>();
    for (const h of of) if (h.ofDay === true) {
      best.set(h.cellId, Math.max(h.score, best.get(h.cellId) ?? -Infinity));
      if (h.behind !== true && !(h.score <= (ahead.get(h.cellId)?.score ?? -Infinity))) ahead.set(h.cellId, h);
    }
    for (const [i, h] of of.entries()) if (ahead.get(h.cellId) === h) of[i] = { ...h, score: best.get(h.cellId)! };
    const first = of.reduce((most, h) => (h.ofDay === true && h.behind !== true ? Math.max(most, h.score) : most), -Infinity);
    return all(first < ANSWERS ? of : of.map((h) => (h.behind === true ? { ...h, score: Math.min(h.score, Math.max(ANSWERS, first - 1)) } : h)));
  }

  get stats(): { readonly attempts: number; readonly fallbacks: number } {
    return { attempts: this.attempts, fallbacks: this.fallbacks };
  }

  private notifyFallback(err: unknown): void {
    try {
      this.onFallback?.(err);
    } catch {
    }
  }

  private async candidateTexts(pool: string[]): Promise<{ cellId: string; text: string }[]> {
    if (!this.textOf) return pool.map((cellId) => ({ cellId, text: this.labelOf(cellId) ?? "" }));
    const byId = await this.textOf(pool);
    return pool.map((cellId) => ({ cellId, text: byId.get(cellId) ?? this.labelOf(cellId) ?? "" }));
  }

  private static coerce(raw: number | undefined): number {
    return typeof raw === "number" && Number.isFinite(raw) ? raw : Number.NEGATIVE_INFINITY;
  }

  private async rankPool(query: string, pool: string[], opts?: SelectOpts): Promise<ScoredHit[]> {
    const texts = await this.candidateTexts(pool), all = daysAsked(query), dated = all.length > 0, yearly = dated ? yearlyOf(texts.map((c) => c.cellId), nearest(all), query) : undefined, own = !dated ? [] : texts.map((c) => timesOf(all, c.cellId, c.text, yearly)), asked = meantBy(all, own.flat()), points = own.map((days) => dayPoints(asked, days, all));
    const candidates = !dated || !(own.some((days) => dayPoints(asked, days) > 0) || all.every((d) => asksFor(query, d))) ? texts : texts.map((c) => ({ ...c, text: undated(c.text, (d) => all.some((q) => isDay(q, d) || isBeside(q, d))) }));
    const scores: number[] = [], words = opts?.words, held = asksHeld(all), only = held || onlyDays(query), surely = dated && all.every((d) => asksFor(query, d));
    const isElsewhen = (i: number): boolean => dated && !((points[i] ?? 0) > 0) && own[i]!.some((d) => d.aside !== true);
    if (words === undefined) await this.inPortions(candidates, scores, (some) => this.reranker.score(query, some), (some) => charsOf(query, some), { until: opts?.until, sure: LABELS_FIRST });
    else {
      const each = this.askedWith(query, candidates, words);
      await this.inPortions(each, scores, (some) => this.scoreEach(some), (some) => charsOfEach(some), { until: opts?.until, sure: LABELS_FIRST });
    }
    if (scores.length < pool.length) opts?.unjudged?.(pool.length - scores.length);
    return scores
      .map((s, i) => ({ cellId: pool[i]!, s: only && isElsewhen(i) ? Math.min(s, OTHER_TIME) : withDay(s, points[i] ?? 0, held), i }))
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .map((o) => {
        const isOf = (points[o.i] ?? 0) > 0, on = isOf ? onOf(all, o.cellId, own[o.i]!) : undefined, within = !isOf && dated && !held && monthsOf(o.cellId, texts[o.i]!.text).some((m) => all.some((q) => isDay(q, m)));
        return { cellId: o.cellId, score: o.s, ...(opts?.texts === true ? { text: texts[o.i]!.text } : {}), ...(isOf ? { ofDay: true as const, ...(on === undefined ? {} : { on }) } : surely && isElsewhen(o.i) ? { elsewhen: true as const } : {}), ...(within ? { within: true as const } : {}) };
      });
  }

  private askedWith(query: string, candidates: readonly RerankCandidate[], words: ReadonlyMap<string, number>): readonly Asked[] {
    const said = new Set(wordsOf(query)), held = holding(words);
    return candidates.map((c) => ({ ...c, cue: held(c.text).own.filter((w) => !said.has(w)).slice(0, OWN_WORDS).concat(query).join(" ") }));
  }

  private async scoreEach(asked: readonly Asked[]): Promise<number[]> {
    const scores: number[] = [];
    await Promise.all([...byCue(asked)].map(async ([cue, of]) => { for (const [k, s] of (await this.reranker.score(cue, of.map((i) => asked[i]!))).entries()) scores[of[k]!] = s; }));
    return scores;
  }

  private poolK(opts: SelectOpts | undefined): number {
    const k = opts?.pool ?? this.rerankK;
    return Math.min(Math.max(k, opts?.maxK ?? k), this.poolAtMost);
  }

  async select(query: string, opts?: SelectOpts): Promise<string[]> {
    const maxK = opts?.maxK;
    const pool = await this.base.select(query, withPool(opts, this.poolK(opts)));
    const bound = (ids: string[]) => (maxK !== undefined ? ids.slice(0, maxK) : ids);
    if (pool.length <= 1) return bound(pool);
    this.attempts++;
    try {
      return bound((await this.rankPool(query, pool, opts)).map((h) => h.cellId));
    } catch (err) {
      if (err instanceof SessionClosedError) throw err;
      this.fallbacks++;
      this.notifyFallback(err);
      return bound(pool);
    }
  }

  async selectDetailed(query: string, opts?: SelectOpts): Promise<readonly RankedHit[]> {
    const baseFn = this.base.selectDetailed;
    if (baseFn === undefined) {
      throw new Error(
        "reranker: base retriever does not expose selectDetailed — match provenance is unavailable " +
          "through this chain (fail-closed; a hit without `matched` would read as 'no lists matched')",
      );
    }
    const maxK = opts?.maxK;
    const pool = await baseFn.call(this.base, query, withPool(opts, this.poolK(opts)));
    const bound = (hs: readonly RankedHit[]) => (maxK !== undefined ? hs.slice(0, maxK) : hs);
    if (pool.length <= 1) return bound(pool);
    this.attempts++;
    try {
      const order = await this.rankPool(
        query,
        pool.map((h) => h.cellId),
        opts,
      );
      const byId = new Map(pool.map((h) => [h.cellId, h]));
      return bound(order.map((o) => ({ ...byId.get(o.cellId)!, ...(Number.isFinite(o.score) ? { score: o.score } : {}), ...(o.ofDay === true ? { ofDay: true as const } : {}), ...(o.on === undefined ? {} : { on: o.on }), ...(o.elsewhen === true ? { elsewhen: true as const } : {}), ...(o.within === true ? { within: true as const } : {}) })));
    } catch (err) {
      if (err instanceof SessionClosedError) throw err;
      this.fallbacks++;
      this.notifyFallback(err);
      return bound(pool);
    }
  }

  async selectScored(query: string, opts?: SelectOpts): Promise<readonly ScoredHit[]> {
    const maxK = opts?.maxK;
    const pool = await this.base.select(query, withPool(opts, this.poolK(opts)));
    if (pool.length === 0) return [];
    const bound = (hits: ScoredHit[]) => (maxK !== undefined ? hits.slice(0, maxK) : hits);
    this.attempts++;
    try {
      return bound(await this.rankPool(query, pool, opts));
    } catch (err) {
      if (err instanceof SessionClosedError) throw err;
      this.fallbacks++;
      this.notifyFallback(err);
      return bound(pool.map((cellId) => ({ cellId, score: Number.POSITIVE_INFINITY })));
    }
  }
}
