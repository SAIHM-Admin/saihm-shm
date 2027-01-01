import { withPool, type AdmissionOpts, type Scope, type SelectOpts } from "../retrieval/scope.js";
import { inForce } from "../retrieval/replaced.js";
import type { Around, InsideHit, Passages, RankRetriever, ScoredHit } from "../answer/answer_layer.js";
import { asksHeld, dayless, daysAsked, nearest, nearestAmong, nearestPlace, speaksOf, yearlyOf } from "../retrieval/days.js";
import { ANSWERS, answering, asksInside, LONE, LONE_OWN, REPEATS_BESIDE, UNSAID, firstOf, isOf, placedByYear, stemOf } from "../retrieval/inside.js";
import type { Things } from "../retrieval/things.js";
import { asks, asksForOnesOwn, holding, PART, read } from "../retrieval/words.js";
import type { BodySource } from "../answer/types.js";
import { SessionClosedError } from "../retrieval/session_closed.js";

export interface InjectionBudget {
  readonly maxItems: number;
  readonly maxChars?: number;
  readonly maxTokens?: number;
}

export const DEFAULT_INJECTION_BUDGET: InjectionBudget = { maxItems: 5 };

import { estimateTokens, type TokenEstimate } from "./token_estimate.js";
export { estimateTokens, type TokenEstimate } from "./token_estimate.js";

export interface InjectedMemory {
  readonly cellId: string;
  readonly text: string;
  readonly rank: number;
  readonly epoch: number;
  readonly tier: string;
  readonly partial: boolean;
  readonly chars: number;
  readonly score?: number;
  readonly alsoAsked?: true;
  readonly passage?: string;
  readonly around?: Around;
}

export interface InjectionDrop {
  readonly cellId: string;
  readonly rank: number;
  readonly reason: "below-floor" | "unavailable" | "char-budget" | "token-budget" | "another-thing";
  readonly score?: number;
}

export interface InjectionResult {
  readonly cue: string;
  readonly injected: readonly InjectedMemory[];
  readonly budget: InjectionBudget;
  readonly usedChars: number;
  readonly usedTokens?: number;
  readonly dropped: readonly InjectionDrop[];
  readonly unlooked?: true;
  readonly passages?: (cellIds: readonly string[], until?: number) => Promise<Passages>;
  readonly relevanceFloor?: number;
  readonly scope?: string;
}

export interface CueGroups {
  readonly first?: string;
  readonly beside?: ReadonlyMap<string, number>;
  readonly around?: ReadonlyMap<string, number>;
  readonly from?: ReadonlySet<string>;
  readonly wants?: Wanted;
  readonly tells?: boolean;
  readonly hint?: boolean;
  readonly inside?: string;
  readonly told?: readonly string[];
  readonly wrong?: number;
  readonly groups: readonly (readonly string[])[];
  readonly whole?: string;
  readonly alone?: boolean;
  readonly people?: readonly string[];
}

export type CueDeriver = (taskContext: string) => string | CueGroups;

const ONESELF = new RegExp(`^[^\\p{L}]*(?:${[
  "(?:about|über|à propos de|sobre|su(?: di)?|over) (?:me|myself|mich|moi|mí|mim|mij|the user)(?!\\p{L})",
  "(?:me|myself|ich|moi|yo|io|eu|ik|(?:the )?user)(?=\\s*[:,;(\u2013\u2014-]|[^\\p{L}\\p{N}]*$)",
  "(?:the )?user (?:profile|role|background|preferences?|info|context|persona)(?!\\p{L})", "(?:my |mein |mon |mi |il mio |o meu |mijn )?(?:profile?|profil|perfil|profilo|profiel)(?=[^\\p{L}\\p{N}]*$)",
  "(?:who i am|my details|wer ich bin|qui je suis|quién soy|chi sono|quem sou|wie ik ben)(?!\\p{L})",
].join("|")})`, "iu");
const isOneself = ({ cellId, text }: ScoredHit): boolean => ONESELF.test(cellId.slice(cellId.lastIndexOf(":") + 1).replace(/[-_]+/g, " ")) || (text !== undefined && ONESELF.test(text));
const TEXTS_SHARE = 0.45;
const CUE_POOL = 8;
const WHOLE_POOL = 30;
const BESIDE_POOL = 12;
const LABEL_CHARS = 180;

