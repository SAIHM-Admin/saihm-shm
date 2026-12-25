import { withPool, type Scope, type SelectOpts } from "../retrieval/scope.js";
import type { RankRetriever, ScoredHit } from "../answer/answer_layer.js";
import { holding } from "../retrieval/words.js";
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
}

export interface InjectionDrop {
  readonly cellId: string;
  readonly rank: number;
  readonly reason: "below-floor" | "unavailable" | "char-budget" | "token-budget";
  readonly score?: number;
}

export interface InjectionResult {
  readonly cue: string;
  readonly injected: readonly InjectedMemory[];
  readonly budget: InjectionBudget;
  readonly usedChars: number;
  readonly usedTokens?: number;
  readonly dropped: readonly InjectionDrop[];
  readonly relevanceFloor?: number;
  readonly scope?: string;
}

export interface CueGroups {
  readonly first?: string;
  readonly beside?: ReadonlyMap<string, number>;
  readonly tells?: boolean;
  readonly hint?: boolean;
  readonly groups: readonly (readonly string[])[];
  readonly whole?: string;
  readonly alone?: boolean;
}

export type CueDeriver = (taskContext: string) => string | CueGroups;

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
    const { groups: given, whole: all, alone, first, beside, hint = false }: CueGroups = typeof derived === "string" ? { groups: [[derived]] } : derived;
    const whole = all === "" ? undefined : all, head = first === "" ? undefined : first;
    const groups = given.map((g) => g.filter((c) => c !== "")).filter((g) => g.length > 0);
    if (groups.length === 0 && alone === true && whole !== undefined) groups.push([whole]);
    if (groups.length === 0 && head !== undefined) groups.push([head]);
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
    const scoreOf = new Map<string, number>();
    let ranked: string[];
    if (several && typeof this.retriever.selectScored === "function") {
      const time = this.cfg.cueTimeMs ?? Infinity;
      const start = performance.now(), until = start + time, untilEach = start + 1.75 * time;
      const fits = (s: number): boolean => floor === undefined || !(s < floor);
      const best = groups.map(() => new Map<string, number>()), own = new Map<string, number>(), textOf = new Map<string, string>();
      const asked: string[] = [];
      const keep = (of: Map<string, number>, hits: readonly ScoredHit[]): void => {
        for (const h of hits) if (h.text !== undefined) textOf.set(h.cellId, h.text);
        for (const h of hits) for (const scores of beside !== undefined && of === own ? [of] : [of, scoreOf]) if (!scores.has(h.cellId) || h.score > scores.get(h.cellId)!) scores.set(h.cellId, h.score);
      };
      const unjudged: (readonly [Map<string, number>, readonly ScoredHit[]])[] = [];
      const ask = async (one: string, of: Map<string, number>, pool = CUE_POOL): Promise<number> => {
        const words = of === own && beside !== undefined ? { words: beside } : {}, texts = beside !== undefined ? { texts: true } : {};
        const at = performance.now();
        const hits = await this.retriever.selectScored!(one, { ...selOpts, maxK: head !== undefined ? pool : Math.min(maxItems, pool), pool, ...words, ...texts });
        if (hits.some((h) => h.score === Infinity)) unjudged.push([of, hits]);
        else if ("words" in words && hits.length > 0 && hits.every((h) => h.text === undefined)) keep(of, await this.retriever.selectScored!(near(one), { ...selOpts, maxK: pool, pool, ...texts }));
        else keep(of, hits);
        asked.push(one);
        return performance.now() - at;
      };
      let longest = 0;
      try {
        const turns = groups.map((g, i) => [...(i === 0 && head !== undefined ? [[own, head] as const] : []), ...g.map((c) => [best[i]!, c] as const)]);
        for (const [of, one] of inTurn(turns)) {
          const end = asked.length < groups.length + (head !== undefined ? 1 : 0) ? untilEach : until;
          if (asked.length > 0 && performance.now() + longest > end) break;
          const pool = of === own && beside !== undefined ? BESIDE_POOL : head !== undefined && of !== own && whole === undefined && cues.length === 1 && performance.now() + (longest * WHOLE_POOL) / CUE_POOL <= end ? WHOLE_POOL : CUE_POOL;
          longest = Math.max(longest, ((await ask(one, of, pool)) * CUE_POOL) / pool);
        }
        if (whole !== undefined && (alone === true || [...scoreOf.values()].some(fits))) {
          const longer = (whole.length + LABEL_CHARS) / (Math.max(...asked.map((c) => c.length)) + LABEL_CHARS);
          const pool = (asked.includes(whole) ? [WHOLE_POOL] : [WHOLE_POOL, CUE_POOL]).find((n) => performance.now() + (longest * longer * n) / CUE_POOL <= until);
          if (pool !== undefined) {
            best.push(new Map());
            await ask(whole, best.at(-1)!, pool);
          }
        }
      } catch (err) {
        if (asked.length === 0 || err instanceof SessionClosedError) throw err;
      }
      const judged = scoreOf.size > 0 || (!hint && own.size > 0);
      if (!judged) for (const [of, hits] of unjudged) keep(of, hits);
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
    } else if (floor !== undefined) {
      const scored = await this.retriever.selectScored!(cue, selOpts);
      ranked = scored.map((h) => h.cellId);
      for (const h of scored) if (!scoreOf.has(h.cellId)) scoreOf.set(h.cellId, h.score);
    } else {
      ranked = await this.retriever.select(cue, selOpts);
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
      });
    }

    const result = { cue, injected, budget, usedChars, dropped };
    const floorHeld = floor !== undefined && [...scoreOf.values()].every((v) => Number.isFinite(v));
    return {
      ...result,
      ...(maxTokens !== undefined ? { usedTokens } : {}),
      ...(floorHeld ? { relevanceFloor: floor } : {}),
      ...(scope !== undefined ? { scope: scope.name } : {}),
    };
  }
}
