import type { RankRetriever } from "../answer/answer_layer.js";
import { PseudoRelevanceExpander } from "../retrieval/query_expansion.js";
import { RerankingRankRetriever, type PassageSource, type PoolTextSource } from "../rerank/reranking_select.js";
import type { Reranker } from "../rerank/types.js";
import {
  ThreadLifecycleRankRetriever,
  assertThreadPoolWithinRerank,
  type DemoteMode,
  type StampLookup,
} from "../retrieval/thread_lifecycle.js";
import type { LeverProfile } from "../profile/lever_profile.js";
import { SessionClosedError } from "../retrieval/session_closed.js";

export const DEFAULT_RERANK_BODY_WINDOW = 256;

export interface BodyWindowSource {
  fetchByIds(ids: readonly string[]): Promise<readonly { cellId: string; plaintext: string }[]>;
}

export interface LeverStackDeps {
  readonly base: RankRetriever;
  readonly labelOf: (cellId: string) => string | undefined;
  readonly bodies?: BodyWindowSource;
  readonly reranker?: Reranker;
  readonly stampOf?: StampLookup;
  readonly onRerankFallback?: (err: unknown) => void;
  readonly passages?: PassageSource;
}

export interface PathLevers extends LeverProfile {
  readonly rerank?: boolean;
  readonly rare?: boolean;
  readonly insidePool?: number;
  readonly queryExpansionBeside?: boolean;
  readonly poolAtMost?: number;
  readonly everywhere?: boolean;
}

function rareFirst(base: RankRetriever): RankRetriever {
  const by = <O extends object>(opts: O | undefined): O => ({ ...opts, rare: true }) as unknown as O;
  return {
    select: (q, opts) => base.select(q, by(opts)),
    ...(base.selectScored === undefined ? {} : { selectScored: (q, opts) => base.selectScored!(q, by(opts)) }),
    ...(base.selectDetailed === undefined ? {} : { selectDetailed: (q, opts) => base.selectDetailed!(q, by(opts)) }),
    ...(base.things === undefined ? {} : { things: (words, opts) => base.things!(words, opts) }),
    ...(base.inside === undefined ? {} : { inside: (q, opts) => base.inside!(q, opts) }),
  };
}

export interface LeverStack {
  readonly retriever: RankRetriever;
  readonly rerankRetriever: RerankingRankRetriever | undefined;
  readonly threadRetriever: ThreadLifecycleRankRetriever | undefined;
}

export function composeLeverStack(deps: LeverStackDeps, profile: PathLevers): LeverStack {
  let retriever: RankRetriever = profile.rare === true ? rareFirst(deps.base) : deps.base;
  const reranker = profile.rerank === false ? undefined : deps.reranker;

  if (profile.queryExpansion) {
    const qe: { prfN?: number; prfM?: number; beside?: boolean } = {};
    if (profile.queryExpansionBeside !== undefined) qe.beside = profile.queryExpansionBeside;
    if (profile.queryExpansionN !== undefined) qe.prfN = profile.queryExpansionN;
    if (profile.queryExpansionM !== undefined) qe.prfM = profile.queryExpansionM;
    retriever = new PseudoRelevanceExpander(retriever, deps.labelOf, qe);
  }

  let rerankRetriever: RerankingRankRetriever | undefined;
  if (reranker) {
    const rr: { rerankK?: number; textOf?: PoolTextSource; passages?: PassageSource; onFallback?: (err: unknown) => void; insidePool?: number; everywhere?: boolean; poolAtMost?: number } = {};
    if (profile.poolAtMost !== undefined) rr.poolAtMost = profile.poolAtMost;
    if (profile.insidePool !== undefined) rr.insidePool = profile.insidePool;
    if (profile.everywhere !== undefined) rr.everywhere = profile.everywhere;
    if (deps.passages !== undefined) rr.passages = deps.passages;
    if (profile.rerankK !== undefined) rr.rerankK = profile.rerankK;
    if (deps.onRerankFallback !== undefined) rr.onFallback = deps.onRerankFallback;
    if (profile.rerankOnBody && !deps.bodies) {
      throw new Error(
        `composeLeverStack: rerankOnBody is on but no bodies source was supplied. Degrading to label ` +
          `rerank here would silently serve a DIFFERENT lever than the one asked for — the same ` +
          `silent-no-op this module refuses for threadLifecycle. (A body FETCH that fails at query ` +
          `time still degrades to label rerank on purpose; that is resilience, this is a config error.)`,
      );
    }
    if (profile.rerankOnBody && deps.bodies) {
      const win =
        Number.isFinite(profile.rerankBodyWindowChars) && (profile.rerankBodyWindowChars as number) >= 1
          ? Math.floor(profile.rerankBodyWindowChars as number)
          : DEFAULT_RERANK_BODY_WINDOW;
      const bodies = deps.bodies;
      rr.textOf = async (ids) => {
        const m = new Map<string, string>();
        try {
          for (const b of await bodies.fetchByIds(ids)) m.set(b.cellId, b.plaintext.slice(0, win));
        } catch (err) {
          if (err instanceof SessionClosedError) throw err;
        }
        return m;
      };
    }
    rerankRetriever = new RerankingRankRetriever(retriever, reranker, deps.labelOf, rr);
    retriever = rerankRetriever;
  }

  let threadRetriever: ThreadLifecycleRankRetriever | undefined;
  if (profile.threadLifecycle) {
    if (!deps.stampOf) {
      throw new Error(
        `composeLeverStack: threadLifecycle is on but no stampOf was supplied. Without a stamp source ` +
          `every cell is unstamped, so the lever would be a silent no-op rather than an error.`,
      );
    }
    assertThreadPoolWithinRerank({
      rerankK: profile.rerankK,
      threadPoolK: profile.threadPoolK,
      hasReranker: reranker !== undefined,
      allowWider: profile.allowThreadPoolWiderThanRerank,
    });
    const tc: { poolK?: number; maxThreadGroup?: number; join?: boolean; demote?: DemoteMode } = {};
    if (profile.threadPoolK !== undefined) tc.poolK = profile.threadPoolK;
    if (profile.threadMaxGroup !== undefined) tc.maxThreadGroup = profile.threadMaxGroup;
    if (profile.threadJoin !== undefined) tc.join = profile.threadJoin;
    if (profile.threadDemote !== undefined) tc.demote = profile.threadDemote;
    threadRetriever = new ThreadLifecycleRankRetriever(retriever, deps.stampOf, tc);
    retriever = threadRetriever;
  }

  return { retriever, rerankRetriever, threadRetriever };
}