const lead = (scores: readonly (readonly [string, number])[], floor: number): number => (scores.length === 0 ? -1 : scores[0]![1] - Math.max(scores[1]?.[1] ?? floor, floor));
const SURER = 1, WORSE = 2;
const SHARE = 5, ALIKE = 0.7;
const CLEAR = 3;

function shares(texts: ReadonlyMap<string, string>, words: ReadonlyMap<string, number>): (id: string) => number {
  const of = holding(words), held = new Map([...texts].map(([id, text]) => [id, of(text).weight])), most = Math.max(1, ...held.values());
  return (id) => Math.min(1, (held.get(id) ?? 0) / (ALIKE * most));
}

const NO_WORD = 5;

export interface Wanted {
  readonly text: string;
  readonly names: readonly string[];
}
const MOST_NAMES = 4;
function withName({ text, names }: Wanted, thingsOf: (words: readonly string[]) => Things): string | undefined {
  const itself = new Set(read(text).map((x) => x.w)), said = names.map((name) => ({ name, words: read(name).filter((x) => x.tells).map((x) => x.w) })), things = thingsOf(said.flatMap(({ words }) => words));
  const others = said.map(({ name, words }) => ({ name, kinds: words.flatMap((w) => things(w) ?? []) })).filter(({ kinds }) => kinds.length > 0);
  if (others.length === 0) return undefined;
  const meant = others.filter(({ kinds }) => kinds.some((kind) => ![...kind].some((w) => itself.has(w)))).map(({ name }) => name);
  return meant.length === 0 ? text : `${meant.slice(0, MOST_NAMES).join(" ")}: ${text}`;
}

function besideDay(question: string, ranked: readonly string[], says: (id: string) => string): string | undefined {
  const words = (id: string): readonly string[] => read(says(id)).map((x) => x.w), first = words(ranked[0] ?? "");
  const lacks = read(dayless(question)).filter((x) => x.tells).map((x) => ({ stem: stemOf(x.w), name: x.big })).filter(({ stem }) => !first.some((w) => isOf(stem, w)));
  const having = (some: typeof lacks): string | undefined => (some.length === 0 ? undefined : ranked.slice(1).find((id) => words(id).some((w) => some.some(({ stem }) => isOf(stem, w)))));
  return having(lacks.filter(({ name }) => name)) ?? having(lacks);
}

const BESIDE_A_TIME = -5;
const NAMED = -4;
function on(person: string, found: readonly ScoredHit[]): readonly ScoredHit[] {
  const sure = found.filter((h) => h.score >= ANSWERS), name = read(person).filter((x) => x.tells).map((x) => x.w);
  if (sure.length > 0 || name.length === 0) return sure;
  const somewhat = found.filter((h) => h.score >= NAMED);
  const has = (words: readonly string[]): readonly ScoredHit[] => somewhat.filter((h) => { const its = new Set(read(`${h.cellId} ${h.text ?? ""}`).map((x) => x.w)); return words.every((w) => its.has(w)); }), whole = has(name);
  return (whole.length > 0 ? whole : has(name.slice(-1))).slice(0, 1);
}

const AS_WELL = 3;

const TOO_MANY = 4;

function elsewhere(top: readonly string[], question: ReadonlyMap<string, number>, textOf: ReadonlyMap<string, string>, around: ReadonlyMap<string, number>, from: ReadonlySet<string>, thingsOf: (words: ReadonlySet<string>) => Things): ReadonlySet<string> {
  const out = new Set<string>(), of = holding(around), source = holding(new Map([...from].map((name) => [name, 1]))), sources = new Set([...from].flatMap((name) => name.split(" ")));
  const about = new Map([...textOf].filter(([id]) => question.has(id) || top.includes(id)).map(([id, text]) =>
    [id, { ...of(text), tells: new Set(read(text).filter((x) => x.tells).map((x) => x.w)), foreign: from.size > 0 && source(text).weight === 0 }]));
  const things = thingsOf(new Set([...sources, ...[...about.values()].flatMap((a) => [...a.tells])]));
  const tooMany = (): boolean => {
    const names = new Set<string>();
    for (const id of question.keys()) {
      const its = about.get(id), name = its?.foreign ? [...its.tells].filter((w) => !PART.has(w) && things(w, id) !== undefined).join(" ") : "";
      if (name !== "" && names.add(name).size >= TOO_MANY) return true;
    }
    return false;
  };
  let many: boolean | undefined;
  for (const id of top) {
    const score = question.get(id), mine = about.get(id);
    if (mine === undefined) continue;
    const its = [...mine.tells].flatMap((w) => {
      const others = things(w, id);
      return others === undefined ? [] : [{ w, others: [...others].filter((o) => !mine.tells.has(o)) }];
    });
    const unnamed = (is: (thing: (typeof its)[number]) => boolean): typeof its => {
      const those = its.filter(is);
      return those.some(({ w }) => mine.words.has(w)) ? [] : those;
    };
    const goes = (other: string, s: number): boolean => {
      const that = about.get(other);
      if (other === id || that === undefined || s < score! - AS_WELL || mine.names.some((n) => !that.names.includes(n))) return false;
      return unnamed(({ w, others }) => !that.tells.has(w) && others.some((o) => that.tells.has(o))).some(({ others }) => others.some((o) => that.words.has(o)))
        || (mine.foreign && that.foreign && unnamed(({ w }) => !that.tells.has(w)).some(({ w }) => !PART.has(w)) && (many ??= tooMany()));
    };
    if ((mine.foreign && unnamed(({ others }) => others.some((o) => sources.has(o))).length > 0) || (score !== undefined && [...question].some(([other, s]) => goes(other, s)))) out.add(id);
  }
  return out;
}

const EACH = 5;

const inTurn = <T>(lists: readonly (readonly T[])[]): T[] =>
  Array.from({ length: Math.max(0, ...lists.map((l) => l.length)) }, (_, i) => lists.flatMap((l) => (i < l.length ? [l[i]!] : []))).flat();

export const defaultCueDeriver = (taskContext: string): string => taskContext.replace(/\s+/g, " ").trim();

function nonNegIntElse(v: number | undefined, dflt: number): number {
  return Number.isFinite(v) && (v as number) >= 0 ? Math.floor(v as number) : dflt;
}

export class ProactiveInjector {
  private readonly deriveCue: CueDeriver;

  private readonly tokenEstimate: TokenEstimate;

  private readonly onResult: ((result: InjectionResult) => void) | undefined;

  constructor(
    private readonly retriever: RankRetriever,
    private readonly bodies: BodySource,
    private readonly cfg: {
      budget?: InjectionBudget;
      deriveCue?: CueDeriver;
      relevanceFloor?: number;
      cueTimeMs?: number;
      tokenEstimate?: TokenEstimate;
      onResult?: (result: InjectionResult) => void;
      newerOf?: (cellId: string, on: AdmissionOpts) => string | undefined;
    } = {},
  ) {
    this.deriveCue = cfg.deriveCue ?? defaultCueDeriver;
    this.tokenEstimate = cfg.tokenEstimate ?? estimateTokens;
    this.onResult = cfg.onResult;
  }

  async assemble(
    taskContext: string,
    budgetOverride?: InjectionBudget,
    asOfEpoch?: number,
    scope?: Scope,
  ): Promise<InjectionResult> {
    const result = await this.assembleCore(taskContext, budgetOverride, asOfEpoch, scope);
    if (this.onResult !== undefined) {
      try {
        this.onResult(result);
      } catch {
      }
    }
    return result;
  }

  private async assembleCore(
    taskContext: string,
    budgetOverride?: InjectionBudget,
    asOfEpoch?: number,
    scope?: Scope,
  ): Promise<InjectionResult> {
    const rawBudget = budgetOverride ?? this.cfg.budget ?? DEFAULT_INJECTION_BUDGET;
    const maxItems = nonNegIntElse(rawBudget.maxItems, DEFAULT_INJECTION_BUDGET.maxItems);
    const maxChars =
      Number.isFinite(rawBudget.maxChars) && (rawBudget.maxChars as number) >= 1
        ? Math.floor(rawBudget.maxChars as number)
        : undefined;
    const maxTokens =
      Number.isFinite(rawBudget.maxTokens) && (rawBudget.maxTokens as number) >= 1
        ? Math.floor(rawBudget.maxTokens as number)
        : undefined;
    const budget: InjectionBudget = {
      maxItems,
      ...(maxChars !== undefined ? { maxChars } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
    };

    const wantFloor = Number.isFinite(this.cfg.relevanceFloor) && typeof this.retriever.selectScored === "function";
    const floor = wantFloor ? (this.cfg.relevanceFloor as number) : undefined;

    const derived = this.deriveCue(taskContext);
    const { groups: given, whole: all, alone, first, beside, around = beside, from, wants, inside, told = [], wrong, hint = false, people = [] }: CueGroups = typeof derived === "string" ? { groups: [[derived]] } : derived;
    const whole = all === "" ? undefined : all, head = first === "" ? undefined : first;
    const groups = given.map((g) => g.filter((c) => c !== "")).filter((g) => g.length > 0);
    let sought = inside;
    if (groups.length === 0 && alone === true && whole !== undefined) groups.push([whole]);
    if (groups.length === 0 && head !== undefined) groups.push([head]);
    if (wants !== undefined && groups.length > 0 && maxItems > 0 && this.retriever.things !== undefined) {
      const named = withName(wants, (words) => this.retriever.things!(words, { ...(asOfEpoch !== undefined ? { asOfEpoch } : {}), ...(scope !== undefined ? { scope } : {}) }));
      if (named !== undefined) {
        groups[0] = [named, ...groups[0]!];
        if (sought !== undefined) sought = named;
      }
    }
    const persons = people.length > 0 && groups.length > 0 ? groups.push([...people]) - 1 : -1;
    const cues = groups.flat();
    const several = new Set([...(head !== undefined ? [head] : []), ...cues, ...(whole !== undefined ? [whole] : [])]).size > 1 || beside !== undefined;
    const near = (q: string): string => {
      const heavy = [...(beside ?? [])].map(([name, weight]) => [name.split(/[ +]+/), name.includes("+") ? 0 : weight] as const).sort(([a, x], [b, y]) => b.length * y - a.length * x), taken = new Map<string, string>();
      for (const w of heavy.flatMap(([words]) => words)) if (taken.size < 4 && !taken.has(w.replace(/s$/, ""))) taken.set(w.replace(/s$/, ""), w);
      return [...taken.values(), q].join(" ");
    };
    let cue = several && alone === true && whole !== undefined ? whole : head !== undefined && cues.length === 1 ? near(head) : cues.join("\n");
    const dropped: InjectionDrop[] = [];
    if (cue === "" || maxItems === 0) {
      const base = { cue, injected: [], budget, usedChars: 0, dropped };
      return {
        ...base,
        ...(maxTokens !== undefined ? { usedTokens: 0 } : {}),
        ...(floor !== undefined ? { relevanceFloor: floor } : {}),
        ...(scope !== undefined ? { scope: scope.name } : {}),
      };
    }

    const selOpts: SelectOpts = withPool(
      {
        ...(asOfEpoch !== undefined ? { asOfEpoch } : {}),
        ...(scope !== undefined ? { scope } : {}),
      },
      maxItems,
    );
    const scoreOf = new Map<string, number>(), textOf = new Map<string, string>(), passageOf = new Map<string, string>(), aroundOf = new Map<string, Around>(), judged = new Map<string, string>(), ofDay = new Set<string>(), ofAnother = new Set<string>();
    const dayOf = new Map<string, number>(), ofMonth = new Set<string>(), keepDay = (h: ScoredHit): void => { if (h.on !== undefined) dayOf.set(h.cellId, h.on); if (h.within === true) ofMonth.add(h.cellId); };
    const repeated = new Set<string>();
    let known = -Infinity;
    let unlooked = false;
    const hurried = (): void => void (unlooked = true);
    const lookInside = async (order: readonly string[], best: number, until: number): Promise<string[]> => {
      if (floor === undefined || this.retriever.inside === undefined || (sought === undefined && told.length === 0)) return [...order];
      const fit = order.filter((id) => !(scoreOf.get(id)! < floor)), answers = this.retriever.everywhere === true || (sought !== undefined && asksInside(sought, fit.map((id) => ({ cellId: id, ofDay: ofDay.has(id), on: dayOf.get(id), within: ofMonth.has(id) })))) ? Infinity : Math.max(UNSAID, floor);
      const question = best >= answers ? undefined : sought, toldToo = told.length > 0 && !(known >= answers);
      if (question === undefined && told.length === 0) return [...order];
      const hits = await this.retriever.inside(question ?? "", { ...selOpts, also: firstOf(fit), told, toldToo, until, unjudged: hurried }).catch((err: unknown) => {
        if (err instanceof SessionClosedError) throw err;
        return [];
      });
      const { order: all, came } = placedByYear(question ?? "", fit, (id) => scoreOf.get(id)!, hits, dayOf, floor, asksForOnesOwn(question ?? "") ? LONE_OWN : LONE, ofAnother);
      for (const { cellId, text } of came) textOf.set(cellId, `${textOf.get(cellId) ?? ""} ${text ?? ""}`);
      for (const h of hits) {
        judged.set(h.cellId, `${judged.get(h.cellId) ?? ""} ${h.passage}`);
        if (h.ofDay === true) ofDay.add(h.cellId);
      }
      const shown = new Set<string>();
      for (const { cellId, score, passage, around, repeats, said } of hits) if ((score >= Math.max(floor, ANSWERS) || came.some((h) => h.cellId === cellId && h.passage === passage)) && !shown.has(cellId)) {
        shown.add(cellId);
        if (repeats === true) repeated.add(cellId);
        passageOf.set(cellId, passage);
        if (around !== undefined) aroundOf.set(cellId, around);
        else aroundOf.delete(cellId);
        scoreOf.set(cellId, Math.max(said === true ? ANSWERS : score, scoreOf.get(cellId) ?? -Infinity));
      }
      return [...new Set([...all, ...order])];
    };
    const passages = async (cellIds: readonly string[], until = Infinity): Promise<Passages> => answering(await this.retriever.inside!(sought ?? "", { ...selOpts, among: new Set(cellIds), each: EACH, pool: EACH * cellIds.length, told, toldToo: true, until }));
    let ranked: string[] = [], also: string | undefined;
    const question = head ?? groups[0]![0]!, days = floor === undefined ? [] : daysAsked(question), dated = days.length > 0, another = days.length > 1 || days[0]?.each === true;
    const labelsBy = (until: number, time: number): number => (until === Infinity || !dated || days.every((d) => d.passing === true) ? Infinity : until - time * TEXTS_SHARE);
    const share = (): void => {
      if (asksHeld(days)) ranked = ranked.filter((id) => ofDay.has(id) || !(scoreOf.get(id)! < BESIDE_A_TIME) || speaksOf(days, id, `${textOf.get(id) ?? ""} ${judged.get(id) ?? ""}`));
      const fit = !dated || !ofDay.has(ranked[0] ?? "") ? [] : ranked.filter((id) => !(scoreOf.get(id)! < floor!));
      if (fit.length > 0 && !(another && ofDay.has(fit[1] ?? ""))) {
        const elsewhen = yearlyOf(ranked, nearest(days), question), isElse = (id: string): boolean => !ofDay.has(id) && !elsewhen.has(id);
        also = besideDay(question, fit, (id) => `${id} ${textOf.get(id) ?? ""} ${passageOf.get(id) ?? ""}`) ?? (asksHeld(days) ? fit.find((id) => isElse(id) && scoreOf.get(id)! >= BESIDE_A_TIME) : days.every((d) => d.passing === true) && asks(dayless(question)) ? fit.find(isElse) : undefined);
      }
      if (also !== undefined) ranked = [ranked[0]!, also, ...ranked.slice(1).filter((id) => id !== also)];
      if (dayOf.size > 1) {
        const fits = ranked.filter((id) => !(scoreOf.get(id)! < floor!)), out = nearestAmong(question, fits, dayOf), near = nearestPlace(question, fits, dayOf)?.near;
        if (near !== undefined && out[1] === near) also = near;
        ranked = [...out, ...ranked.filter((id) => scoreOf.get(id)! < floor!)];
      }
    };
    if (several && typeof this.retriever.selectScored === "function") {
      const time = this.cfg.cueTimeMs ?? Infinity;
      const start = performance.now(), until = start + time, untilEach = start + 1.75 * time, labels = labelsBy(until, time);
      const fits = (s: number): boolean => floor === undefined || !(s < floor);
      const best = groups.map(() => new Map<string, number>()), own = new Map<string, number>();
      const asked: string[] = [], plainly = new Map<string, number>();
      const has = beside === undefined || floor === undefined ? undefined : holding(beside), pasted = new Set(best.slice(1));
      let who: string | undefined;
      const keep = (of: Map<string, number>, found: readonly ScoredHit[], one: string): void => {
        const all = of !== best[persons] ? found : on(one, found.filter((h) => !isOneself(h))).map((h) => ({ ...h, score: ANSWERS }));
        if (of === best[persons]) who ??= all[0]?.cellId;
        const hits = has === undefined || !pasted.has(of) ? all : all.filter((h) => !(h.score < floor! + NO_WORD) || h.text === undefined || has(h.text).weight > 0);
        for (const h of hits) if (h.text !== undefined) textOf.set(h.cellId, h.text);
        for (const h of hits) if (h.ofDay === true) ofDay.add(h.cellId);
        hits.forEach(keepDay);
        for (const h of hits) for (const scores of beside !== undefined && of === own ? [of] : [of, scoreOf]) if (!scores.has(h.cellId) || h.score > scores.get(h.cellId)!) scores.set(h.cellId, h.score);
      };
      const unjudged: (readonly [Map<string, number>, readonly ScoredHit[]])[] = [];
      const ask = async (one: string, of: Map<string, number>, pool: number, by: number): Promise<number> => {
        const words = of === own && beside !== undefined ? { words: beside } : {}, texts = around !== undefined || dated || of === best[persons] ? { texts: true } : {};
        const at = performance.now(), time = by === Infinity ? {} : { until: by, unjudged: (n: number): void => { left = n; hurried(); } };
        let left = 0;
        const hits = await this.retriever.selectScored!(one, { ...selOpts, maxK: head !== undefined ? pool : Math.min(maxItems, pool), pool, ...words, ...texts, ...time });
        if (hits.some((h) => h.score === Infinity)) unjudged.push([of, hits]);
        else if ("words" in words && hits.length > 0 && hits.every((h) => h.text === undefined)) keep(of, await this.retriever.selectScored!(near(one), { ...selOpts, maxK: pool, pool, ...texts, ...time }), one);
        else {
          keep(of, hits, one);
          if (of === best[0] && one === groups[0]![0]) for (const h of hits) { plainly.set(h.cellId, h.score); if (h.elsewhen === true) ofAnother.add(h.cellId); }
          if (wrong !== undefined && of === best[wrong]) known = Math.max(known, ...hits.map((h) => h.score));
        }
        asked.push(one);
        return ((performance.now() - at) * CUE_POOL) / Math.max(1, pool - left);
      };
      let longest = 0;
      try {
        const turns = groups.map((g, i) => [...(i === 0 && head !== undefined ? [[own, head] as const] : []), ...g.map((c) => [best[i]!, c] as const)]);
        for (const [of, one] of inTurn(turns)) {
          const end = Math.min(asked.length < groups.length + (head !== undefined ? 1 : 0) ? untilEach : until, labels);
          if (asked.length > 0 && performance.now() + longest > end) break;
          const pool = of === own && beside !== undefined ? BESIDE_POOL : head !== undefined && of !== own && whole === undefined && cues.length === 1 && performance.now() + (longest * WHOLE_POOL) / CUE_POOL <= end ? WHOLE_POOL : CUE_POOL;
          longest = Math.max(longest, await ask(one, of, pool, end));
        }
        if (whole !== undefined && (alone === true || [...scoreOf.values()].some(fits))) {
          const longer = (whole.length + LABEL_CHARS) / (Math.max(...asked.map((c) => c.length)) + LABEL_CHARS);
          const pool = (asked.includes(whole) ? [WHOLE_POOL] : [WHOLE_POOL, CUE_POOL]).find((n) => performance.now() + (longest * longer * n) / CUE_POOL <= Math.min(until, labels));
          if (pool !== undefined) {
            best.push(new Map());
            await ask(whole, best.at(-1)!, pool, Math.min(until, labels));
          }
        }
      } catch (err) {
        if (asked.length === 0 || err instanceof SessionClosedError) throw err;
      }
      const judged = scoreOf.size > 0 || (!hint && own.size > 0);
      if (!judged) for (const [of, hits] of unjudged) keep(of, hits, "");
      cue = [...new Set(asked)].join("\n");
      const byScore = (scores: ReadonlyMap<string, number>): [string, number][] => [...scores].sort(([, a], [, b]) => (b > a ? 1 : b < a ? -1 : 0));
      const low = floor ?? -Infinity;
      const lists = best.map(byScore);
      let ahead = false;
      if (beside !== undefined) {
        const question = best[0]!, all = new Map(judged ? question : [...[...own].filter(([id]) => !hint || question.has(id)), ...question]);
        for (const [id, s] of own) if ((!hint || (question.has(id) && fits(question.get(id)!))) && !(s < question.get(id)!)) {
          all.set(id, s);
          scoreOf.set(id, Math.max(s, scoreOf.get(id) ?? s));
        }
        const share = shares(new Map([...textOf].filter(([id]) => all.has(id))), beside);
        const order = [...all].map(([id, s]) => [id, s, s + SHARE * share(id)] as const).sort(([, , a], [, , b]) => (b > a ? 1 : b < a ? -1 : 0)).map(([id, s]): [string, number] => [id, s]);
        const sure = order.findIndex(([id]) => share(id) === 1);
        if (sure > 1) order.splice(1, 0, ...order.splice(sure, 1));
        const plain = byScore(question).filter(([, s]) => fits(s)), clear = hint || !(lead(plain, low) >= CLEAR) ? -1 : order.findIndex(([id]) => id === plain[0]![0]);
        if (clear > 1) order.splice(1, 0, ...order.splice(clear, 1));
        lists[0] = order;
        ahead = !hint && typeof derived !== "string" && derived.tells === true && [...question.values()].some(fits);
      } else if (head !== undefined) {
        const parts = lists[0] ?? [], mine = byScore(own), a = lead(mine, low), b = lead(parts, low);
        const [ahead, after] = !(b > a + SURER && !(parts[0]![1] < (mine[0]?.[1] ?? low) - WORSE)) ? [mine, parts] : [parts, mine];
        const others = [...ahead.slice(1), ...after].sort(([, x], [, y]) => (y > x ? 1 : y < x ? -1 : 0));
        lists[0] = [...new Map([...ahead.slice(0, 1), ...others].map(([id]) => [id, scoreOf.get(id)!] as const))];
      }
      const [mine = [], ...others] = lists.map((l) => l.filter(([, s]) => fits(s)));
      ranked = [...(ahead ? [...mine, ...inTurn(others)] : inTurn([mine, ...others])), ...inTurn(lists.map((l) => l.filter(([, s]) => !fits(s))))].map(([id]) => id);
      ranked = await lookInside([...new Set(ranked)], Math.max(-Infinity, ...[...plainly].filter(([id]) => !ofAnother.has(id)).map(([, s]) => s)), until);
      if (who !== undefined && ranked.indexOf(who) > 1) ranked = [ranked[0]!, who, ...ranked.slice(1).filter((id) => id !== who)];
      share();
      if (around !== undefined && !hint && this.retriever.things !== undefined) {
        const top = [...new Set(ranked)].filter((id) => fits(scoreOf.get(id)!)).slice(0, maxItems), question = new Map([...plainly, ...[...passageOf.keys()].map((id) => [id, scoreOf.get(id)!] as const)].filter(([, s]) => fits(s)));
        const other = top.length === 0 ? new Set<string>() : elsewhere(top, question, textOf, around, from ?? new Set(), (words) => this.retriever.things!(words, selOpts));
        const out = new Set([...other].filter((id) => !repeated.has(id)));
        if (out.size > 0) {
          ranked = ranked.filter((id) => !out.has(id) && (top.includes(id) || !fits(scoreOf.get(id)!)));
          for (const id of out) dropped.push({ cellId: id, rank: top.indexOf(id) + 1, reason: "another-thing", score: scoreOf.get(id)! });
        }
      }
    } else if (floor !== undefined) {
      const time = this.cfg.cueTimeMs ?? Infinity, until = performance.now() + time;
      const scored = await this.retriever.selectScored!(cue, { ...selOpts, ...(dated ? { texts: true } : {}), ...(until !== Infinity ? { until: Math.min(until, labelsBy(until, time)), unjudged: hurried } : {}) });
      ranked = scored.map((h) => h.cellId);
      for (const h of scored) {
        if (!scoreOf.has(h.cellId)) scoreOf.set(h.cellId, h.score);
        if (h.text !== undefined) textOf.set(h.cellId, h.text);
        if (h.ofDay === true) ofDay.add(h.cellId);
        keepDay(h);
        if (h.elsewhen === true) ofAnother.add(h.cellId);
      }
      if (wrong !== undefined) known = scored[0]?.score ?? known;
      ranked = await lookInside([...new Set(ranked)], scored.find((h) => h.elsewhen !== true)?.score ?? -Infinity, until);
      share();
    } else {
      ranked = await this.retriever.select(cue, selOpts);
    }
    if (this.cfg.newerOf !== undefined) {
      const fits = ranked.filter((id) => floor === undefined || !(scoreOf.get(id)! < floor)), now = inForce(fits.map((cellId) => ({ cellId, score: scoreOf.get(cellId) })), (id) => { const cellId = this.cfg.newerOf!(id, selOpts); return cellId === undefined ? undefined : { cellId, score: scoreOf.get(cellId) }; }, maxItems);
      for (const { cellId, score } of now) if (score !== undefined) scoreOf.set(cellId, score);
      ranked = [...now.map(({ cellId }) => cellId), ...ranked];
    }
    const seen = new Set<string>();
    const candidates: { id: string; rank: number }[] = [];
    for (const id of ranked) {
      if (seen.has(id)) continue;
      seen.add(id);
      candidates.push({ id, rank: candidates.length + 1 });
      if (candidates.length === maxItems) break;
    }

    const surviving = candidates.filter(({ id, rank }) => {
      if (floor === undefined) return true;
      const s = scoreOf.get(id);
      if (s !== undefined && s < floor) {
        dropped.push({ cellId: id, rank, reason: "below-floor", score: s });
        return false;
      }
      return true;
    });

    const fetched = await this.bodies.fetchByIds(surviving.map((c) => c.id), { query: cue });
    const byId = new Map(fetched.map((b) => [b.cellId, b]));

    const injected: InjectedMemory[] = [];
    let usedChars = 0;
    let usedTokens = 0;
    let charCapped = false;
    let tokenCapped = false;
    for (const { id, rank } of surviving) {
      const body = byId.get(id);
      if (!body) {
        dropped.push({ cellId: id, rank, reason: "unavailable" });
        continue;
      }
      const chars = body.plaintext.length;
      if (charCapped || (maxChars !== undefined && usedChars + chars > maxChars)) {
        charCapped = true;
        dropped.push({ cellId: id, rank, reason: "char-budget" });
        continue;
      }
      let tokens = 0;
      if (maxTokens !== undefined) {
        try {
          const t = this.tokenEstimate(body.plaintext);
          tokens = Number.isFinite(t) && t >= 0 ? t : Number.POSITIVE_INFINITY;
        } catch {
          tokens = Number.POSITIVE_INFINITY;
        }
        if (tokenCapped || usedTokens + tokens > maxTokens) {
          tokenCapped = true;
          dropped.push({ cellId: id, rank, reason: "token-budget" });
          continue;
        }
      }
      usedChars += chars;
      usedTokens += tokens;
      injected.push({
        cellId: id,
        text: body.plaintext,
        rank,
        epoch: body.epoch,
        tier: body.tier,
        partial: body.partial === true,
        chars,
        ...(Number.isFinite(scoreOf.get(id)) ? { score: repeated.has(id) ? Math.min(scoreOf.get(id)!, REPEATS_BESIDE) : scoreOf.get(id)! } : {}),
        ...(id === also ? { alsoAsked: true as const } : {}),
        ...(passageOf.has(id) && body.plaintext.includes(passageOf.get(id)!) ? { passage: passageOf.get(id)!, ...(aroundOf.has(id) ? { around: aroundOf.get(id)! } : {}) } : {}),
      });
    }

    const result = { cue, injected, budget, usedChars, dropped };
    const floorHeld = floor !== undefined && [...scoreOf.values()].every((v) => Number.isFinite(v));
    return {
      ...result,
      ...(maxTokens !== undefined ? { usedTokens } : {}),
      ...(floorHeld ? { relevanceFloor: floor } : {}),
      ...(scope !== undefined ? { scope: scope.name } : {}),
      ...(unlooked ? { unlooked: true as const } : {}),
      ...((sought !== undefined || told.length > 0) && this.retriever.inside !== undefined && injected.length > 0 ? { passages } : {}),
    };
  }
}
