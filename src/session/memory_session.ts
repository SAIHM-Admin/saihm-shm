import type { Embedder } from "../embed/types.js";
import type { ListingPage, RecalledBody, SaihmReadPort } from "../saihm_client/types.js";
import { IgnoredParameterError, type OwnCellRead } from "../saihm_client/types.js";
import { derivedInSessionIds, lineageInSessionIds, type DerivedIdsStatus, type DerivedStoreWiring } from "./derived_ids.js";
import { checkEntitlement, type SubscriptionSource } from "../entitlement/entitlement.js";
import type { RrfConfig, SemanticRetriever } from "../retrieval/semantic.js";
import { EncryptedIndexStore, WRONG_KEY_REASON } from "../store/encrypted_store.js";
import { moveRawTenantFile, tenantFileInUse, tenantFilePath, type TenantFileMove } from "../store/tenant_file.js";
import { generalSweepCounts, type GeneralSweepCounts } from "../store/atomic_write.js";
import { buildWarmIndex, type WarmIndex } from "../store/warm_index.js";
import { SaihmBodySource, type SaihmBodySourceConfig } from "../answer/saihm_body_source.js";
import { CachingBodySource, DEFAULT_CACHE_CONFIG, type CacheStats } from "../answer/caching_body_source.js";
import { PersistentBodySource, listedDiffers, sameTie, type AtRestReconcile, type PersistentBodyStats, type VersionTie, type VersionView } from "../answer/persistent_body_source.js";
import { VersionFloors, type FloorHold, type ListedFloorVersion } from "../answer/supersede.js";
import { retrievalText } from "../retrieval/label_text.js";
import { SessionClosedError } from "../retrieval/session_closed.js";
import { OwnCellBodySource, type OwnCellBodyStats, type OwnCellReader } from "../answer/own_cell_body_source.js";
import { restoreOrCold, takeSnapshot, type TakeOutcome, type WarmStart } from "../store/warm_start.js";
import { decodeIndexPart, encodeIndexPart, IndexPartError, INDEX_PART_NAME } from "../store/index_snapshot.js";
import { CorpusWarmer, type WarmOptions, type WarmResult } from "../answer/corpus_warmer.js";
import type { BodySource, ServeStep } from "../answer/types.js";
import { bodiesNow, type BodyNow } from "../answer/bodies_now.js";
import type { RankRetriever } from "../answer/answer_layer.js";
import type { PassageSource, RerankingRankRetriever } from "../rerank/reranking_select.js";
import { composeLeverStack, type LeverStackDeps, type PathLevers } from "../tuning/lever_stack.js";
import { only, passagesOn, type Passage } from "../retrieval/inside.js";
import { inForceFor, nameKey, replacedBy } from "../retrieval/replaced.js";
import {
  ThreadLifecycleRankRetriever,
  parseLifecycle,
  DEFAULT_THREAD_LIFECYCLE,
} from "../retrieval/thread_lifecycle.js";
import type {
  ThreadLifecycleEffective,
  ThreadLifecycleStats,
  LifecycleStamp,
  StampLookup,
  DemoteMode,
} from "../retrieval/thread_lifecycle.js";
import type { Reranker } from "../rerank/types.js";
import { ProactiveInjector } from "../inject/proactive_injector.js";
import type { InjectionBudget, CueDeriver, TokenEstimate } from "../inject/proactive_injector.js";
import type { AtRestPresence, EncryptedBodyStore } from "../store/body_store.js";
import { ErasureBus, ErasureDetector, type ErasureListener, type HostLimit } from "../erasure/bus.js";
import { HostOwedLog } from "./host_owed_log.js";
import { IndexWatcher } from "../erasure/index_watcher.js";
import { FeedWatcher, FileFeedCursorStore, resolveFeedPath, type FeedCursorStore, type FeedFault, type FeedSink, type FeedWatcherStatus } from "../erasure/feed_watcher.js";
import { FileWithheldStore, MemoryWithheldStore, type WithheldStore } from "../erasure/withheld_store.js";
import { acquireWriterLockWithin, canonicalLockDir, type WriterLock } from "../store/writer_lock.js";
import { collectListing, decideFromIndex, decideFromListing, decideFromProbe, summarize, type ListingCandidate, type ProbeResult, type ReconcileCandidate, type ReconcileDecision, type ReconcileSummary } from "../erasure/reconcile.js";
import { resolveChangesPath } from "../erasure/changes_feed.js";
import { ChangeFeedFollower, FileChangesPositionStore, type ChangeFeedFollowerStatus, type ChangeFeedHooks } from "./change_feed.js";
import { parseServerFeatures } from "../saihm_client/server_features.js";
import type { Entitlement } from "../entitlement/entitlement.js";
import { FederatedReadPort } from "../saihm_client/federated_port.js";
import { MarkdownDirPort } from "../adapter/markdown_dir_port.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { open as openFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, join as joinPath } from "node:path";
import { ContentFingerprintIndex, contentFingerprint, fingerprintScope } from "../standing/content_fingerprint.js";
import { surfaceStanding } from "../standing/surface.js";
import type { StandingRecorder, StandingSurface } from "../standing/surface.js";
import type { StandingRecallConfig, EvidenceRef, StandingAnswer } from "../standing/standing_answers.js";
import type { FingerprintScope } from "../standing/content_fingerprint.js";
import type { LabelLookup } from "../rerank/reranking_retriever.js";
import { parseLabel, sourceHash } from "../ingest/parse.js";
import type { IngestStats, Namespace } from "../ingest/types.js";
import { scopeFrom, withLineage, composeScopes, type AdmissionOpts, type Scope, type ScopeSpec } from "../retrieval/scope.js";
import { isDerivedLabel } from "../derived/codec.js";
import { assembleThread, type ThreadAccount } from "../assemble/thread.js";
import { assembleHistory, epochsFromHits, type HistoryReport } from "../history/answerable.js";
import { assembleFleetReport, type FleetReport, type FleetRow, type FleetPolicy } from "../fleet/knowledge.js";
import { assembleComplianceReport, type ComplianceOptions, type ComplianceRefresh, type ComplianceReport, type ComplianceRowsReturn } from "../compliance/report.js";
import { planTiers, tierOf, type Tier, type TierPolicy, type TierPlan, type TierSignals } from "../tiers/membership.js";
import type { AuditTrail } from "../compliance/trail.js";
import type { InjectionResult } from "../inject/proactive_injector.js";
import { Consolidator, type RedundancyCluster } from "../consolidate/consolidator.js";
import type { IndexEntry } from "../saihm_client/types.js";
import { refusedBySaihm } from "../derived/erase_rule.js";
import { BRAKE_HELD } from "../derived/store.js";
import { SaihmDerivedStore, currentStep, stepBounded, stepClosed, withinStep, type RuleCheckInput, type StepBounds } from "../derived/store.js";
import type { RankedHit } from "../retrieval/semantic.js";
import type { FreshnessLookup } from "../assemble/brief.js";
import { verifyResume, type ResumeClaim, type ResumeReport, type Probe } from "../resume/resume.js";
import { ERASED_PART_NAME, ErasedRecord, decodeErasedPayload, encodeErasedPayload, type ErasedBlock } from "./erased_record.js";

export interface OpenMemorySessionOptions {
  readonly port: SaihmReadPort;
  readonly entitlement?: SubscriptionSource;
  readonly entitlementTimeoutMs?: number;
  readonly entitlementAttempts?: number;
  readonly embedder: Embedder;
  readonly store: EncryptedIndexStore;
  readonly tenantId?: string;
  readonly rrf?: Partial<RrfConfig>;
  readonly bodyConfig?: SaihmBodySourceConfig;
  readonly bodyStore?: EncryptedBodyStore;
  readonly tierLatency?: { record(tier: Tier, ms: number): void };
  readonly reranker?: Reranker;
  readonly rerankK?: number;
  readonly rerankOnBody?: boolean;
  readonly rerankBodyWindowChars?: number;
  readonly onRerankFallback?: (err: unknown) => void;
  readonly queryExpansion?: boolean;
  readonly queryExpansionN?: number;
  readonly queryExpansionM?: number;
  readonly excludeNamespaces?: readonly Namespace[];
  readonly threadLifecycle?: boolean;
  readonly threadJoin?: boolean;
  readonly threadDemote?: DemoteMode;
  readonly threadPoolK?: number;
  readonly allowThreadPoolWiderThanRerank?: boolean;
  readonly threadMaxGroup?: number;
  readonly stampOf?: (cellId: string) => LifecycleStamp;
  readonly standingStore?: StandingSessionStore;
  readonly standingBodies?: BodySource;
  readonly standingLabelOf?: LabelLookup;
  readonly derivedStore?: {
    load?(): Promise<void>;
    readonly ledgerSetAside?: Omit<NonNullable<VersionStats["ledgerSetAside"]>, "note"> | undefined;
    readonly onSourceErased: (cellId: string) => void | Promise<void>;
    readonly cascade?: (cellId: string, why?: string, at?: string) => Promise<{ readonly forgotten: readonly string[] }>;
    readonly lineageOf?: (cellId: string) => readonly string[] | undefined;
    readonly retirements?: () => ReadonlyMap<string, string>;
    list?(): Promise<readonly { readonly cellId: string; readonly sources: readonly { readonly cellId: string; readonly fingerprint?: string }[] }[]>;
    verify?(cellId: string): Promise<{ readonly status: string } | undefined>;
    watchOrders?(watcher: (cellIds: readonly string[], erased: boolean) => void): () => void;
  };
  readonly derivedLineage?: {
    readonly lineageOf: (cellId: string) => readonly string[] | undefined;
    readonly forget?: (cellId: string) => void;
  };
  readonly audit?: AuditTrail;
  readonly agentIdHash?: string;
  readonly erasureFeed?: false | ErasureFeedOptions;
  readonly changeFeed?: false | ChangeFeedOptions;
  readonly warmStart?: WarmStart;
  readonly onErased?: (cellId: string) => void | Promise<void>;
  readonly reconcile?: false | ReconcileOptions;
  readonly writerLock?: false | { readonly waitMs: number };
  readonly refreshMs?: number;
  readonly openSettleMs?: number;
}

export type IndexRefreshStatus =
  | {
      readonly mode: "on" | "stopped";
      readonly everyMs: number;
      readonly runs: number;
      readonly failures: number;
      readonly consecutiveFailures: number;
      readonly skipped: number;
      readonly lastFailure?: string;
      readonly lastRunMs?: number;
    }
  | { readonly mode: "off"; readonly reason: string };

export const DEFAULT_REFRESH_MS = 60_000;

export const CHECK_RUN_LIMIT_MS = 60_000;
export const checkRunBounds = { limitMs: CHECK_RUN_LIMIT_MS };
export const HOST_RETRY_DELAY_MS = 1_000;
export const HOST_PHASE_MS = 2_000;
const hostPhaseMs = (): number => Math.min(HOST_PHASE_MS, checkRunBounds.limitMs);
const CLOSE_LANDING_MS = 500;

const LEGACY_ABSENCES = { prefix: "absences.", suffix: ".json" } as const;

const MAX_REFRESH_TIMER_MS = 2_147_483_647;

export interface StandingSessionStore extends StandingRecorder {
  readonly purge: (cellId: string) => void | Promise<void>;
  readonly purgeWhere?: (drop: (answer: StandingAnswer) => boolean) => void | Promise<void>;
}

interface StandingWiring {
  readonly store: StandingSessionStore;
  readonly index: ContentFingerprintIndex;
  readonly fence: WriteFence;
  readonly scope: FingerprintScope;
  readonly hides: (cellId: string) => { readonly missing: boolean; readonly derivedRefused: boolean };
  readonly provisional: () => boolean;
  readonly unjudgeable: (cellId: string, recorded: EvidenceRef) => boolean;
  readonly versionOf: (cellId: string, fingerprint: string) => string | undefined;
}

export interface WorkstreamOptions {
  readonly asOfEpoch?: number;
  readonly scope?: Scope;
  readonly freshnessOf?: FreshnessLookup;
  readonly nowEpoch?: number;
  readonly staleAfterHours?: number;
  readonly resume?: {
    readonly claims: readonly ResumeClaim[];
    readonly probes: Readonly<Record<string, Probe>>;
    readonly here?: string;
  };
}

export type WorkstreamAccount = ThreadAccount & { readonly resume?: ResumeReport };

export interface HistoryOptions {
  readonly maxK?: number;
  readonly scope?: Scope;
  readonly at?: readonly number[];
  readonly maxViews?: number;
}

export interface TierOptions {
  readonly nowEpoch: number;
  readonly scope?: Scope;
  readonly apply?: boolean;
}

export interface PagingOutcome {
  readonly promoted: number;
  readonly evicted: number;
  readonly failed: number;
}

export interface FleetOptions extends FleetPolicy {
  readonly scope?: Scope;
  readonly nowEpoch?: number;
  readonly clusters?: boolean;
}

export interface WatchOptions {
  readonly dir: string;
  readonly filename?: string;
  readonly debounceMs?: number;
  readonly pollMs?: number;
  readonly onError?: (err: unknown) => void;
}

export interface ErasureFeedOptions {
  readonly path?: string;
  readonly stateDir?: string;
  readonly pollMs?: number;
  readonly onError?: (err: unknown) => void;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly now?: () => number;
  readonly watch?: boolean;
  readonly mapCellId?: (cellId: string) => readonly string[];
}

export interface ChangeFeedOptions {
  readonly path?: string;
  readonly pollMs?: number;
  readonly livenessMs?: number;
  readonly reconcileRetryMs?: number;
  readonly onChanged?: (cellId: string, version: { readonly seq: string; readonly commitment: string }) => void | Promise<void>;
  readonly ownReads?: boolean;
  readonly onError?: (err: unknown) => void;
  readonly timer?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly now?: () => number;
}

export type ChangeFeedStatus =
  | ({ readonly mode: "following"; readonly ownReads: OwnReadsStatus; readonly rowsReturn: RowsReturnStatus } & ChangeFeedFollowerStatus)
  | { readonly mode: "not-wired"; readonly reason: string };

export interface RowsReturnStatus {
  readonly runs: number;
  readonly failures: number;
  readonly lastFailure?: string;
  readonly lastRunMs?: number;
}

export interface ReentryStatus {
  readonly checkErasures: number;
  readonly reconcile: number;
  readonly release: number;
  readonly checkFeed: number;
  readonly close: number;
  readonly syncChanges: number;
  readonly syncChangesRowsBehind: number;
  readonly checkErasuresVersionsBehind: number;
  readonly cycles: number;
  readonly queuedRuns: number;
  readonly queuedFailures: number;
  readonly queuedNotRun: number;
  readonly lastQueuedFailure?: string;
}

export type WarmStartRestore =
  | {
      readonly outcome: "restored";
      readonly snapshotId: string;
      readonly coversThrough: string;
      readonly rows: number;
      readonly erasedRecord?: "restored" | "undecodable: written incomplete" | "a local record was kept" | "not in the snapshot" | "could not be written";
    }
  | { readonly outcome: "skipped"; readonly reason: string }
  | { readonly outcome: "cold"; readonly reason: string };

export type WarmStartStatus =
  | { readonly mode: "wired"; readonly restore: WarmStartRestore; readonly lastTake: TakeOutcome | null }
  | { readonly mode: "not-wired"; readonly reason: string };

export type OwnReadsStatus = ({ readonly mode: "by-id" } & OwnCellBodyStats) | { readonly mode: "by-label"; readonly reason: string };

export interface ReconcileOptions {
  readonly candidates: () => readonly ReconcileCandidate[] | Promise<readonly ReconcileCandidate[]>;
  readonly stateDir?: string;
  readonly withheld?: WithheldStore;
  readonly substrate?: SaihmReadPort;
  readonly atOpen?: boolean;
  readonly maxProbes?: number;
  readonly recallCap?: number;
  readonly listing?: boolean;
}

export type ReconciliationStatus =
  | {
      readonly mode: "configured";
      readonly last: ReconcileSummary | undefined;
      readonly withheld: readonly string[];
      readonly persisted: boolean;
      readonly storeFault?: string;
      readonly loadFault?: string;
      readonly foreignState?: { readonly writtenBy: string; readonly adopted: number; readonly dropped: number };
    }
  | { readonly mode: "opted-out" }
  | { readonly mode: "not-wired"; readonly reason: string };

export type ReleaseOutcome =
  | { readonly cellId: string; readonly reason: string; readonly outcome: "released"; readonly persisted: boolean; readonly fault?: string }
  | { readonly cellId: string; readonly reason: string; readonly outcome: "not-withheld" }
  | { readonly cellId: string; readonly reason: string; readonly outcome: "queued" };

export type StateFileRole = "erasure-feed cursor" | "withheld set" | "change-feed position";

export interface StateDirLockStatus {
  readonly path: string;
  readonly holds: readonly StateFileRole[];
  readonly sharedInProcess: number;
}

export type WriterLockStatus =
  | { readonly mode: "held"; readonly path: string; readonly pid: number; readonly host: string; readonly startedAt: string; readonly sharedInProcess: number; readonly stateDirs?: readonly StateDirLockStatus[] }
  | { readonly mode: "released"; readonly path: string; readonly stateDirs?: readonly Omit<StateDirLockStatus, "sharedInProcess">[] }
  | { readonly mode: "opted-out" };

interface HeldLocks {
  readonly index: WriterLock;
  readonly stateDirs: { readonly lock: WriterLock; readonly holds: readonly StateFileRole[] }[];
}

interface StateFilePlan {
  readonly feedCursor?: string;
  readonly withheld?: string;
  readonly changePosition?: string;
}

const FEED_CURSOR_NAME = { prefix: "erasure-feed.cursor.", suffix: ".json" } as const;
const WITHHELD_NAME = { prefix: "reconcile.withheld.", suffix: ".json" } as const;
const CHANGE_POSITION_NAME = { prefix: "change-feed.position.", suffix: ".json" } as const;

export interface StateFileNames {
  readonly feedCursor?: { readonly path: string; readonly raw: TenantFileMove };
  readonly withheld?: { readonly path: string; readonly raw: TenantFileMove };
  readonly changeFeedPosition?: { readonly path: string };
}

interface ResolvedReconcile {
  readonly candidates: ReconcileOptions["candidates"];
  readonly substrate: SaihmReadPort;
  readonly atOpen: boolean;
  readonly maxProbes: number;
  readonly recallCap: number;
  readonly listing: boolean;
  readonly withheld: WithheldStore;
  readonly persisted: boolean;
}

export type ErasureFeedStatus =
  | ({ readonly mode: "watching" } & FeedWatcherStatus)
  | { readonly mode: "opted-out" }
  | { readonly mode: "not-wired"; readonly reason: string };

export interface RerankStats {
  readonly enabled: boolean;
  readonly attempts: number;
  readonly fallbacks: number;
}

export interface ThreadStats extends Omit<ThreadLifecycleStats, "config"> {
  readonly enabled: boolean;

  readonly config: ThreadLifecycleEffective | null;
}

export interface VersionStats {
  readonly readmitted: number;
  readonly replaced: number;
  readonly movedOut?: number;
  readonly rowsOwed: number;
  readonly rowFailures: number;
  readonly purgeFailures: number;
  readonly hostUndelivered?: { readonly count: number; readonly ids: readonly string[] };
  readonly hostOwedLog?: { readonly setAside: number; readonly unreadable: number; readonly newer: number; readonly writeFailures: number; readonly pending: number };
  readonly atRestAtOpen?: AtRestReconcile;
  readonly lastListing?: { readonly pages: number; readonly cells: number; readonly ms: number; readonly needNewer?: number };
  readonly listingFailures: number;
  readonly listingMismatches: number;
  readonly derivedAtOpen?: { readonly erasedSources: number; readonly purgedChanged: number; readonly suppressed: number; readonly faults: number; readonly settlePending?: number };
  readonly derivedServing?: {
    readonly unjudged: number;
    readonly changed: number;
    readonly provisional: number;
    readonly uncomparable: { readonly labelOnly: number; readonly otherScheme: number; readonly noPrint: number };
    readonly textsRead: number;
    readonly verifyRefused: number;
    readonly earlierVerdict: number;
    readonly verifyFailed: number;
  };
  readonly derivedIds?: DerivedIdsStatus;
  readonly summaries?: { readonly checks: number; readonly hidden: number; readonly erased: number; readonly failed: number; readonly stillHeld?: number; readonly held: number; readonly missing: readonly { readonly original: string; readonly why: string }[]; readonly lastFailure?: string; readonly notRun?: string; readonly observedErased?: number };
  readonly ledgerSetAside?: { readonly file: string; readonly aside: string; readonly reason: string; readonly read?: number; readonly carried?: number; readonly kept?: readonly { readonly file: string; readonly why: string }[]; readonly uncleared?: string; readonly note: string };
  readonly emptiedAtOpen?: { readonly atRest: number; readonly standing: number; readonly deleteFailures: number; readonly listFailed: boolean; readonly feedConfigured: boolean; readonly note: string };
  readonly listingFailure?: string;
  readonly feedRewrites: number;
  readonly passFailures: number;
  readonly passFailure?: string;
  readonly publishFailures: number;
  readonly publishFailure?: string;
  readonly readsOvertaken: number;
  readonly bodiesRefused: number;
  readonly listingWithheld: number;
  readonly listingWithheldTotal: number;
  readonly listingReleased: number;
  readonly unconfirmedOwn?: { readonly withheld: number; readonly why: Readonly<Record<UnconfirmedOwnWhy, number>>; readonly confirmed: number; readonly reads: number; readonly stopped?: string; readonly ended: boolean; readonly retries: number };
  readonly standingHidden?: { readonly answers: number; readonly missing: number; readonly derivedRefused: number };
  readonly rowsAwaitingEvidence: number;
  readonly rowsBlockedByErasedEntry: number;
  readonly evidenceTimeouts: number;
  readonly floorHolds?: { readonly held: Readonly<Record<FloorHold, number>>; readonly lifted: number; readonly refusedByListing: number };
  readonly erasedRecord?: { readonly state: "absent" | "loaded" | "unreadable" | "restarted"; readonly reason?: string; readonly newerFormatLeftUntouched?: { readonly format: string; readonly erasuresNotPersisted: number }; readonly foreignTenantLeftUntouched?: { readonly erasuresNotPersisted: number }; readonly damagedLeftUntouched?: { readonly erasuresNotPersisted: number }; readonly legacyFixedName?: string; readonly complete: boolean; readonly cells: number; readonly named?: { readonly state: "kept" | "another account's" | "unknown" | "not decided"; readonly ids: number; readonly notKept: number; readonly absent?: number; readonly absentNotKept?: number }; readonly rebuilt?: "waiting" | "owed" | "written"; readonly refusedAtOpen: number; readonly refusedUnknown: number; readonly proofs: number; readonly saveFailures: number; readonly previewsRefused: number; readonly staleBodiesRefused: number; readonly indexReadsDropped: number };
  readonly evidenceReads: number;
  readonly evidenceMs: number;
}

function tieOfEntry(e: IndexEntry): VersionTie {
  return { labelHash: sourceHash(e.label), epoch: e.epoch, byteSize: e.byteSize };
}

export type UnconfirmedOwnWhy = "notReadYet" | "reading" | "notFound" | "noAnswer" | "noServedBy" | "replica" | "anotherVersion" | "noReadById";
const UNCONFIRMED_OWN_WHY: readonly UnconfirmedOwnWhy[] = ["notReadYet", "reading", "notFound", "noAnswer", "noServedBy", "replica", "anotherVersion", "noReadById"];
const HIDDEN_BY_ANSWER: ReadonlySet<string> = new Set(["notFound", "anotherVersion"]);
const OWN_REASKS_PER_CHECK = 20;
const OWN_READ_FAILURES_STOP = 3;

interface VersionKeeperDeps {
  readonly floors: VersionFloors;
  readonly bodies: CachingBodySource;
  readonly persistent: PersistentBodySource | undefined;
  readonly source: SaihmBodySource;
  readonly byId: OwnCellBodySource | undefined;
  readonly retriever: SemanticRetriever;
  readonly warm: WarmIndex;
  readonly embedder: Embedder;
  readonly labelOf: Map<string, string>;
  readonly forgetStamp: (cellId: string) => void;
  readonly keep: (e: IndexEntry) => boolean;
  readonly listVersionsPage: ((after?: string, opts?: { readonly signal?: AbortSignal }) => Promise<ListingPage>) | undefined;
  readonly publish: (cellIds: readonly string[]) => Promise<void>;
  readonly labelOfBody: ((plaintext: string) => string) | undefined;
  readonly readOwn: ((cellId: string) => Promise<{ readonly found: OwnCellRead | null; readonly servedBy?: string }>) | undefined;
  readonly readsCurrent: (cellId: string) => boolean;
  readonly ownMinted?: (cellId: string) => boolean;
  readonly erased: ErasedRecord;
  readonly identity: string | undefined;
  readonly previewsRefused: () => number;
  readonly indexReadsDropped: () => number;
  readonly onMoved: (cellIds: readonly string[]) => Promise<void>;
  readonly onAnnounced: (cellIds: readonly string[]) => Promise<void>;
}

const MAX_LISTING_PAGES = 10_000;
const LISTING_PAGE_SLACK = 16;
export const MAX_EVIDENCE_READS_PER_PASS = 8;
export const EVIDENCE_BUDGET_MS = 2_000;
export const OPEN_TEXTS_BOUND_MS = 2_000;
export const TEXT_READ_TIMEOUT_MS = 5_000;
const MISSED_ASK_MS = 60_000;
const MISSED_AT_ONCE = 4;
export const TEXT_READS_AT_ONCE = 8;
export const RETRY_MAX_PASSES = 64;

export const LISTING_PAGE_TIMEOUT_MS = 5_000;
export const LISTING_TOTAL_TIMEOUT_MS = 30_000;
export const listingBounds = { pageMs: LISTING_PAGE_TIMEOUT_MS, totalMs: LISTING_TOTAL_TIMEOUT_MS };
export const LISTING_RETRY_FIRST_MS = 1_000;
export function listingRetryWait(baseMs: number, r: number): number {
  return Math.round(baseMs * (0.8 + 0.4 * r));
}
export const listingRetryJitter = { random: (): number => Math.random() };

async function canRead(path: string): Promise<boolean> {
  try {
    const fh = await openFile(path, "r");
    await fh.close();
    return true;
  } catch {
    return false;
  }
}

function within<T>(p: Promise<T>, ms: number, message: string, abort?: AbortController): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort?.abort(new Error(message));
      reject(new Error(message));
    }, ms);
    timer.unref?.();
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

class VersionKeeper implements VersionView {
  private view = new Map<string, VersionTie>();
  private readonly erasedTie = new Map<string, VersionTie | undefined>();
  private readonly erasedEntries = new Map<string, { readonly tie: VersionTie; readonly seq: string | undefined }[]>();
  private readonly erasedBodyLabels = new Map<string, Set<string>>();
  private pending: { readonly raw: readonly IndexEntry[]; readonly stamp: number; readonly order: number } | undefined;
  private publishFailures = 0;
  private publishFailure: string | undefined;
  private readonly awaitingEvidence = new Set<string>();
  private evidenceReads = 0;
  private evidenceMs = 0;
  private readonly blockedByErasedEntry = new Set<string>();
  private readonly refusedUnknown = new Set<string>();
  private refusedAtOpen = 0;
  private evidenceTimeouts = 0;
  private evidenceInFlight = false;
  private readsBegun = 0;
  private appliedRead = 0;
  private readsOvertaken = 0;
  private movedWork: Promise<void> = Promise.resolve();
  private listingWithheldTotal = 0;
  private listingReleased = 0;
  private listingFailure: string | undefined;
  private passFailures = 0;
  private passFailure: string | undefined;
  private readonly goneSince = new Set<string>();
  private readonly rowOwed = new Set<string>();
  private readonly rebuiltWithheld = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private readmitted = 0;
  private replaced = 0;
  private movedOut = 0;
  private rowFailures = 0;
  private purgeFailures = 0;
  private readonly undelivered = new Map<string, Set<ErasureListener>>();
  private readonly hostReceived = new WeakMap<ErasureListener, Set<string>>();
  private listed = new Map<string, { readonly seq: string | null; readonly commitment: string }>();
  private listedStamp = 0;
  private listedAt: number | undefined;
  private listedWall: number | undefined;
  private readonly erasedBy = new Map<string, number>();
  private lastListing: VersionStats["lastListing"];
  private listingFailures = 0;
  private listingMismatches = 0;
  derivedAtOpen: { erasedSources: number; purgedChanged: number; suppressed: number; faults: number; settlePending?: number } | undefined;
  derivedServing: (() => NonNullable<VersionStats["derivedServing"]>) | undefined;
  derivedIds: (() => DerivedIdsStatus | undefined) | undefined;
  onPass: (() => Promise<unknown>) | undefined;
  summaries: (() => NonNullable<VersionStats["summaries"]>) | undefined;
  ledgerSetAside: VersionStats["ledgerSetAside"] | undefined;
  onListed: ((raw: readonly IndexEntry[], listedNow: boolean) => Promise<void>) | undefined;
  onRead: ((raw: readonly IndexEntry[]) => void) | undefined;
  readonly named = new Set<string>();
  private namedState: "kept" | "another account's" | "unknown" | undefined;
  private namedRebuilt: "no" | "this pass" | "earlier" = "no";
  listRefused = false;
  private listFailing = false;
  feedRewritesOf: () => number = () => 0;
  emptiedAtOpen: { atRest: number; standing: number; deleteFailures: number; listFailed: boolean; feedConfigured: boolean; note: string } | undefined;
  atRestAtOpen: AtRestReconcile | undefined;
  private readonly missingAtOpen = new Map<string, VersionTie | undefined>();
  private readonly missingTie = new Map<string, VersionTie>();
  missed: () => ReadonlyMap<string, number> = () => new Map();
  onMissedWithheld: () => Promise<unknown> = async () => {};
  private readonly unconfirmed = new Map<string, UnconfirmedOwnWhy>();
  private readonly confirmedOwn = new Set<string>();
  private readonly confirming = new Set<string>();
  private readonly recordHeld = new Set<string>();
  private readonly askedOwn = new Set<string>();
  private readonly failedOwn = new Set<string>();
  private ownFailsInRow = 0;
  private ownAnswered = false;
  private confirmQueue: string[] = [];
  private confirmWorkers = 0;
  private unconfirmedEver = false;
  private unconfirmedEnded = false;
  private ownReadsMade = 0;
  private ownReadsStopped: string | undefined;
  private retryPlan: { readonly everyMs: number; readonly run: () => Promise<unknown> } | undefined;
  private retryDelayMs = LISTING_RETRY_FIRST_MS;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryBusy = false;
  private listingRetries = 0;
  private retryPassOut = false;

  constructor(entries: readonly IndexEntry[], private readonly d: VersionKeeperDeps) {
    for (const e of entries) if (!e.forgotten) this.view.set(e.cellId, tieOfEntry(e));
  }

  tieOf(cellId: string): VersionTie | undefined {
    return this.view.get(cellId);
  }

  noteErasedBy(cellId: string, by: number): void {
    const was = this.erasedBy.get(cellId);
    if (Number.isFinite(by) && (was === undefined || by > was)) this.erasedBy.set(cellId, by);
  }

  onErased(cellId: string, hint?: VersionTie): void {
    const by = this.erasedBy.get(cellId);
    this.erasedBy.delete(cellId);
    const live = this.view.get(cellId);
    const tie = live ?? hint ?? this.missingAtOpen.get(cellId) ?? this.missingTie.get(cellId);
    this.missingAtOpen.delete(cellId);
    this.missingTie.delete(cellId);
    const again = this.d.floors.erasedRefuses(cellId) && this.erasedTie.has(cellId);
    let held: RecalledBody | undefined;
    try {
      held = this.d.bodies.peek(cellId);
    } catch {
      held = undefined;
    }
    const heldLabel = held !== undefined && held.partial !== true ? sourceHash(held.plaintext.slice(0, 120)) : undefined;
    if (heldLabel !== undefined) {
      const labels = this.erasedBodyLabels.get(cellId) ?? new Set<string>();
      labels.add(heldLabel);
      this.erasedBodyLabels.set(cellId, labels);
    }
    const listedNow = by !== undefined && this.listedWall !== undefined && this.listedWall >= by ? undefined : this.listed.get(cellId);
    if (listedNow !== undefined) this.d.floors.observe(cellId, listedNow.seq ?? undefined, listedNow.commitment, this.listedWall);
    const listedSeq = listedNow?.seq;
    const seen = this.d.floors.highest(cellId, by);
    const listedN = listedSeq != null && /^\d+$/.test(listedSeq) ? BigInt(listedSeq) : undefined;
    const seq = (listedN === undefined ? seen : seen === undefined || listedN > seen ? listedN : seen)?.toString();
    if (tie !== undefined) {
      const known = this.erasedEntries.get(cellId) ?? [];
      if (!known.some((k) => sameTie(k.tie, tie) && k.seq === (seq ?? undefined))) this.erasedEntries.set(cellId, [...known, { tie, seq: seq ?? undefined }]);
    }
    if (!again) {
      this.erasedTie.set(cellId, tie);
      if (live === undefined) this.goneSince.add(cellId);
      else this.goneSince.delete(cellId);
    }
    this.view.delete(cellId);
    this.rowOwed.delete(cellId); this.rebuiltWithheld.delete(cellId);
    this.d.floors.erase(cellId, by);
    if (!this.d.readsCurrent(cellId)) {
      const v = this.d.floors.erasedVersion(cellId, by);
      this.d.erased.note(cellId, v.floor?.toString(), v.commitments);
    }
    if (this.d.floors.release(cellId)) this.d.retriever.setListingWithheld(this.d.floors.withheld());
  }

  announced(cellId: string, seq?: string): boolean {
    const f = this.d.floors;
    if (!f.erasedRefuses(cellId)) {
      f.observe(cellId, seq);
      return this.view.has(cellId);
    }
    if (!f.announce(cellId, seq)) return false;
    this.readmitted++;
    this.erasedTie.delete(cellId);
    this.goneSince.delete(cellId);
    this.rowOwed.add(cellId);
    this.d.source.invalidate();
    return false;
  }

  announcedMoves(ids: readonly string[], rows: boolean): Promise<boolean> {
    if (ids.length === 0) return Promise.resolve(true);
    const settle = (p: Promise<unknown>): Promise<boolean> => p.then(() => true, () => false);
    const unfiled = rows ? settle(this.d.warm.onErasedMany(ids)) : Promise.resolve(true);
    if (rows) {
      for (const id of ids) {
        this.d.labelOf.delete(id);
        this.d.forgetStamp(id);
        this.rowOwed.add(id);
      }
    }
    this.d.source.invalidate();
    let purged: Promise<boolean>;
    try {
      purged = settle(whileWaitedOn(versionWaitScope, () => this.d.onAnnounced(ids)));
    } catch {
      purged = Promise.resolve(false);
    }
    const derived = purged.then(() => {
      try {
        return settle(whileWaitedOn(versionWaitScope, () => this.d.onMoved(ids)));
      } catch {
        return false;
      }
    });
    const work = (async (): Promise<boolean> => {
      const [purgedOk, derivedOk, unfiledOk] = await Promise.all([purged, derived, unfiled]);
      if (!purgedOk) this.purgeFailures++;
      if (!derivedOk) this.purgeFailures++;
      if (!unfiledOk) this.purgeFailures += ids.length;
      return purgedOk;
    })();
    this.movedWork = Promise.all([this.movedWork, work]).then(() => undefined);
    return work;
  }

  joinMovedWork(work: Promise<unknown>): void {
    const counted = work.then(
      () => undefined,
      () => {
        this.purgeFailures++;
      },
    );
    this.movedWork = Promise.all([this.movedWork, counted]).then(() => undefined);
  }

  beginRead(): number {
    return ++this.readsBegun;
  }

  pend(raw: readonly IndexEntry[], stamp: number, order: number): void {
    if (order <= this.appliedRead) {
      this.readsOvertaken++;
      return;
    }
    this.appliedRead = order;
    this.pending = { raw, stamp, order };
    const f = this.d.floors;
    const moved: (readonly [string, VersionTie])[] = [];
    const out: string[] = [];
    for (const e of raw) {
      try {
        if (!e.forgotten && !f.erasedRefuses(e.cellId) && this.view.has(e.cellId) && !this.d.keep(e)) out.push(e.cellId);
        if (e.forgotten || !this.d.keep(e) || f.erasedRefuses(e.cellId)) continue;
        const old = this.view.get(e.cellId);
        const tie = tieOfEntry(e);
        if (old !== undefined && !sameTie(old, tie)) moved.push([e.cellId, tie]);
      } catch {
        continue;
      }
    }
    this.applyMoves(moved, out);
  }

  private applyMoves(movedTies: readonly (readonly [string, VersionTie])[], movedOut: readonly string[] = []): void {
    if (movedTies.length === 0 && movedOut.length === 0) return;
    const moved = [...movedTies.map(([id]) => id), ...movedOut];
    for (const [id, tie] of movedTies) this.view.set(id, tie);
    for (const id of movedOut) this.view.delete(id);
    this.movedOut += movedOut.length;
    const settle = (p: Promise<unknown>): Promise<boolean> => p.then(() => true, () => false);
    const unfiled = settle(this.d.warm.onErasedMany(moved));
    for (const id of moved) {
      this.d.labelOf.delete(id);
      this.d.forgetStamp(id);
      this.d.bodies.supersede(id);
      this.d.byId?.supersede(id);
      this.rowOwed.add(id);
    }
    for (const id of movedOut) { this.rowOwed.delete(id); this.rebuiltWithheld.delete(id); }
    this.d.source.invalidate();
    this.replaced += movedTies.length;
    const unlinkFailures = this.d.persistent?.supersedeAll(moved.map((id) => [id] as const)).then((failed) => failed.size, () => moved.length) ?? Promise.resolve(0);
    let derived: Promise<boolean>;
    try {
      derived = settle(inFreshScope({}, () => whileWaitedOn(versionWaitScope, () => this.d.onMoved(moved))));
    } catch {
      derived = Promise.resolve(false);
    }
    const work = (async (): Promise<void> => {
      const [[unfiledOk, derivedOk], failedUnlinks] = await Promise.all([Promise.all([unfiled, derived]), unlinkFailures]);
      if (!unfiledOk) this.purgeFailures += moved.length;
      if (!derivedOk) this.purgeFailures++;
      this.purgeFailures += failedUnlinks;
    })();
    this.movedWork = Promise.all([this.movedWork, work]).then(() => undefined);
  }

  refreshPending(): Promise<void> {
    const p = this.pending;
    this.pending = undefined;
    return p === undefined ? Promise.resolve() : this.refresh(p.raw, p.stamp, p.order);
  }

  refresh(raw: readonly IndexEntry[], stamp: number, order: number): Promise<void> {
    const attempt: PassAttempt = { abandoned: false, listingOut: false };
    let end!: (failure: Error | undefined) => void;
    const ended = new Promise<void>((resolve, reject) => {
      end = (failure) => {
        if (attempt.abandoned) return;
        attempt.abandoned = true;
        if (failure === undefined) resolve();
        else reject(failure);
      };
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = this.chain.then(() => {
      if (this.closing || attempt.abandoned) return;
      const limitMs = checkRunBounds.limitMs;
      let last = performance.now();
      const progress = (): void => {
        last = performance.now();
      };
      const check = (): void => {
        const idle = performance.now() - last;
        if (idle < limitMs) {
          timer = setTimeout(check, limitMs - idle);
          timer.unref?.();
          return;
        }
        end(new Error(`checkErasures: a version pass made no progress within ${limitMs} ms (no listing page or embedding answered) — the calls waiting on it fail, the pass behind it starts, and what the abandoned pass reads later is discarded`));
      };
      timer = setTimeout(check, limitMs);
      timer.unref?.();
      this.passNow = { attempt, end };
      return inFreshScope({}, () => whileWaitedOn(versionWaitScope, () => this.refreshNow(raw, stamp, order, attempt, progress)));
    });
    const run = Promise.race([work, ended])
      .finally(() => {
        clearTimeout(timer);
        if (this.passNow?.attempt === attempt) this.passNow = undefined;
      })
      .catch((e: unknown) => {
        this.passFailures++;
        this.passFailure = e instanceof Error ? e.message : String(e);
        throw e;
      });
    work.catch(() => {});
    this.chain = run.catch(() => {});
    return run;
  }

  private closing = false;
  private passNow: { readonly attempt: PassAttempt; readonly end: (failure: Error | undefined) => void } | undefined;

  beginClose(until: number): void {
    this.closing = true;
    this.stopListingRetry();
    const p = this.passNow;
    if (p === undefined) return;
    if (p.attempt.listingOut) return p.end(undefined);
    const timer = setTimeout(() => p.end(undefined), Math.max(0, until - performance.now()));
    void this.chain.finally(() => clearTimeout(timer));
  }

  async settlePasses(until: number): Promise<void> {
    for (let c = this.chain; ; c = this.chain) {
      await c;
      if (c === this.chain) break;
    }
    await settledBy(this.movedWork, until);
  }

  noteWithheldAtOpen(n: number): void {
    this.listingWithheldTotal += n;
  }

  noteMissingAtOpen(cellId: string, tie: VersionTie | undefined): void {
    if (!this.missingAtOpen.has(cellId) || tie !== undefined) this.missingAtOpen.set(cellId, tie);
  }

  async withholdMissing(cellIds: readonly string[], listedLive: (cellId: string) => boolean): Promise<number> {
    const f = this.d.floors;
    for (const id of cellIds) {
      const tie = this.view.get(id);
      if (tie !== undefined && !this.missingTie.has(id)) this.missingTie.set(id, tie);
    }
    const now = cellIds.filter((id) => !f.erasedRefuses(id) && !listedLive(id) && f.withhold(id));
    if (now.length === 0) return 0;
    for (const id of now) this.d.bodies.evict(id);
    this.d.retriever.setListingWithheld(f.withheld());
    this.d.source.invalidate();
    this.purgeFailures += (await this.d.persistent?.evictAll(now).catch(() => new Set(now)))?.size ?? 0;
    return now.length;
  }

  async dropGone(cellIds: readonly string[]): Promise<void> {
    await this.withholdMissing(cellIds, () => false);
    for (const id of cellIds) this.copiesOwed.add(id);
    const unfiled = this.d.warm.onErasedMany(cellIds).then(() => 0, () => cellIds.length);
    for (const id of cellIds) {
      this.d.labelOf.delete(id);
      this.d.forgetStamp(id);
      if (!this.d.floors.erasedRefuses(id)) this.rowOwed.add(id);
    }
    this.purgeFailures += await unfiled;
    await this.dropOwedCopies();
  }

  private readonly copiesOwed = new Set<string>();
  private async dropOwedCopies(): Promise<void> {
    if (this.copiesOwed.size === 0) return;
    const due = [...this.copiesOwed];
    const failed = (await this.d.persistent?.evictAll(due).catch(() => new Set(due))) ?? new Set<string>();
    for (const id of due) if (!failed.has(id)) this.copiesOwed.delete(id);
    this.purgeFailures += failed.size;
  }

  releaseListed(cellIds: readonly string[]): void {
    const f = this.d.floors;
    let changed = false;
    const moved: (readonly [string, VersionTie])[] = [];
    const out: string[] = [];
    for (const id of cellIds) {
      const was = this.missingTie.get(id);
      this.missingTie.delete(id);
      if (this.missingAtOpen.delete(id)) this.rowOwed.add(id);
      try {
        const e = was === undefined ? undefined : this.pending?.raw.find((x) => x.cellId === id && !x.forgotten);
        if (e !== undefined && !this.d.keep(e)) out.push(id);
        else if (e !== undefined && was !== undefined && !sameTie(was, tieOfEntry(e))) moved.push([id, tieOfEntry(e)]);
      } catch {
      }
      if (this.d.listVersionsPage !== undefined && !this.listed.has(id)) continue;
      this.copiesOwed.delete(id);
      if (f.release(id)) changed = true;
    }
    this.applyMoves(moved, out);
    if (!changed) return;
    this.d.retriever.setListingWithheld(f.withheld());
    this.d.source.invalidate();
  }

  notePurgeFailure(): void {
    this.purgeFailures++;
  }

  noteUndelivered(listener: ErasureListener, ids: readonly string[]): void {
    const got = this.hostReceived.get(listener);
    for (const id of ids) {
      if (got?.has(id) === true) continue;
      let missed = this.undelivered.get(id);
      if (missed === undefined) this.undelivered.set(id, (missed = new Set()));
      missed.add(listener);
    }
  }

  noteReceived(listener: ErasureListener, id: string): void {
    let got = this.hostReceived.get(listener);
    if (got === undefined) this.hostReceived.set(listener, (got = new Set()));
    got.add(id);
    const missed = this.undelivered.get(id);
    if (missed === undefined) return;
    missed.delete(listener);
    if (missed.size === 0) this.undelivered.delete(id);
  }

  hasReceived(listener: ErasureListener, id: string): boolean {
    return this.hostReceived.get(listener)?.has(id) === true;
  }

  private hostOwedLogOf?: () => NonNullable<VersionStats["hostOwedLog"]>;
  attachHostOwedLog(read: () => NonNullable<VersionStats["hostOwedLog"]>): void {
    this.hostOwedLogOf = read;
  }
  private owedLogStats(): { hostOwedLog?: NonNullable<VersionStats["hostOwedLog"]> } {
    const c = this.hostOwedLogOf?.();
    return c !== undefined && Object.values(c).some((v) => v > 0) ? { hostOwedLog: c } : {};
  }

  notePublishFailure(e: unknown): void {
    this.publishFailures++;
    this.publishFailure = e instanceof Error ? e.message : String(e);
  }

  private blockOf(id: string, tie: VersionTie): "session" | ErasedBlock | undefined {
    if ((this.erasedEntries.get(id) ?? []).some((t) => sameTie(t.tie, tie)) || (this.erasedBodyLabels.get(id)?.has(tie.labelHash) ?? false)) return "session";
    if (this.d.readsCurrent(id) || this.d.floors.wasErased(id)) return undefined;
    return this.d.erased.blocks(id, tie);
  }

  private proofSeq(id: string, block: "session" | ErasedBlock): bigint | undefined {
    if (block === "session" || this.d.floors.wasErased(id)) return undefined;
    return this.d.erased.floorOf(id);
  }

  previewRefused(e: IndexEntry): boolean {
    return !this.d.readsCurrent(e.cellId) && this.d.erased.blocks(e.cellId, tieOfEntry(e)) !== undefined;
  }

  private unblock(id: string, tie: VersionTie): void {
    const known = this.erasedEntries.get(id);
    if (known !== undefined) {
      const rest = known.filter((k) => !sameTie(k.tie, tie));
      if (rest.length === 0) this.erasedEntries.delete(id);
      else this.erasedEntries.set(id, rest);
    }
    const labels = this.erasedBodyLabels.get(id);
    if (labels?.delete(tie.labelHash) === true && labels.size === 0) this.erasedBodyLabels.delete(id);
    if (!this.d.readsCurrent(id)) {
      this.d.erased.prove(id, tie);
      void this.d.erased.flush().catch(() => {});
    }
  }

  oweRows(ids: Iterable<string>): void {
    for (const id of ids) {
      this.rowOwed.add(id);
      this.refusedAtOpen++;
    }
  }

  erasedPayload(): Uint8Array {
    return this.d.erased.encode();
  }

  flushErased(): Promise<void> {
    return this.d.erased.flush();
  }

  shutRecordAfterClose(): Promise<void> {
    return this.d.erased.shutAfterClose();
  }

  holdUnconfirmedOwn(cellIds: Iterable<string>): number {
    if (this.unconfirmedEnded || this.d.listVersionsPage === undefined) return 0;
    const now: string[] = [];
    for (const id of cellIds) {
      if (!this.ownBeforeListing(id)) continue;
      this.unconfirmedEver = true;
      const damaged = this.d.erased.namedUnknown;
      if ((!damaged && !this.d.erased.absentIds().has(id)) || this.unconfirmed.has(id) || this.confirmedOwn.has(id)) continue;
      if (damaged) this.recordHeld.add(id);
      this.d.floors.holdUnconfirmed(id);
      this.unconfirmed.set(id, !damaged ? "notFound" : this.d.readOwn === undefined || this.ownReadsStopped !== undefined ? "noReadById" : "notReadYet");
      now.push(id);
    }
    if (now.length === 0) return 0;
    this.d.retriever.setUnconfirmed(this.unconfirmed.keys());
    for (const id of now) this.d.bodies.evict(id);
    return now.length;
  }

  private ownBeforeListing(id: string): boolean {
    if (this.d.readsCurrent(id)) return false;
    const rec = this.d.erased;
    if (rec.namedUnknown) return true;
    const of = rec.namedIdentity;
    if (of !== null && this.d.identity !== undefined && of !== this.d.identity) return false;
    return rec.namedIds().has(id);
  }

  confirmOwn(): void {
    const read = this.d.readOwn;
    if (this.unconfirmedEnded || this.closing || read === undefined || this.ownReadsStopped !== undefined) return;
    this.ownFailsInRow = 0;
    this.ownAnswered = false;
    const queued = new Set(this.confirmQueue);
    const ask = (id: string): void => {
      if (!this.view.has(id) || this.confirming.has(id) || queued.has(id)) return;
      queued.add(id);
      this.confirmQueue.push(id);
    };
    const failed = [...this.failedOwn].filter((id) => this.view.has(id) && !this.d.floors.erasedRefuses(id));
    const hidden = [...this.unconfirmed].filter(([, why]) => HIDDEN_BY_ANSWER.has(why)).map(([id]) => id);
    const again = hidden.slice(0, OWN_REASKS_PER_CHECK - Math.min(failed.length, OWN_REASKS_PER_CHECK / 2));
    for (const id of again) ask(id);
    for (const id of this.view.keys()) if (!this.askedOwn.has(id) && !this.failedOwn.has(id) && !this.confirmedOwn.has(id) && !this.d.floors.erasedRefuses(id) && this.ownBeforeListing(id)) ask(id);
    for (const id of failed.slice(0, OWN_REASKS_PER_CHECK - again.length)) ask(id);
    this.startOwnReads(read);
  }

  private startOwnReads(read: NonNullable<VersionKeeperDeps["readOwn"]>): void {
    const most = this.ownAnswered ? TEXT_READS_AT_ONCE : OWN_READ_FAILURES_STOP;
    inFreshScope({}, () => {
      while (this.confirmWorkers < most && this.confirmQueue.length > 0) {
        this.confirmWorkers++;
        void this.confirmWorker(read);
      }
    });
  }

  private async confirmWorker(read: NonNullable<VersionKeeperDeps["readOwn"]>): Promise<void> {
    try {
      for (let id = this.confirmQueue.shift(); id !== undefined; id = this.confirmQueue.shift()) {
        if (this.unconfirmedEnded || this.closing || this.ownReadsStopped !== undefined) break;
        if (!this.view.has(id) || this.confirming.has(id) || this.d.floors.erasedRefuses(id)) continue;
        if (this.askedOwn.has(id) && !HIDDEN_BY_ANSWER.has(this.unconfirmed.get(id) ?? "reading")) continue;
        await this.confirmOne(id, read);
      }
    } finally {
      this.confirmWorkers--;
      if (this.confirmWorkers === 0) {
        if (this.unconfirmedEnded || this.closing || this.ownReadsStopped !== undefined) this.confirmQueue = [];
        if (!this.closing) void this.d.erased.flush().catch(() => {});
      }
    }
  }

  private async confirmOne(id: string, read: NonNullable<VersionKeeperDeps["readOwn"]>): Promise<void> {
    this.confirming.add(id);
    const held = this.unconfirmed.get(id);
    if (held !== undefined) {
      this.unconfirmed.delete(id);
      this.unconfirmed.set(id, HIDDEN_BY_ANSWER.has(held) ? held : "reading");
    }
    this.ownReadsMade++;
    this.byIdAskedAt.set(id, performance.now());
    const stamp = this.d.floors.stamp();
    let answered: Promise<void>;
    try {
      answered = read(id).then(
        (a) => this.applyOwnRead(id, a, stamp),
        (e) => this.applyOwnFailure(id, e),
      );
    } catch (e) {
      answered = Promise.resolve().then(() => this.applyOwnFailure(id, e));
    }
    answered = answered.catch(() => this.applyOwnFailure(id, undefined));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), TEXT_READ_TIMEOUT_MS);
      timer.unref?.();
    });
    try {
      const r = await Promise.race([answered.then(() => "answered" as const), late]);
      if (r === "late") this.ownReadFailed(id);
    } finally {
      clearTimeout(timer);
      this.confirming.delete(id);
    }
  }

  private applyOwnRead(id: string, a: { readonly found: OwnCellRead | null; readonly servedBy?: string }, stamp: number, missed = false): void {
    if ((this.unconfirmedEnded && !missed) || this.closing) return;
    this.ownFailsInRow = 0;
    this.askedOwn.add(id);
    this.failedOwn.delete(id);
    if (!missed && !this.ownAnswered && this.d.readOwn !== undefined) {
      this.ownAnswered = true;
      this.startOwnReads(this.d.readOwn);
    }
    const why = this.ownReadVerdict(id, a, stamp);
    if (why === "notFound") this.d.erased.noteAnswer([id], false);
    const held = this.unconfirmed.get(id);
    if (why !== undefined && HIDDEN_BY_ANSWER.has(why)) {
      if (held === undefined) {
        this.d.floors.holdUnconfirmed(id);
        this.d.bodies.evict(id);
      }
      this.unconfirmed.set(id, why);
      if (held === undefined) this.d.retriever.setUnconfirmed(this.unconfirmed.keys());
      return;
    }
    if (held === undefined) {
      if (why === undefined) this.confirmedOwn.add(id);
      return;
    }
    if (why !== undefined && !(why === "noServedBy" && HIDDEN_BY_ANSWER.has(held) && !this.recordHeld.has(id))) {
      if (!HIDDEN_BY_ANSWER.has(held) || this.recordHeld.has(id)) this.unconfirmed.set(id, why);
      return;
    }
    const found = a.found!;
    this.unconfirmed.delete(id);
    this.recordHeld.delete(id);
    if (why === undefined) this.confirmedOwn.add(id);
    this.d.erased.noteAnswer([id], true);
    this.d.floors.dropUnconfirmed(id);
    this.d.floors.observe(id, found.seq, found.commitment);
    this.d.retriever.confirmUnconfirmed(id);
    this.d.bodies.supersede(id, found.seq);
    this.d.byId?.supersede(id);
    this.d.source.invalidate();
  }

  private ownReadVerdict(id: string, a: { readonly found: OwnCellRead | null; readonly servedBy?: string } | null | undefined, stamp: number): UnconfirmedOwnWhy | undefined {
    if (a === null || a === undefined || typeof a !== "object") return "noAnswer";
    if (a.servedBy !== undefined && a.servedBy !== "origin") return "replica";
    const found = a.found;
    if (found === null || found === undefined) return "notFound";
    if (found.cellId !== id || typeof found.plaintext !== "string") return "noAnswer";
    const tie = this.view.get(id);
    const f = this.d.floors;
    if (tie === undefined || f.erasedRefuses(id) || f.erasedAfter(id, stamp)) return "notReadYet";
    const derive = this.d.labelOfBody ?? ((p: string): string => p.slice(0, 120));
    try {
      if (sourceHash(derive(found.plaintext)) === tie.labelHash) return a.servedBy === undefined ? "noServedBy" : undefined;
      return this.d.labelOfBody !== undefined || this.recordHeld.has(id) ? "anotherVersion" : "noServedBy";
    } catch {
      return "anotherVersion";
    }
  }

  private applyOwnFailure(id: string, e: unknown): void {
    if (e instanceof IgnoredParameterError) {
      this.ownReadsStopped ??= `${e.parameter} was not applied: ${e.message}`;
      this.confirmQueue = [];
      for (const [k, why] of this.unconfirmed) if (!HIDDEN_BY_ANSWER.has(why)) this.unconfirmed.set(k, "noReadById");
      return;
    }
    if (!this.unconfirmedEnded && !this.closing) this.ownReadFailed(id);
  }

  private ownReadFailed(id: string): void {
    if (this.unconfirmed.get(id) === "reading") this.unconfirmed.set(id, "noAnswer");
    if (!this.askedOwn.has(id) && !HIDDEN_BY_ANSWER.has(this.unconfirmed.get(id) ?? "")) {
      this.failedOwn.delete(id);
      this.failedOwn.add(id);
    }
    if (++this.ownFailsInRow >= OWN_READ_FAILURES_STOP) this.confirmQueue = [];
  }

  endUnconfirmed(): void {
    if (!this.unconfirmedEnded) {
      this.unconfirmedEnded = true;
      this.stopListingRetry();
      this.confirmQueue = [];
    }
    const f = this.d.floors;
    const held = f.unconfirmed();
    if (held.length === 0 && this.unconfirmed.size === 0) return;
    for (const id of held) f.dropUnconfirmed(id);
    this.unconfirmed.clear();
    this.recordHeld.clear();
    this.failedOwn.clear();
    this.d.retriever.setUnconfirmed([]);
    this.d.source.invalidate();
  }

  heardById(notFound: readonly string[], found: readonly string[]): void {
    if (this.closing) return;
    let changed = false;
    for (const id of notFound) {
      if (!this.view.has(id) || this.d.readsCurrent(id) || this.d.floors.erasedRefuses(id)) continue;
      this.d.erased.noteAnswer([id], false);
      if (!this.unconfirmed.has(id)) {
        this.d.floors.holdUnconfirmed(id);
        this.d.bodies.evict(id);
        changed = true;
      }
      this.unconfirmed.set(id, "notFound");
    }
    for (const id of found) {
      if (this.unconfirmed.get(id) !== "notFound" || this.recordHeld.has(id)) continue;
      this.unconfirmed.delete(id);
      this.d.erased.noteAnswer([id], true);
      this.d.floors.dropUnconfirmed(id);
      this.d.retriever.confirmUnconfirmed(id);
      this.d.source.invalidate();
    }
    if (changed) this.d.retriever.setUnconfirmed(this.unconfirmed.keys());
    if (notFound.length + found.length > 0) void this.d.erased.flush().catch(() => {});
  }

  private unconfirmedStats(): NonNullable<VersionStats["unconfirmedOwn"]> {
    const why = Object.fromEntries(UNCONFIRMED_OWN_WHY.map((w) => [w, 0])) as Record<UnconfirmedOwnWhy, number>;
    let withheld = 0;
    for (const [id, w] of this.unconfirmed) {
      if (!this.view.has(id) || this.d.floors.erasedRefuses(id)) continue;
      withheld++;
      why[w]++;
    }
    return { withheld, why, confirmed: this.confirmedOwn.size, reads: this.ownReadsMade, ...(this.ownReadsStopped !== undefined ? { stopped: this.ownReadsStopped } : {}), ended: this.unconfirmedEnded, retries: this.listingRetries };
  }

  armListingRetry(everyMs: number, run: () => Promise<unknown>): void {
    if (this.retryPlan !== undefined) return;
    this.retryPlan = { everyMs, run };
    this.scheduleListingRetry();
  }

  private scheduleListingRetry(): void {
    const plan = this.retryPlan;
    if (plan === undefined || this.retryBusy || this.closing || this.unconfirmedEnded || this.d.listVersionsPage === undefined) return;
    const delay = this.retryDelayMs;
    if (!(delay < plan.everyMs)) return;
    this.retryDelayMs = delay * 2;
    const wait = Math.min(listingRetryWait(delay, listingRetryJitter.random()), plan.everyMs);
    this.retryBusy = true;
    inFreshScope({}, () => {
      const timer = setTimeout(() => {
        this.retryTimer = undefined;
        if (this.closing || this.unconfirmedEnded) return;
        this.listingRetries++;
        this.retryPassOut = true;
        void plan
          .run()
          .catch(() => undefined)
          .then(() => {
            this.retryPassOut = false;
            this.retryBusy = false;
            this.scheduleListingRetry();
          });
      }, wait);
      timer.unref?.();
      this.retryTimer = timer;
    });
  }

  private listingWithheldNow(): number {
    const onFloor = this.d.floors.withheld();
    const floor = new Set(onFloor);
    let n = onFloor.length;
    for (const id of this.rebuiltWithheld) if (this.rowOwed.has(id) && !floor.has(id)) n++;
    return n;
  }

  private stopListingRetry(): void {
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  private async refreshNow(raw: readonly IndexEntry[], stamp: number, order: number, attempt: PassAttempt, progress: () => void): Promise<void> {
    const f = this.d.floors;
    const erasedSince = (id: string): boolean => f.erasedAfter(id, stamp);
    this.onRead?.(raw);
    const listed = new Map<string, IndexEntry>();
    for (const e of raw) if (!e.forgotten && this.d.keep(e)) listed.set(e.cellId, e);
    const next = new Map<string, VersionTie>();
    const candidates: string[] = [];
    await this.movedWork;
    if (attempt.abandoned) return;
    if (!this.unconfirmedEnded && this.d.listVersionsPage !== undefined) {
      this.holdUnconfirmedOwn([...listed.keys()].filter((id) => !f.erasedRefuses(id)));
    }
    if (this.onPass !== undefined) this.joinMovedWork(this.onPass());
    for (const id of this.erasedTie.keys()) if (!listed.has(id) && f.erasedRefuses(id)) this.goneSince.add(id);
    for (const [id, e] of listed) {
      const tie = tieOfEntry(e);
      if (f.erasedRefuses(id)) {
        const was = this.erasedTie.get(id);
        if (!this.d.readsCurrent(id) && !this.goneSince.has(id) && (was === undefined || sameTie(was, tie))) continue;
        candidates.push(id);
        continue;
      }
      next.set(id, tie);
    }
    if (order >= this.appliedRead) {
      const late: (readonly [string, VersionTie])[] = [];
      for (const [id, tie] of next) {
        const old = this.view.get(id);
        if (old !== undefined && !sameTie(old, tie)) late.push([id, tie]);
      }
      const lateOut = raw.filter((e) => !e.forgotten && !next.has(e.cellId) && this.view.has(e.cellId) && !f.erasedRefuses(e.cellId) && !this.d.keep(e)).map((e) => e.cellId);
      this.applyMoves(late, lateOut);
      this.view = next;
      if (late.length > 0 || lateOut.length > 0) await this.movedWork;
      if (attempt.abandoned) return;
    }
    const listingConfigured = this.d.listVersionsPage !== undefined;
    if (listingConfigured && this.closing) return;
    const listedNow = await this.readListing(raw.filter((e) => !e.forgotten).length, attempt, progress);
    if (attempt.abandoned) return;
    const listedOk = (id: string): boolean => !listingConfigured || (listedNow && this.listed.has(id));
    if (listedNow) {
      let changed = false;
      const evicted: string[] = [];
      for (const id of [...this.view.keys()]) {
        if (this.listed.has(id) || !this.isNamed(id) || !f.withhold(id)) continue;
        this.listingWithheldTotal++;
        changed = true;
        this.d.bodies.evict(id);
        evicted.push(id);
      }
      if (evicted.length > 0) {
        this.d.retriever.setListingWithheld(f.withheld());
        this.d.source.invalidate();
        this.purgeFailures += (await this.d.persistent?.evictAll(evicted).catch(() => new Set(evicted)))?.size ?? 0;
      }
      if (attempt.abandoned) return;
      for (const id of f.withheld()) {
        if (!this.listed.has(id) || !f.release(id)) continue;
        this.copiesOwed.delete(id);
        this.listingReleased++;
        changed = true;
      }
      if (this.namedRebuilt === "this pass") this.namedRebuilt = "earlier";
      else if (this.namedRebuilt === "earlier" && this.namedState === "unknown") {
        this.namedState = "kept";
        const unnamed = f.withheld().filter((id) => !this.listed.has(id) && !this.isNamed(id));
        if (unnamed.length > 0) {
          if (await this.d.warm.onErasedMany(unnamed).then(() => true, () => false)) {
            for (const id of unnamed) {
              this.d.labelOf.delete(id);
              this.d.forgetStamp(id);
              this.rowOwed.add(id);
              this.rebuiltWithheld.add(id);
              f.release(id);
            }
            changed = true;
          } else this.rowFailures++;
        }
      }
      if (changed) {
        this.d.retriever.setListingWithheld(f.withheld());
        this.d.source.invalidate();
      }
      this.endUnconfirmed();
    } else if (listingConfigured && !this.unconfirmedEnded) {
      if (!this.retryPassOut) this.confirmOwn();
    }
    if (listingConfigured) {
      const decide: string[] = [];
      for (const [id, since] of this.missed()) {
        if (listedNow && (this.listedAt === undefined || this.listedAt < since || this.listed.has(id))) continue;
        decide.push(id);
      }
      if (decide.length > 0 && (await this.withholdMissing(decide, () => false)) > 0) {
        if (attempt.abandoned) return;
        await this.onMissedWithheld().catch(() => {
          this.purgeFailures++;
        });
      }
      if (attempt.abandoned) return;
    }
    await this.dropOwedCopies();
    if (attempt.abandoned) return;
    if (this.onListed !== undefined && !(this.retryPassOut && !listedNow)) {
      await this.onListed(raw, listedNow).catch(() => {
        this.purgeFailures++;
      });
      if (attempt.abandoned) return;
    }
    const back: string[] = [];
    for (const id of candidates) {
      if (!f.erasedRefuses(id) || erasedSince(id) || !listedOk(id)) continue;
      const lv = this.listed.get(id);
      const floor = f.erasureFloor(id);
      if (listingConfigured && lv?.seq != null && floor !== undefined && /^\d+$/.test(lv.seq) && BigInt(lv.seq) <= floor && !f.floorLifted(id)) continue;
      back.push(id);
    }
    for (const id of back) {
      f.announce(id);
      this.readmitted++;
      this.erasedTie.delete(id);
      this.goneSince.delete(id);
      this.view.set(id, tieOfEntry(listed.get(id)!));
      this.d.bodies.supersede(id);
      this.d.byId?.supersede(id);
      this.rowOwed.add(id);
    }
    if (back.length > 0) this.d.source.invalidate();
    if (back.length > 0) this.purgeFailures += (await this.d.persistent?.supersedeAll(back.map((id) => [id] as const)).catch(() => new Set(back)))?.size ?? 0;
    if (attempt.abandoned) return;
    if (listedNow) await this.compareWithListing();
    if (attempt.abandoned) return;
    let evidenceLeft = MAX_EVIDENCE_READS_PER_PASS;
    const evidenceDeadline = performance.now() + EVIDENCE_BUDGET_MS;
    for (const id of [...this.rowOwed]) {
      if (attempt.abandoned || this.closing) return;
      const e = listed.get(id);
      if (e === undefined || f.refuses(id) || !this.view.has(id) || erasedSince(id)) continue;
      const current = this.d.readsCurrent(id);
      const tie = tieOfEntry(e);
      const block = this.blockOf(id, tie);
      let shownCurrent = false;
      const live = listingConfigured && listedNow && !this.listed.has(id) && !this.isNamed(id);
      const liveDerive = this.d.labelOfBody ?? ((p: string): string => p.slice(0, 120));
      let provenUnlisted = false;
      if (block !== undefined) {
        if (current) this.unblock(id, tie);
        else {
          const refuse = (): void => {
            (block === "unknown" ? this.refusedUnknown : this.blockedByErasedEntry).add(id);
          };
          const minSeq = this.proofSeq(id, block);
          const derive = live ? liveDerive : this.d.labelOfBody ?? (block === "erased" ? (p: string): string => p.slice(0, 120) : undefined);
          if (derive === undefined || (!listedOk(id) && !live)) {
            refuse();
            continue;
          }
          const budget = evidenceDeadline - performance.now();
          if (evidenceLeft <= 0 || budget <= 0 || this.evidenceInFlight) {
            refuse();
            continue;
          }
          evidenceLeft--;
          const shown = await this.entryIsCurrentWithin(id, e, budget, minSeq, derive, live);
          if (attempt.abandoned || this.closing) return;
          if (!shown || f.refuses(id) || erasedSince(id) || !sameTie(this.view.get(id), tie)) {
            refuse();
            continue;
          }
          this.unblock(id, tie);
          shownCurrent = true;
          provenUnlisted = live;
        }
      }
      this.blockedByErasedEntry.delete(id);
      this.refusedUnknown.delete(id);
      if (live && !provenUnlisted && !current) {
        const budget = evidenceDeadline - performance.now();
        if (evidenceLeft <= 0 || budget <= 0 || this.evidenceInFlight) continue;
        evidenceLeft--;
        const shown = await this.entryIsCurrentWithin(id, e, budget, undefined, liveDerive, true);
        if (attempt.abandoned || this.closing) return;
        if (!shown || f.refuses(id) || erasedSince(id) || !sameTie(this.view.get(id), tie)) continue;
        shownCurrent = true;
        provenUnlisted = true;
      }
      if (!listedOk(id) && !provenUnlisted) continue;
      if (f.wasErased(id) && !current && !shownCurrent) {
        const budget = evidenceDeadline - performance.now();
        if (evidenceLeft <= 0 || budget <= 0 || this.evidenceInFlight) {
          this.awaitingEvidence.add(id);
          continue;
        }
        evidenceLeft--;
        const shown = await this.entryIsCurrentWithin(id, e, budget);
        if (attempt.abandoned || this.closing) return;
        if (!shown || f.refuses(id) || erasedSince(id) || !sameTie(this.view.get(id), tieOfEntry(e))) {
          this.awaitingEvidence.add(id);
          continue;
        }
        this.awaitingEvidence.delete(id);
        this.unblock(id, tieOfEntry(e));
      }
      try {
        const res = await this.d.embedder.embed([retrievalText(e.label)]);
        if (attempt.abandoned || this.closing) return;
        progress();
        const vec = res.vectors[0];
        if (res.vectors.length !== 1 || vec === undefined) throw new Error(`embedder returned ${res.vectors.length} vectors for 1 label`);
        if (!sameTie(this.view.get(id), tieOfEntry(e)) || f.refuses(id) || erasedSince(id)) continue;
        this.d.retriever.upsert({ cellId: id, label: e.label, epoch: e.epoch, vec });
        this.d.labelOf.set(id, e.label);
        this.d.forgetStamp(id);
        this.rowOwed.delete(id); this.rebuiltWithheld.delete(id);
      } catch {
        if (attempt.abandoned || this.closing) return;
        progress();
        this.rowFailures++;
      }
    }
  }

  private async entryIsCurrent(id: string, e: IndexEntry, minSeq?: bigint, derive: ((plaintext: string) => string) | undefined = this.d.labelOfBody, live = false): Promise<boolean> {
    const t0 = performance.now();
    this.evidenceReads++;
    let body: RecalledBody | undefined;
    try {
      body = (await (live ? this.d.source : this.d.bodies).fetchByIds([id])).find((b) => b.cellId === id);
    } catch {
      body = undefined;
    } finally {
      this.evidenceMs += performance.now() - t0;
    }
    if (body === undefined || body.partial === true) return false;
    if (minSeq !== undefined && (body.seq === undefined || !/^\d+$/.test(body.seq) || BigInt(body.seq) <= minSeq) && !this.d.floors.liftedMatch(id, body)) return false;
    if (derive === undefined) return false;
    try {
      return derive(body.plaintext) === e.label;
    } catch {
      return false;
    }
  }

  private async entryIsCurrentWithin(id: string, e: IndexEntry, ms: number, minSeq?: bigint, derive?: (plaintext: string) => string, live = false): Promise<boolean> {
    const read = this.entryIsCurrent(id, e, minSeq, derive ?? this.d.labelOfBody, live);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), ms);
    });
    try {
      const r = await Promise.race([read, late]);
      if (r !== "late") return r;
      this.evidenceTimeouts++;
      this.evidenceInFlight = true;
      void read.finally(() => {
        this.evidenceInFlight = false;
      });
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async publishErasure(ids: readonly string[]): Promise<void> {
    try {
      await this.d.publish(ids);
    } catch (e) {
      this.notePublishFailure(e);
    }
  }

  listedVersion(cellId: string): { readonly seq: string | null; readonly commitment: string } | undefined {
    return this.listed.get(cellId);
  }

  listedVersionWithin(cellId: string, maxAgeMs: number): { readonly seq: string | null; readonly commitment: string } | undefined {
    if (this.listedAt === undefined || !(performance.now() - this.listedAt < maxAgeMs)) return undefined;
    return this.listed.get(cellId);
  }

  copyStands(cellId: string): boolean {
    if (this.recallUnanswered(cellId)) return true;
    if (this.d.listVersionsPage === undefined || this.d.readsCurrent(cellId)) return false;
    return (this.listedAt === undefined || this.listFailing) && this.ownKnown(cellId);
  }

  ownKnown(cellId: string): boolean {
    return this.listedAt === undefined ? this.ownBeforeListing(cellId) : this.isNamed(cellId);
  }

  askMissed(id: string): void {
    if (this.d.readOwn === undefined || this.closing || this.askedLately(id)) return;
    this.missedDue.add(id);
    for (; this.missedAsking < MISSED_AT_ONCE && this.missedDue.size > 0; this.missedAsking++) void this.askMissedDue().finally(() => this.missedAsking--);
  }
  private askedLately(id: string): boolean {
    return performance.now() - (this.byIdAskedAt.get(id) ?? Number.NEGATIVE_INFINITY) < MISSED_ASK_MS;
  }
  private async askMissedDue(): Promise<void> {
    for (const id of this.missedDue) {
      this.missedDue.delete(id);
      if (this.recallUnanswered(id) || this.ownReadsStopped !== undefined || this.closing || this.askedLately(id)) continue;
      this.byIdAskedAt.set(id, performance.now());
      const stamp = this.d.floors.stamp();
      const listedThen = this.listedAt;
      try {
        const read = Promise.resolve(this.d.readOwn!(id));
        if (!(await settledBy(read, performance.now() + MISSED_ASK_MS))) continue;
        const a = await read;
        if (this.listedAt === listedThen) this.applyOwnRead(id, a, stamp, true);
      } catch (e) {
        if (e instanceof IgnoredParameterError) this.applyOwnFailure(id, e);
      }
    }
  }
  private readonly missedDue = new Set<string>();
  private missedAsking = 0;
  private readonly byIdAskedAt = new Map<string, number>();

  recallUnanswered(cellId: string): boolean {
    if (this.d.readsCurrent(cellId)) return false;
    const failed = this.d.source.recallFailing(cellId);
    return failed !== undefined && !(this.listedAt !== undefined && this.listedAt > failed.at);
  }

  get everListed(): boolean {
    return this.listedAt !== undefined;
  }

  listedFloorVersion(cellId: string): ListedFloorVersion | undefined {
    const v = this.listed.get(cellId);
    return v === undefined ? undefined : { seq: v.seq, commitment: v.commitment, stamp: this.listedStamp };
  }

  get leavesOut(): boolean {
    return (this.lastListing?.needNewer ?? 0) > 0;
  }

  isListed(cellId: string): boolean {
    return this.listed.has(cellId);
  }

  async compareListing(liveCells: number): Promise<void> {
    if (await this.readListing(liveCells)) await this.compareWithListing();
  }

  async readListing(liveCells: number, attempt?: PassAttempt, progress?: () => void): Promise<boolean> {
    const list = this.d.listVersionsPage;
    if (list === undefined) return false;
    const t0 = performance.now();
    const wall = Date.now();
    const begun = this.d.floors.stamp();
    const maxPages = Math.min(MAX_LISTING_PAGES, Math.max(0, liveCells) + LISTING_PAGE_SLACK);
    const listed = new Map<string, { seq: string | null; commitment: string }>();
    const seenNext = new Set<string>();
    let pages = 0, needNewer = 0;
    try {
      let after: string | undefined;
      for (;;) {
        if (pages >= maxPages) throw new Error(`the listing did not end within ${maxPages} pages`);
        const left = listingBounds.totalMs - (performance.now() - t0);
        if (left <= 0) throw new Error(`the listing did not end within ${listingBounds.totalMs} ms`);
        const byTotal = left < listingBounds.pageMs;
        const abort = new AbortController();
        if (attempt !== undefined) attempt.listingOut = true;
        let page: ListingPage;
        try {
          page = await within(list(after, { signal: abort.signal }), byTotal ? left : listingBounds.pageMs, byTotal ? `the listing did not end within ${listingBounds.totalMs} ms` : `a listing page did not answer within ${listingBounds.pageMs} ms`, abort);
        } finally {
          if (attempt !== undefined) attempt.listingOut = false;
        }
        if (attempt?.abandoned === true) return false;
        progress?.();
        pages++;
        if (page.servedBy !== undefined && page.servedBy !== "origin") throw new Error("a listing page was answered by a replica: only the origin's listing may vouch");
        if (page.next !== null && (page.next === after || seenNext.has(page.next))) throw new Error("the listing's next did not move forward");
        for (const c of page.cells) {
          if (listed.has(c.cellId)) throw new Error("an id was listed twice: the listing is not consistent");
          listed.set(c.cellId, { seq: c.seq, commitment: c.commitment });
        }
        needNewer = Math.max(needNewer, page.needNewer ?? 0);
        if (page.next === null) break;
        seenNext.add(page.next);
        after = page.next;
      }
    } catch (e) {
      if (attempt?.abandoned === true) return false;
      this.listingFailures++;
      this.listFailing = true;
      if (this.unconfirmedEnded) for (const id of this.unconfirmed.keys()) this.askMissed(id);
      this.listingFailure = (e as Error).message;
      this.listRefused = refusedBySaihm(e);
      return false;
    }
    this.listed = listed;
    this.listFailing = false;
    this.listRefused = false;
    for (const id of listed.keys()) this.named.add(id);
    this.keepNamed(listed);
    this.listedStamp = begun;
    this.listedAt = t0;
    this.listedWall = wall;
    this.lastListing = { pages, cells: listed.size, ms: performance.now() - t0, ...(needNewer > 0 ? { needNewer } : {}) };
    return true;
  }

  private keepNamed(listed: ReadonlyMap<string, unknown>): void {
    const rec = this.d.erased;
    if (this.namedState === undefined) {
      this.namedState = rec.namedUnknown ? "unknown" : rec.namedOwnedBy(listed, this.d.identity) ? "kept" : "another account's";
      if (this.namedState === "kept") for (const id of rec.namedIds()) this.named.add(id);
    }
    if (this.namedState === "another account's") return;
    const added = rec.nameListed(listed.keys(), this.d.identity);
    const back = rec.noteAnswer([...rec.absentIds()].filter((id) => listed.has(id)), true);
    const gone = rec.noteAnswer([...this.view.keys()].filter((id) => !listed.has(id)), false);
    const rebuilt = (this.namedState === "unknown" || this.namedRebuilt !== "no") && rec.rebuildFromListing([...this.view.keys()].filter((id) => !listed.has(id) && !this.d.readsCurrent(id)));
    if (rebuilt && this.namedState === "unknown" && this.namedRebuilt === "no") this.namedRebuilt = "this pass";
    if (added > 0 || rebuilt || back || gone) void rec.flush().catch(() => {});
  }

  isNamed(cellId: string): boolean {
    return this.namedState === "unknown" || this.named.has(cellId) || this.d.ownMinted?.(cellId) === true;
  }

  async compareWithListing(): Promise<void> {
    const listed = this.listed;
    const mismatched = new Set<string>();
    for (const [id, v] of listed) {
      this.d.floors.observe(id, v.seq ?? undefined, v.commitment, this.listedWall);
      const atRest = this.d.persistent?.versionsAtRest().get(id);
      let ram: RecalledBody | undefined;
      try {
        ram = this.d.bodies.peek(id);
      } catch {
        ram = undefined;
      }
      if ((atRest !== undefined && listedDiffers(atRest, v)) || (ram !== undefined && listedDiffers(ram, v))) mismatched.add(id);
    }
    const unlink: (readonly [string, string | undefined])[] = [];
    for (const id of mismatched) {
      const seq = listed.get(id)?.seq ?? undefined;
      this.listingMismatches++;
      this.d.bodies.supersede(id, seq);
      this.d.byId?.supersede(id);
      unlink.push([id, seq]);
    }
    if (unlink.length === 0) return;
    const moved = unlink.map(([id]) => id);
    this.d.source.invalidate();
    const settle = (p: Promise<unknown>): Promise<boolean> => p.then(() => true, () => false);
    let derived: Promise<boolean>;
    try {
      derived = settle(inFreshScope({}, () => whileWaitedOn(versionWaitScope, () => this.d.onMoved(moved))));
    } catch {
      derived = Promise.resolve(false);
    }
    const work = derived.then((ok) => {
      if (!ok) this.purgeFailures++;
    });
    this.movedWork = Promise.all([this.movedWork, work]).then(() => undefined);
    this.purgeFailures += (await this.d.persistent?.supersedeAll(unlink).catch(() => new Set(moved)))?.size ?? 0;
    await work;
  }

  get stats(): VersionStats {
    return {
      readmitted: this.readmitted, replaced: this.replaced, rowsOwed: this.rowOwed.size, rowFailures: this.rowFailures, purgeFailures: this.purgeFailures,
      ...(this.movedOut > 0 ? { movedOut: this.movedOut } : {}),
      ...(this.undelivered.size > 0 ? { hostUndelivered: { count: this.undelivered.size, ids: [...this.undelivered.keys()] } } : {}),
      ...this.owedLogStats(),
      ...(this.atRestAtOpen !== undefined ? { atRestAtOpen: this.atRestAtOpen } : {}),
      ...(this.lastListing !== undefined ? { lastListing: { ...this.lastListing } } : {}),
      listingFailures: this.listingFailures, listingMismatches: this.listingMismatches,
      ...(this.derivedAtOpen !== undefined ? { derivedAtOpen: { ...this.derivedAtOpen } } : {}),
      ...(this.derivedServing !== undefined ? { derivedServing: this.derivedServing() } : {}),
      ...((): Partial<VersionStats> => {
        const ids = this.derivedIds?.();
        return ids !== undefined ? { derivedIds: ids } : {};
      })(),
      ...(this.summaries !== undefined ? { summaries: this.summaries() } : {}),
      ...(this.ledgerSetAside !== undefined ? { ledgerSetAside: { ...this.ledgerSetAside } } : {}),
      ...(this.emptiedAtOpen !== undefined ? { emptiedAtOpen: { ...this.emptiedAtOpen } } : {}),
      ...(this.listingFailure !== undefined ? { listingFailure: this.listingFailure } : {}),
      passFailures: this.passFailures,
      ...(this.passFailure !== undefined ? { passFailure: this.passFailure } : {}),
      publishFailures: this.publishFailures,
      ...(this.publishFailure !== undefined ? { publishFailure: this.publishFailure } : {}),
      bodiesRefused: this.d.floors.refusals,
      readsOvertaken: this.readsOvertaken,
      listingWithheld: this.listingWithheldNow(),
      listingWithheldTotal: this.listingWithheldTotal,
      listingReleased: this.listingReleased,
      ...(this.unconfirmedEver ? { unconfirmedOwn: this.unconfirmedStats() } : {}),
      rowsAwaitingEvidence: [...this.awaitingEvidence].filter((id) => this.rowOwed.has(id)).length,
      rowsBlockedByErasedEntry: [...this.blockedByErasedEntry].filter((id) => this.rowOwed.has(id)).length,
      evidenceReads: this.evidenceReads,
      evidenceTimeouts: this.evidenceTimeouts,
      floorHolds: { held: this.d.floors.floorHolds, lifted: this.d.floors.liftedBodies, refusedByListing: this.d.floors.listingRefusals },
      erasedRecord: {
        state: this.d.erased.loadState.state,
        ...(this.d.erased.loadState.state === "unreadable" || this.d.erased.loadState.state === "restarted" ? { reason: this.d.erased.loadState.reason } : {}),
        ...(this.d.erased.newerFormat !== undefined ? { newerFormatLeftUntouched: { format: this.d.erased.newerFormat, erasuresNotPersisted: this.d.erased.erasuresNotPersisted } } : {}),
        ...(this.d.erased.foreignTenant ? { foreignTenantLeftUntouched: { erasuresNotPersisted: this.d.erased.erasuresNotPersisted } } : {}),
        ...(this.d.erased.damagedLeftUntouched !== undefined ? { damagedLeftUntouched: this.d.erased.damagedLeftUntouched } : {}),
        ...(this.d.erased.legacy !== undefined ? { legacyFixedName: this.d.erased.legacy } : {}),
        complete: this.d.erased.complete,
        cells: this.d.erased.cellCount,
        named: {
          state: this.namedState ?? "not decided", ids: this.d.erased.namedIds().size, notKept: this.d.erased.namedNotKept,
          ...(this.d.erased.absentIds().size > 0 ? { absent: this.d.erased.absentIds().size } : {}),
          ...(this.d.erased.absentNotKept > 0 ? { absentNotKept: this.d.erased.absentNotKept } : {}),
        },
        ...(this.d.erased.rebuild !== undefined ? { rebuilt: this.d.erased.rebuild } : {}),
        refusedAtOpen: this.refusedAtOpen,
        refusedUnknown: [...this.refusedUnknown].filter((id) => this.rowOwed.has(id)).length,
        proofs: this.d.erased.proofs,
        saveFailures: this.d.erased.saveFailures,
        previewsRefused: this.d.previewsRefused(),
        staleBodiesRefused: this.d.floors.seededRefusals,
        indexReadsDropped: this.d.indexReadsDropped(),
      },
      evidenceMs: this.evidenceMs,
      feedRewrites: this.feedRewritesOf(),
    };
  }
}

const MOST_PATHS = 16;

export class MemorySession {
  private pathBy: ((levers: PathLevers) => RankRetriever) | undefined;
  private passageSource: PassageSource | undefined;
  private readonly paths = new Map<string, RankRetriever>();
  private watcher: IndexWatcher | undefined;
  private versions: VersionKeeper | undefined;
  private withheldNow = new Set<string>();
  private lastReconcile: ReconcileSummary | undefined;
  private reconcileChain: Promise<unknown> = Promise.resolve();
  private withheldFault: string | undefined;
  private withheldLoadFaultOnce: string | undefined;
  private withheldLoadNote: string | undefined;
  private withheldForeign: { readonly writtenBy: string; readonly adopted: number; readonly dropped: number } | undefined;
  private withheldLoadFault: string | undefined;
  private changeFollower: ChangeFeedFollower | undefined;
  private changeStartPull = false;
  private rowsReturnRuns = 0;
  private rowsReturnFailures = 0;
  private rowsReturnLastFailure: string | undefined;
  private rowsReturnLastMs: number | undefined;
  private readonly rowsReturnReads = new Set<Promise<void>>();
  private closing = false;
  private readonly closeAbort = new AbortController();
  private readonly warmTakes = new Set<Promise<unknown>>();
  private readonly takesAbort = new AbortController();
  private changeUnwired: ChangeFeedStatus | undefined;
  private ownReads: OwnCellBodySource | undefined;
  private ownReadsOff = "not wired";
  private warmStartWiring: { readonly client: WarmStart; readonly identity: string; readonly restore: WarmStartRestore } | undefined;
  private warmStartOff = "not requested — pass warmStart (a snapshot client) to restore and take snapshots";
  private lastWarmTake: TakeOutcome | null = null;
  private writerLocks: HeldLocks | undefined;
  private stateFiles: StateFileNames = {};
  private writerLocksReleased: Extract<WriterLockStatus, { mode: "released" }> | undefined;
  private closed = false;
  private readonly withheldSaves = new Set<Promise<void>>();
  private withheldGuard: WriterLock | undefined;
  private refreshTimer: ReturnType<typeof setInterval> | undefined;
  private refreshEveryMs: number | undefined;
  private refreshOff = "not started: the session was not opened by openMemorySession";
  private refreshRun: Promise<void> | undefined;
  private refreshRuns = 0;
  private refreshFailures = 0;
  private refreshFailingRuns = 0;
  private refreshSkipped = 0;
  private refreshOwed = false;
  private refreshLastFailure: string | undefined;
  private refreshLastRunMs: number | undefined;

  private constructor(
    readonly retriever: SemanticRetriever,
    readonly bodies: CachingBodySource,
    readonly answerRetriever: RankRetriever,
    readonly bus: ErasureBus,
    private readonly detector: ErasureDetector,
    private readonly warm: WarmIndex,
    private readonly port: SaihmReadPort,
    private readonly persistent: PersistentBodySource | undefined,
    private readonly bodyStore: EncryptedBodyStore | undefined,
    private readonly rerankRetriever: RerankingRankRetriever | undefined,
    private readonly threadRetriever: ThreadLifecycleRankRetriever | undefined,
    private readonly standingWiring: StandingWiring | undefined,
    private readonly labelMap: ReadonlyMap<string, string>,
    private readonly stampLookup: StampLookup,
    private readonly lineageLookup: (cellId: string) => readonly string[] | undefined,
    private readonly embedder: Embedder,
    private readonly audit: AuditTrail | undefined,
    private readonly feedWatcher: FeedWatcher | undefined,
    private readonly feedUnwired: ErasureFeedStatus | undefined,
    private readonly reconcileCfg: ResolvedReconcile | undefined,
    private readonly reconcileUnwired: ReconciliationStatus | undefined,
  ) {}

  static _create(
    retriever: SemanticRetriever,
    bodies: CachingBodySource,
    answerRetriever: RankRetriever,
    bus: ErasureBus,
    detector: ErasureDetector,
    warm: WarmIndex,
    port: SaihmReadPort,
    persistent: PersistentBodySource | undefined,
    bodyStore: EncryptedBodyStore | undefined,
    rerankRetriever: RerankingRankRetriever | undefined,
    threadRetriever: ThreadLifecycleRankRetriever | undefined,
    standingWiring: StandingWiring | undefined,
    labelMap: ReadonlyMap<string, string>,
    stampLookup: StampLookup,
    lineageLookup: (cellId: string) => readonly string[] | undefined,
    embedder: Embedder,
    audit: AuditTrail | undefined,
    feedWatcher: FeedWatcher | undefined,
    feedUnwired: ErasureFeedStatus | undefined,
    reconcileCfg: ResolvedReconcile | undefined,
    reconcileUnwired: ReconciliationStatus | undefined,
  ): MemorySession {
    return new MemorySession(
      retriever, bodies, answerRetriever, bus, detector, warm, port, persistent, bodyStore,
      rerankRetriever, threadRetriever, standingWiring, labelMap, stampLookup, lineageLookup, embedder, audit,
      feedWatcher, feedUnwired, reconcileCfg, reconcileUnwired,
    );
  }

  scope(spec: ScopeSpec): Scope {
    const base = scopeFrom(spec, {
      stampOf: this.stampLookup,
      namespaceOf: (id) => {
        const label = this.labelMap.get(id);
        return label === undefined ? undefined : parseLabel(label).namespace;
      },
    });
    return withLineage(base, {
      isDerived: (id) => isDerivedLabel(this.labelMap.get(id) ?? ""),
      lineageOf: this.lineageLookup,
    });
  }

  census(scope: Scope): { readonly admitted: number; readonly excluded: number; readonly total: number } {
    return this.retriever.census(scope);
  }

  threads(opts: { readonly scope?: Scope } = {}): ReadonlyMap<string, number> {
    const out = new Map<string, number>();
    for (const row of this.retriever.enumerate(opts.scope ?? composeScopes())) {
      const t = this.stampLookup(row.cellId).thread;
      if (t !== undefined) out.set(t, (out.get(t) ?? 0) + 1);
    }
    return out;
  }

  thread(slug: string, opts: WorkstreamOptions = {}): WorkstreamAccount {
    const threadScope = this.scope({ threads: [slug] });
    const scope = opts.scope === undefined ? threadScope : composeScopes(threadScope, opts.scope);
    const asOf = opts.asOfEpoch !== undefined ? { asOfEpoch: opts.asOfEpoch } : undefined;
    const rows = this.retriever.enumerate(scope, asOf);
    const scoped = opts.scope === undefined ? undefined
      : { name: opts.scope.name, notAdmitted: this.retriever.enumerate(threadScope, asOf).length - rows.length };
    const anyThread: Scope = { name: "any-thread", admits: (id) => this.stampLookup(id).thread !== undefined };
    const corpusHasThreadStamps = this.retriever.census(anyThread).admitted > 0;
    const account = assembleThread(slug, rows, {
      stampOf: this.stampLookup,
      corpusHasThreadStamps,
      labelOf: (id) => this.labelMap.get(id),
      ...(opts.freshnessOf !== undefined ? { freshnessOf: opts.freshnessOf } : {}),
      ...(opts.nowEpoch !== undefined ? { nowEpoch: opts.nowEpoch } : {}),
      ...(opts.staleAfterHours !== undefined ? { staleAfterHours: opts.staleAfterHours } : {}),
    });
    const described: WorkstreamAccount = scoped === undefined ? account : { ...account, scoped };
    if (opts.resume === undefined) return described;
    const report = verifyResume(
      opts.resume.claims,
      opts.resume.probes,
      opts.resume.here !== undefined ? { here: opts.resume.here } : {},
    );
    return { ...described, resume: report };
  }

  async history(query: string, opts: HistoryOptions = {}): Promise<HistoryReport> {
    const queryVector = await this.retriever.embedQuery(query);
    const base = {
      ...(opts.maxK !== undefined ? { maxK: opts.maxK } : {}),
      ...(opts.scope !== undefined ? { scope: opts.scope } : {}),
      queryVector,
    };
    const current = await this.retriever.selectDetailed(query, base);
    const epochs = opts.at !== undefined ? [...new Set(opts.at)] : epochsFromHits(current);
    const maxViews = Number.isInteger(opts.maxViews) && (opts.maxViews as number) >= 0 ? (opts.maxViews as number) : 32;
    if (epochs.length > maxViews) {
      throw new Error(`history: ${epochs.length} as-of views exceed maxViews=${maxViews} — refusing to truncate a timeline; raise maxViews or pass fewer epochs`);
    }
    const views: { asOfEpoch: number; hits: RankedHit[] }[] = [];
    for (const asOfEpoch of epochs) views.push({ asOfEpoch, hits: await this.retriever.selectDetailed(query, { ...base, asOfEpoch }) });
    const scopeOpt = opts.scope !== undefined ? { scope: opts.scope } : {};
    return assembleHistory({
      query,
      current,
      views,
      reason: opts.at !== undefined ? "caller" : "arrival",
      knowableAt: (cellId, asOfEpoch) => this.retriever.vetCandidates([cellId], { asOfEpoch, ...scopeOpt }).length === 1,
      labelOf: (id) => this.labelMap.get(id),
      threadOf: (id) => this.stampLookup(id).thread,
    });
  }

  async fleet(opts: FleetOptions = {}): Promise<FleetReport> {
    const rows = this.retriever.enumerate(opts.scope ?? composeScopes());
    const epochOf = new Map<string, number>();
    for (const r of rows) if (r.ingestEpoch > 0) epochOf.set(r.cellId, r.ingestEpoch);
    const fleetRows: FleetRow[] = rows.map((r) => {
      const label = this.labelMap.get(r.cellId);
      const thread = this.stampLookup(r.cellId).thread;
      return {
        cellId: r.cellId,
        ...(r.ingestEpoch > 0 ? { ingestEpoch: r.ingestEpoch } : {}),
        namespace: label === undefined ? "unknown" : parseLabel(label).namespace,
        ...(thread !== undefined ? { thread } : {}),
        ...((by) => (by !== undefined ? { supersededBy: by } : {}))(r.supersededBy ?? this.newerOf(r.cellId)?.cellId),
        ...(r.retiredBy !== undefined ? { retiredBy: r.retiredBy } : {}),
        ...(r.derived === true ? { derived: true as const } : {}),
      };
    });
    let clusters: RedundancyCluster[] | undefined;
    if (opts.clusters !== false) {
      const entries: IndexEntry[] = rows.map((r) => ({ cellId: r.cellId, label: this.labelMap.get(r.cellId) ?? "", epoch: r.ingestEpoch, byteSize: 0, tier: "index", forgotten: false }));
      clusters = (await Consolidator.build(entries, this.embedder)).redundancyClusters();
    }
    const policy: FleetPolicy = {
      ...(opts.thinBelow !== undefined ? { thinBelow: opts.thinBelow } : {}),
      ...(opts.staleAfterHours !== undefined ? { staleAfterHours: opts.staleAfterHours } : {}),
      ...(opts.driftWindowHours !== undefined ? { driftWindowHours: opts.driftWindowHours } : {}),
    };
    return assembleFleetReport({
      rows: fleetRows,
      ...(clusters !== undefined ? { clusters } : {}),
      ...(opts.nowEpoch !== undefined ? { nowEpoch: opts.nowEpoch } : {}),
      policy,
      epochOf: (id) => epochOf.get(id),
    });
  }

  async standing(
    question: string,
    retrievedCellIds: readonly string[],
    nowEpochMs: number,
    cfg: StandingRecallConfig = {},
  ): Promise<StandingSurface> {
    if (!this.standingWiring) {
      throw new Error(
        "standing() requires a `standingStore` at openMemorySession. Without one there is no store " +
          "to audit against and no erasure subscription for the answers it would write, so an empty " +
          "result here would be indistinguishable from 'nothing matched'.",
      );
    }
    if (this.closing) throw new Error(STANDING_AFTER_CLOSE);
    const { store, index, hides, versionOf } = this.standingWiring;
    const recorder: StandingRecorder = {
      snapshot: () => store.snapshot(),
      record: (answer) => (this.closing ? Promise.reject(new Error(STANDING_AFTER_CLOSE)) : store.record(answer)),
      ...(store.load !== undefined ? { load: () => store.load!() } : {}),
    };
    const out = await surfaceStanding(question, retrievedCellIds, { store: recorder, index, versionOf }, nowEpochMs, cfg);
    const shown: (typeof out.candidates)[number][] = [];
    for (const c of out.candidates) {
      let missing = false;
      let derivedRefused = false;
      for (const e of c.answer.evidence) {
        const why = hides(e.cellId);
        missing ||= why.missing;
        derivedRefused ||= why.derivedRefused;
      }
      if (!missing && !derivedRefused) {
        shown.push(c);
        continue;
      }
      this.standingHidden.answers++;
      if (missing) this.standingHidden.missing++;
      if (derivedRefused) this.standingHidden.derivedRefused++;
    }
    return shown.length === out.candidates.length ? out : { ...out, candidates: shown };
  }

  private readonly standingHidden = { answers: 0, missing: 0, derivedRefused: 0 };

  get standingStats(): {
    readonly enabled: boolean;
    readonly refreshes: number;
    readonly bodyFailures: number;
    readonly fingerprintScope: FingerprintScope;
  } {
    if (!this.standingWiring) {
      return { enabled: false, refreshes: 0, bodyFailures: 0, fingerprintScope: "label" };
    }
    const { refreshes, bodyFailures } = this.standingWiring.index.stats;
    return { enabled: true, refreshes, bodyFailures, fingerprintScope: this.standingWiring.scope };
  }

  async warmBodies(opts: WarmOptions = {}): Promise<WarmResult> {
    if (this.closing) throw new Error(WARM_AFTER_CLOSE);
    if (!this.persistent || !this.bodyStore) {
      return {
        scanned: 0, alreadyWarm: 0, ineligible: 0, targeted: 0, consumed: 0,
        filled: 0, skippedPartial: 0, errors: 0,
        remaining: 0, stoppedReason: "complete", elapsedMs: 0,
      };
    }
    const signal = opts.signal !== undefined ? AbortSignal.any([opts.signal, this.closeAbort.signal]) : this.closeAbort.signal;
    return new CorpusWarmer(this.port, this.bodyStore, this.persistent).warm({ ...opts, signal });
  }

  proactiveInjector(
    cfg: { budget?: InjectionBudget; deriveCue?: CueDeriver; cueTimeMs?: number; relevanceFloor?: number; tokenEstimate?: TokenEstimate; onResult?: (result: InjectionResult) => void; bodyNow?: BodyNow; levers?: PathLevers } = {},
  ): ProactiveInjector {
    const audit = this.audit;
    const onResult =
      audit === undefined
        ? cfg.onResult
        : (result: InjectionResult) => {
            audit.recordInjection(result);
            cfg.onResult?.(result);
          };
    const bodies = cfg.bodyNow === undefined ? this.bodies : bodiesNow(this.bodies, cfg.bodyNow);
    const { levers, ...rest } = cfg;
    return new ProactiveInjector(levers === undefined ? this.answerRetriever : this.retrieverBy(levers), bodies, { newerOf: (id, on) => this.newerOf(id, on)?.cellId, ...rest, ...(onResult !== undefined ? { onResult } : {}) });
  }

  get auditTrail(): AuditTrail | undefined {
    return this.audit;
  }

  compliance(opts: Omit<ComplianceOptions, "dropped" | "wired" | "refresh" | "rowsReturn"> = {}): ComplianceReport {
    if (this.audit === undefined) throw new Error("compliance: no audit trail configured — pass `audit: new AuditTrail(...)` at open");
    const feed = this.erasureFeed;
    const emptied = this.versions?.stats.emptiedAtOpen;
    const refresh = this.indexRefresh;
    const learnsThrough =
      refresh.mode === "on"
        ? `the index refresh (every ${refresh.everyMs} ms), checkErasures()/watch() or session.bus.publish()`
        : `checkErasures()/watch() or session.bus.publish() (the index refresh is ${refresh.mode})`;
    const feedNotes =
      feed.mode === "watching"
        ? emptied !== undefined
          ? [`erasure feed watching, but it vouches for nothing kept from earlier sessions; ${emptied.note}`]
          : []
        : [`erasure feed ${feed.mode}${feed.mode === "not-wired" ? `: ${feed.reason}` : ""} — protocol forgets reach this session only through ${learnsThrough}${emptied !== undefined ? `; ${emptied.note}` : ""}`];
    const recon = this.reconciliation;
    if (recon.mode !== "configured") feedNotes.push(`reconciliation ${recon.mode}${recon.mode === "not-wired" ? `: ${recon.reason}` : ""} — a copied row outlives the cell it copies when the substrate's client fails to write a line`);
    const sm = this.versions?.stats.summaries;
    if (sm !== undefined && (sm.hidden > 0 || sm.held > 0)) {
      const byWhy = new Map<string, string[]>();
      for (const m of sm.missing) byWhy.set(m.why, [...(byWhy.get(m.why) ?? []), m.original]);
      const why = [...byWhy].map(([w, ids]) => `; ${w}: ${ids.slice(0, 20).join(", ")}${ids.length > 20 ? ` and ${ids.length - 20} more` : ""}`).join("");
      feedNotes.push(`open: ${sm.hidden} summar${sm.hidden === 1 ? "y" : "ies"} hidden by SHM and still stored in SAIHM${why}${sm.held > 0 ? `; ${BRAKE_HELD}` : ""}`);
    }
    if (sm?.stillHeld !== undefined) feedNotes.push(`open: SAIHM answered that it erased ${sm.stillHeld === 1 ? "a summary" : `${sm.stillHeld} summaries`} and still held ${sm.stillHeld === 1 ? "it" : "them"} at the last check: not served, and asked again, less and less often`);
    const newer = this.versions?.stats.erasedRecord?.newerFormatLeftUntouched;
    if (newer !== undefined) feedNotes.push(`the erased-entry record is a newer format's (${newer.format}): left untouched — ${newer.erasuresNotPersisted} erasure(s) learned in this session are not persisted to it, and the session runs fail closed (no row without proof)`);
    const damaged = this.versions?.stats.erasedRecord?.damagedLeftUntouched;
    if (damaged !== undefined) feedNotes.push(`the erased-entry record is damaged and this session lists no versions to rebuild it: left untouched — ${damaged.erasuresNotPersisted} erasure(s) learned in this session are not persisted to it, and the session runs fail closed (no row without proof); the next session with a complete version listing rebuilds it`);
    const setAside = this.versions?.stats.ledgerSetAside;
    if (setAside !== undefined) feedNotes.push(setAside.note);
    const notRun = this.versions?.stats.summaries?.notRun;
    if (notRun !== undefined) feedNotes.push(`the erase rule did not run: ${notRun}`);
    const stated: ComplianceRefresh =
      refresh.mode === "off"
        ? { mode: "off", reason: refresh.reason }
        : { mode: refresh.mode, everyMs: refresh.everyMs, runs: refresh.runs, failures: refresh.failures, consecutiveFailures: refresh.consecutiveFailures };
    const cf = this.changeFeed;
    const rowsReturn: ComplianceRowsReturn =
      cf.mode === "following" ? { mode: "following", runs: cf.rowsReturn.runs, failures: cf.rowsReturn.failures } : { mode: "not-wired", reason: cf.reason };
    return assembleComplianceReport(this.audit.events(), { ...opts, dropped: this.audit.dropped, wired: { erasure: true, injection: true, paging: true, feed: this.feedWatcher !== undefined, reconciliation: this.reconcileCfg !== undefined }, feedWiring: feed.mode, refresh: stated, rowsReturn, notes: feedNotes });
  }

  async tiers(policy: TierPolicy, opts: TierOptions): Promise<TierPlan & { readonly applied?: PagingOutcome }> {
    if (opts.apply === true && this.audit === undefined) throw new Error("tiers: apply requires an audit trail — no audit trail configured, and paging nobody can observe is silent state");
    const rows = this.retriever.enumerate(opts.scope ?? composeScopes());
    const accesses = new Map<string, { count: number; lastEpoch?: number }>();
    if (this.audit !== undefined) {
      for (const e of this.audit.events()) {
        if (e.kind !== "injection") continue;
        for (const id of e.injected) {
          const cur = accesses.get(id) ?? { count: 0 };
          const last = e.atEpoch !== undefined && (cur.lastEpoch === undefined || e.atEpoch > cur.lastEpoch) ? e.atEpoch : cur.lastEpoch;
          accesses.set(id, { count: cur.count + 1, ...(last !== undefined ? { lastEpoch: last } : {}) });
        }
      }
    }
    const signals: TierSignals[] = rows.map((r) => {
      const label = this.labelMap.get(r.cellId);
      const parsed = label === undefined ? undefined : parseLabel(label);
      return {
        cellId: r.cellId,
        ...(r.ingestEpoch > 0 ? { ingestEpoch: r.ingestEpoch } : {}),
        salient: parsed !== undefined && (parsed.salienceFloor || parsed.decayExempt),
        ...(this.audit !== undefined ? { accesses: accesses.get(r.cellId) ?? { count: 0 } } : {}),
      };
    });
    let warm = new Set<string>();
    const extraNotes: string[] = [];
    if (this.bodyStore !== undefined) {
      try {
        warm = new Set(await this.bodyStore.list());
      } catch (e) {
        extraNotes.push(`at-rest store could not be listed (${(e as Error).message}): warm membership read as empty`);
      }
    } else {
      extraNotes.push("no body store: the warm tier is not configured; promotions to warm cannot be applied");
    }
    const goingCold = new Set(signals.filter((sig) => tierOf(sig, policy, opts.nowEpoch).tier === "cold").map((sig) => sig.cellId));
    const expired = { ram: 0, atRest: 0 };
    for (const r of rows) {
      if (goingCold.has(r.cellId) || !warm.has(r.cellId) || this.persistent?.expiredUnderBound(r.cellId) !== true) continue;
      warm.delete(r.cellId);
      expired.atRest++;
    }
    const hot = new Set<string>();
    for (const r of rows) {
      if (!this.bodies.has(r.cellId)) continue;
      if (!goingCold.has(r.cellId) && this.bodies.expiredUnderBound(r.cellId)) expired.ram++;
      else hot.add(r.cellId);
    }
    if (expired.ram + expired.atRest > 0) {
      extraNotes.push(`${expired.ram} resident and ${expired.atRest} at-rest cop${expired.ram + expired.atRest === 1 ? "y is" : "ies are"} past the bound on texts the port states no version for (fetched one refresh period ago or more, or at a time unknown here): counted as neither hot nor warm — a read takes each from the layer below again`);
    }
    const base = planTiers(signals, { hot, warm }, policy, opts.nowEpoch, this.audit !== undefined);
    const plan: TierPlan = extraNotes.length > 0 ? { ...base, notes: [...base.notes, ...extraNotes] } : base;
    if (opts.apply !== true) return plan;
    const audit = this.audit!;
    let promoted = 0;
    let evicted = 0;
    let failed = 0;
    const presence = async (id: string): Promise<AtRestPresence> => (this.bodyStore === undefined ? "absent" : await this.bodyStore.presence(id));
    const staleAtRest = (id: string): boolean => this.persistent?.expiredUnderBound(id) === true;
    for (const a of plan.promotions) {
      let ok = false;
      try {
        if (a.to === "hot") ok = (await this.bodies.fetchByIds([a.cellId])).length === 1 && this.bodies.has(a.cellId) && !this.bodies.expiredUnderBound(a.cellId);
        else if (this.persistent !== undefined) ok = (await this.persistent.fetchByIds([a.cellId])).length === 1 && (await presence(a.cellId)) === "present" && !staleAtRest(a.cellId);
      } catch {
        ok = false;
      }
      audit.recordPaging(a, ok ? "applied" : "failed", opts.nowEpoch);
      if (ok) promoted++;
      else failed++;
    }
    for (const a of plan.evictions) {
      let ok = false;
      try {
        let before = await presence(a.cellId);
        if (a.to === "warm" && a.from === "hot" && (before === "absent" || (before === "present" && staleAtRest(a.cellId))) && this.persistent !== undefined) {
          const since = this.persistent.stamp();
          const resident = this.bodies.peek(a.cellId);
          if (resident !== undefined && (await this.persistent.persist(resident, since, this.bodies.fetchedAtOf(a.cellId))) === "filled") before = await presence(a.cellId);
        }
        const warmBefore = before === "present" && !staleAtRest(a.cellId);
        if (!(a.to === "warm" && !warmBefore) && !(a.to === "cold" && before === "unknown")) {
          if (a.from === "hot") this.bodies.evict(a.cellId);
          if (a.to === "cold" && before === "present") await this.bodyStore?.delete(a.cellId);
          const after = await presence(a.cellId);
          ok = !this.bodies.has(a.cellId) && (a.to === "cold" ? after === "absent" : after === "present" && !staleAtRest(a.cellId));
        }
      } catch {
        ok = false;
      }
      audit.recordPaging(a, ok ? "applied" : "failed", opts.nowEpoch);
      if (ok) evicted++;
      else failed++;
    }
    return { ...plan, applied: { promoted, evicted, failed } };
  }

  get bodyStats(): { readonly ram: CacheStats; readonly atRest?: PersistentBodyStats & { readonly ineligible: number; readonly live: number } } {
    const ram = this.bodies.stats;
    if (this.persistent === undefined || this.bodyStore === undefined) return { ram };
    const store = this.bodyStore;
    let ineligible = 0;
    for (const id of this.labelMap.keys()) if (!store.accepts(id)) ineligible++;
    return { ram, atRest: { ...this.persistent.stats, ineligible, live: this.labelMap.size } };
  }

  get generalTempSweep(): GeneralSweepCounts {
    return generalSweepCounts();
  }

  get buildStats() {
    return this.warm.stats;
  }

  get rerankStats(): RerankStats {
    return this.rerankRetriever
      ? { enabled: true, ...this.rerankRetriever.stats }
      : { enabled: false, attempts: 0, fallbacks: 0 };
  }

  get threadStats(): ThreadStats {
    return this.threadRetriever
      ? { enabled: true, ...this.threadRetriever.stats }
      : { enabled: false, attempts: 0, threadsJoined: 0, demoted: 0, stampsResolved: 0, config: null };
  }

  async checkErasures(): Promise<string[]> {
    return this.checkErasuresThen(true);
  }

  private async checkErasuresThen(awaitVersions: boolean): Promise<string[]> {
    const inside = checkRunScope.getStore();
    if (inside !== undefined && inside === this.checkInFlightRun?.attempt) {
      this.reentryCalls.checkErasures++;
      this.queueCheckRun(false);
      return [];
    }
    const runs = this.insideRuns();
    if (this.waitsThroughRuns(["check"], runs)) {
      this.reentryCalls.checkErasures++;
      this.reentryCalls.cycles++;
      this.queueCheckRun(false);
      return [];
    }
    const run = await this.waitOn(["check"], this.sharedCheckRun(), runs);
    if (awaitVersions) {
      const now = this.insideRuns();
      const inPass = now.has("versions");
      if (inPass || this.waitsThroughRuns(["versions"], now)) {
        this.reentryCalls.checkErasuresVersionsBehind++;
        if (!inPass) this.reentryCalls.cycles++;
      } else {
        await this.waitOn(["versions"], run.versionPass, now);
      }
    }
    if (run.failure !== undefined) throw run.failure;
    return [...run.erased];
  }

  private checkInFlight: Promise<CheckRun> | undefined;
  private checkQueued: { readonly run: Promise<CheckRun>; readonly start: () => void; readonly settle: (o: CheckRun) => void; shared: boolean } | undefined;
  private checkInFlightRun: { readonly attempt: CheckAttempt; readonly stop: (failure: Error | undefined) => void } | undefined;
  private readOutWake: (() => void) | undefined;
  private readonly attemptsReading = new Set<CheckAttempt>();
  private readonly reentryCalls = { checkErasures: 0, reconcile: 0, release: 0, checkFeed: 0, close: 0, syncChanges: 0, syncChangesRowsBehind: 0, checkErasuresVersionsBehind: 0, cycles: 0 };
  private readonly reentryQueued: { runs: number; failures: number; notRun: number; lastFailure?: string } = { runs: 0, failures: 0, notRun: 0 };

  private sharedCheckRun(): Promise<CheckRun> {
    if (this.checkInFlight === undefined || this.closing) return this.beginCheckRun();
    return this.queueCheckRun(true);
  }

  private queueCheckRun(shared: boolean): Promise<CheckRun> {
    if (this.checkQueued === undefined) {
      let start!: () => void;
      let settle!: (o: CheckRun) => void;
      const run = new Promise<CheckRun>((resolve) => {
        start = () => resolve(this.beginCheckRun());
        settle = (o) => resolve(o);
      });
      this.checkQueued = { run, start, settle, shared };
    } else if (shared) {
      this.checkQueued.shared = true;
    }
    return this.checkQueued.run;
  }

  get reentry(): ReentryStatus {
    const q = this.reentryQueued;
    return { ...this.reentryCalls, queuedRuns: q.runs, queuedFailures: q.failures, queuedNotRun: q.notRun, ...(q.lastFailure !== undefined ? { lastQueuedFailure: q.lastFailure } : {}) };
  }

  private readonly runWaits = new Set<RunWait>();

  private insideRuns(): Map<RunKind, unknown> {
    const runs = new Map<RunKind, unknown>();
    const attempt = checkRunScope.getStore();
    if (attempt !== undefined && attempt === this.checkInFlightRun?.attempt) runs.set("check", attempt);
    const chain = reconcileRunScope.getStore();
    if (chain !== undefined && chain === this.chainRunNow) runs.set("chain", chain);
    const feed = feedRunScope.getStore();
    if (feed?.publishing === true) runs.set("feed", feed);
    const pull = pullWaitScope.getStore();
    if (pull?.waiting === true) runs.set("pull", pull);
    const versions = versionWaitScope.getStore();
    if (versions?.waiting === true) runs.set("versions", versions);
    return runs;
  }

  private stillWaits(kind: RunKind, mark: unknown): boolean {
    if (kind === "check") return mark === this.checkInFlightRun?.attempt;
    if (kind === "chain") return mark === this.chainRunNow;
    if (kind === "feed") return (mark as FeedRunMark).publishing;
    return (mark as WaitMark).waiting;
  }

  private waitsThroughRuns(kinds: readonly RunKind[], runs: ReadonlyMap<RunKind, unknown>): boolean {
    if (runs.size === 0) return false;
    const seen = new Set<RunKind>();
    const next: RunKind[] = [...kinds];
    for (let k = next.pop(); k !== undefined; k = next.pop()) {
      if (seen.has(k)) continue;
      seen.add(k);
      const to: RunKind[] = [];
      for (const w of this.runWaits) if (w.from === k && this.stillWaits(w.from, w.mark)) to.push(...w.to);
      for (const t of to) {
        if (runs.has(t)) return true;
        next.push(t);
      }
    }
    return false;
  }

  private async waitOn<T>(kinds: readonly RunKind[], p: Promise<T>, runs: ReadonlyMap<RunKind, unknown>): Promise<T> {
    if (runs.size === 0) return p;
    const waits = [...runs].map(([from, mark]): RunWait => ({ from, mark, to: kinds }));
    for (const w of waits) this.runWaits.add(w);
    try {
      return await p;
    } finally {
      for (const w of waits) this.runWaits.delete(w);
    }
  }

  private countQueuedRun<T>(run: Promise<T>, kind: string, failureOf: (o: T) => unknown = () => undefined, asRun = true): Promise<void> {
    if (asRun) this.reentryQueued.runs++;
    const failed = (e: unknown): void => {
      this.reentryQueued.failures++;
      this.reentryQueued.lastFailure = `${kind}: ${refreshFailureText(e)}`;
    };
    return run.then((o) => {
      const f = failureOf(o);
      if (f !== undefined) failed(f);
    }, failed);
  }

  private beginCheckRun(): Promise<CheckRun> {
    if (this.closing) return Promise.resolve({ erased: [], failure: new Error(CHECK_AFTER_CLOSE), versionPass: Promise.resolve() });
    const attempt: CheckAttempt = { abandoned: false, readOut: false, discarded: false, hostCalls: 0, published: [] };
    const limitMs = checkRunBounds.limitMs;
    let last = performance.now();
    const progress = (): void => {
      last = performance.now();
    };
    attempt.hostEnded = progress;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop!: (failure: Error | undefined) => void;
    const limit = new Promise<CheckRun>((resolve) => {
      stop = (failure) => {
        if (attempt.abandoned) return;
        attempt.abandoned = true;
        resolve(failure === undefined ? { erased: [...attempt.published], failure: undefined, versionPass: Promise.resolve() } : { erased: [], failure, versionPass: Promise.resolve() });
      };
      const check = (): void => {
        const idle = performance.now() - last;
        if (attempt.hostCalls > 0 || idle < limitMs) {
          timer = setTimeout(check, attempt.hostCalls > 0 ? limitMs : limitMs - idle);
          timer.unref?.();
          return;
        }
        stop(new Error(`checkErasures: a check run made no progress within ${limitMs} ms (no index read answered, no erasure's listeners settled) — the calls waiting on it fail, the next call starts a fresh run, and what the abandoned run reads or publishes later is discarded`));
      };
      timer = setTimeout(check, limitMs);
      timer.unref?.();
    });
    const run = Promise.race([inFreshScope({ check: attempt }, () => this.runCheck(attempt, progress)), limit]);
    this.checkInFlight = run;
    this.checkInFlightRun = { attempt, stop };
    const next = (o: CheckRun | undefined): void => {
      clearTimeout(timer);
      if (this.checkInFlight === run) {
        this.checkInFlight = undefined;
        this.checkInFlightRun = undefined;
      }
      const queued = this.checkQueued;
      this.checkQueued = undefined;
      if (queued === undefined) return;
      if (!queued.shared && (o === undefined || attempt.abandoned || o.failure !== undefined || this.closing)) {
        this.reentryQueued.notRun++;
        queued.settle(o ?? ABANDONED_CHECK_RUN);
        return;
      }
      if (this.closing) {
        queued.settle({ erased: [], failure: undefined, versionPass: Promise.resolve() });
        return;
      }
      if (attempt.abandoned && o !== undefined) {
        queued.settle(o);
        return;
      }
      queued.start();
      if (!queued.shared) void this.countQueuedRun(queued.run, "checkErasures", (r) => r.failure);
    };
    run.then(next, () => next(undefined));
    return run;
  }

  private async runCheck(attempt: CheckAttempt, progress: () => void): Promise<CheckRun> {
    const all = attempt.published;
    const MAX_PASSES = 32;
    let failure: unknown;
    let quiescent = false;
    const current = (): boolean => !attempt.abandoned;
    try {
      for (let pass = 0; pass < MAX_PASSES; pass++) {
        let erased: string[];
        attempt.readOut = true;
        this.attemptsReading.add(attempt);
        this.readOutWake?.();
        try {
          erased = await this.detector.checkOnce(current, progress);
        } catch (e) {
          attempt.readOut = false;
          this.attemptsReading.delete(attempt);
          if (attempt.abandoned) return ABANDONED_CHECK_RUN;
          this.versions?.notePublishFailure(e);
          failure = e;
          break;
        }
        attempt.readOut = false;
        this.attemptsReading.delete(attempt);
        if (attempt.abandoned) return ABANDONED_CHECK_RUN;
        if (erased.length === 0) {
          quiescent = true;
          break;
        }
        all.push(...erased);
      }
    } catch (e) {
      failure ??= e;
    }
    let versionPass: Promise<void>;
    try {
      versionPass = this.versions?.refreshPending() ?? Promise.resolve();
    } catch (e) {
      versionPass = Promise.reject(e);
    }
    versionPass.catch(() => {});
    if (failure === undefined && !quiescent) {
      failure = new Error(
        `checkErasures: still detecting erasures after ${MAX_PASSES} passes (${all.length} so far) — a listener keeps erasing; refusing to report a non-quiescent index as checked`,
      );
    }
    return { erased: all, failure, versionPass };
  }

  watch(opts: WatchOptions): void {
    if (this.closing) throw new Error(WATCH_AFTER_CLOSE);
    this.watcher?.close();
    const cfg: {
      dir: string;
      filename?: string;
      debounceMs?: number;
      pollMs?: number;
      onError?: (err: unknown) => void;
    } = { dir: opts.dir };
    if (opts.filename !== undefined) cfg.filename = opts.filename;
    if (opts.debounceMs !== undefined) cfg.debounceMs = opts.debounceMs;
    if (opts.pollMs !== undefined) cfg.pollMs = opts.pollMs;
    if (opts.onError !== undefined) cfg.onError = opts.onError;
    this.watcher = new IndexWatcher(cfg, () => this.checkErasuresThen(false));
    this.watcher.start();
  }

  _attachChangeFeed(follower: ChangeFeedFollower | undefined, unwired: ChangeFeedStatus | undefined): void {
    this.changeFollower = follower;
    this.changeUnwired = unwired;
  }

  _attachOwnReads(own: OwnCellBodySource | undefined, off: string): void {
    this.ownReads = own;
    this.ownReadsOff = off;
  }

  _attachWarmStart(wiring: { readonly client: WarmStart; readonly identity: string; readonly restore: WarmStartRestore } | undefined, off: string): void {
    this.warmStartWiring = wiring;
    this.warmStartOff = off;
  }

  get warmStart(): WarmStartStatus {
    const w = this.warmStartWiring;
    return w === undefined ? { mode: "not-wired", reason: this.warmStartOff } : { mode: "wired", restore: w.restore, lastTake: this.lastWarmTake };
  }

  async takeWarmStart(): Promise<TakeOutcome> {
    const w = this.warmStartWiring;
    if (w === undefined) return { ok: false, reason: `warm start is not wired: ${this.warmStartOff}` };
    if (this.closing) return { ok: false, reason: "the session is closed" };
    const coversThrough = this.changeFollower?.appliedCursor() ?? null;
    let bytes: Uint8Array;
    try {
      bytes = encodeIndexPart(this.warm.currentRows(), this.warm.embeddingSpace);
    } catch (e) {
      return { ok: false, reason: e instanceof IndexPartError ? `the index part could not be built: ${e.message}` : "the index part could not be built" };
    }
    const erasedBytes = this.versions?.erasedPayload();
    const parts = [{ name: INDEX_PART_NAME, bytes }, ...(erasedBytes !== undefined ? [{ name: ERASED_PART_NAME, bytes: erasedBytes }] : [])];
    const taking = takeSnapshot(w.client, { agentIdHash: w.identity, coversThrough, createdAt: new Date().toISOString(), parts, signal: this.takesAbort.signal });
    this.warmTakes.add(taking);
    const out = await taking.finally(() => this.warmTakes.delete(taking));
    this.lastWarmTake = out;
    return out;
  }

  get changeFeed(): ChangeFeedStatus {
    if (this.changeFollower === undefined) return this.changeUnwired ?? { mode: "not-wired", reason: "no change feed follower" };
    const by = this.ownReads?.stats;
    const ownReads: OwnReadsStatus = by === undefined ? { mode: "by-label", reason: this.ownReadsOff } : by.stopped !== null ? { mode: "by-label", reason: by.stopped } : { mode: "by-id", ...by };
    const rowsReturn: RowsReturnStatus = {
      runs: this.rowsReturnRuns,
      failures: this.rowsReturnFailures,
      ...(this.rowsReturnLastFailure !== undefined ? { lastFailure: this.rowsReturnLastFailure } : {}),
      ...(this.rowsReturnLastMs !== undefined ? { lastRunMs: this.rowsReturnLastMs } : {}),
    };
    return { mode: "following", ownReads, rowsReturn, ...this.changeFollower.status };
  }

  async syncChanges(): Promise<void> {
    if (this.changeFollower === undefined) {
      const st = this.changeFeed;
      throw new Error(`syncChanges: the change feed is ${st.mode}${st.mode === "not-wired" ? `: ${st.reason}` : ""}`);
    }
    const runs = this.insideRuns();
    if (runs.has("pull")) {
      this.reentryCalls.syncChanges++;
      return;
    }
    if (this.waitsThroughRuns(["pull"], runs)) {
      this.reentryCalls.syncChanges++;
      this.reentryCalls.cycles++;
      return;
    }
    const follower = this.changeFollower;
    await this.waitOn(["pull"], inFreshScope({}, () => follower.pull()), runs);
    const now = this.insideRuns();
    if (now.has("check") || now.has("versions")) {
      this.reentryCalls.syncChangesRowsBehind++;
      return;
    }
    if (this.waitsThroughRuns(["check", "versions"], now)) {
      this.reentryCalls.syncChangesRowsBehind++;
      this.reentryCalls.cycles++;
      return;
    }
    await this.waitOn(["check", "versions"], Promise.all([...this.rowsReturnReads]), now);
  }

  noteOwnWrite(receipt: { readonly cellId: string; readonly seq?: string; readonly commitment?: string }): void {
    this.changeFollower?.noteOwnWrite(receipt);
  }

  _attachPaths(by: (levers: PathLevers) => RankRetriever, passages: PassageSource | undefined): void {
    this.pathBy = by;
    this.passageSource = passages;
  }

  passagesByWords(question: string, wanted: Parameters<PassageSource>[1], opts?: AdmissionOpts): readonly Passage[] {
    return this.passageSource?.(question, wanted, opts) ?? [];
  }

  idsByName(): (name: string) => string | undefined {
    let loose: ReadonlyMap<string, string> | undefined;
    return (name) => {
      const id = name.trim();
      if (id === "" || this.labelMap.has(id)) return id === "" ? undefined : id;
      loose ??= new Map([...this.labelMap.keys()].map((its) => [nameKey(its), its]));
      return loose.get(nameKey(id));
    };
  }

  newerOf(cellId: string, opts: AdmissionOpts = {}): RankedHit | undefined {
    const idOf = this.idsByName(), now = inForceFor(cellId, (id) => idOf(this.stampLookup(id).replacedBy ?? "") ?? replacedBy(this.labelMap.get(id) ?? "", (name) => { const other = idOf(name); return other === id ? undefined : other; }));
    return now === undefined ? undefined : this.retriever.hitsOf(new Set([now]), opts)[0];
  }

  retrieverBy(levers: PathLevers): RankRetriever {
    const key = JSON.stringify(Object.entries(levers).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));
    if (key === "[]" || this.pathBy === undefined) return this.answerRetriever;
    const known = this.paths.get(key), path = known ?? this.pathBy(levers);
    this.paths.delete(key);
    this.paths.set(key, path);
    if (this.paths.size > MOST_PATHS) this.paths.delete(this.paths.keys().next().value!);
    return path;
  }

  _attachVersions(keeper: VersionKeeper): void {
    this.versions = keeper;
  }

  private ruleWork: { readonly done: Promise<void>; readonly stop: (until: number) => Promise<void> } | undefined;

  _attachRuleWork(work: { readonly done: Promise<void>; readonly stop: (until: number) => Promise<void> }): void {
    this.ruleWork = work;
  }

  _attachCascades(cascades: { readonly settled: (until: number) => Promise<void>; readonly shut: (until: number) => Promise<void> }): void {
    this.cascades = cascades;
  }
  private cascades: { readonly settled: (until: number) => Promise<void>; readonly shut: (until: number) => Promise<void> } | undefined;

  private hostOwedClose: (() => Promise<void>) | undefined;
  private hostOwedShut: (() => Promise<void>) | undefined;
  private hostOwedBegin: (() => void) | undefined;

  private stopOrders: (() => void) | undefined;
  _attachOrders(stop: () => void): void {
    this.stopOrders = stop;
  }

  _attachHostOwed(close: () => Promise<void>, shut?: () => Promise<void>, begin?: () => void): void {
    this.hostOwedClose = close;
    this.hostOwedShut = shut;
    this.hostOwedBegin = begin;
  }

  get versionStats(): VersionStats {
    const s = this.versions?.stats ?? { readmitted: 0, replaced: 0, rowsOwed: 0, rowFailures: 0, purgeFailures: 0, listingFailures: 0, listingMismatches: 0, feedRewrites: 0, passFailures: 0, publishFailures: 0, bodiesRefused: 0, readsOvertaken: 0, listingWithheld: 0, listingWithheldTotal: 0, listingReleased: 0, rowsAwaitingEvidence: 0, rowsBlockedByErasedEntry: 0, evidenceReads: 0, evidenceTimeouts: 0, evidenceMs: 0 };
    return this.standingHidden.answers > 0 ? { ...s, standingHidden: { ...this.standingHidden } } : s;
  }

  async _dropCachedBody(cellId: string, seq?: string): Promise<void> {
    const live = this.versions?.announced(cellId, seq) === true;
    this.ownReads?.supersede(cellId);
    this.bodies.supersede(cellId, seq);
    const behind = live ? this.announcedLive([cellId]) : Promise.resolve(true);
    await this.persistent?.supersede(cellId, seq);
    const applied = await behind;
    if (live) this.rowsReturn();
    if (!applied) throw new Error(`the change feed's line for ${cellId} is not applied: a purge of what was drawn from the version it replaced failed (counted in purgeFailures; retried at the next pull)`);
  }

  private rowsReturn(): void {
    if (this.changeStartPull || this.closing) return;
    const t0 = performance.now();
    const read: Promise<void> = inFreshScope({}, () => this.checkErasures())
      .then(
        () => undefined,
        (e: unknown) => {
          this.rowsReturnFailures++;
          this.rowsReturnLastFailure = refreshFailureText(e);
        },
      )
      .then(() => {
        this.rowsReturnRuns++;
        this.rowsReturnLastMs = performance.now() - t0;
        this.rowsReturnReads.delete(read);
      });
    this.rowsReturnReads.add(read);
  }

  private async settleCheckRuns(): Promise<void> {
    for (;;) {
      for (const a of this.attemptsReading) if (a.abandoned && a.readOut) a.discarded = true;
      const run = this.checkInFlight;
      const live = this.checkInFlightRun;
      if (run === undefined || live === undefined) break;
      if (live.attempt.readOut) {
        live.attempt.discarded = true;
        live.stop(undefined);
        await run;
        continue;
      }
      const wake = new Promise<void>((resolve) => {
        this.readOutWake = resolve;
      });
      await Promise.race([run, wake]);
      this.readOutWake = undefined;
    }
    await Promise.all([...this.rowsReturnReads]);
  }

  _changeStart(running: boolean): void {
    this.changeStartPull = running;
  }

  _readOutNow(): void {
    this.readOutWake?.();
  }

  private announcedLive(ids: readonly string[]): Promise<boolean> {
    if (ids.length === 0) return Promise.resolve(true);
    return this.versions?.announcedMoves(ids, !this.changeStartPull) ?? Promise.resolve(true);
  }

  async _dropCachedBodies(cells: readonly (readonly [cellId: string, seq?: string | undefined])[]): Promise<ReadonlyMap<string, unknown>> {
    const notDone = new Map<string, unknown>();
    const unlink: (readonly [string, string | undefined])[] = [];
    const moved = new Set<string>();
    for (const [cellId, seq] of cells) {
      try {
        const live = this.versions?.announced(cellId, seq) === true;
        this.ownReads?.supersede(cellId);
        this.bodies.supersede(cellId, seq);
        if (live) moved.add(cellId);
      } catch (e) {
        if (!notDone.has(cellId)) notDone.set(cellId, e);
        continue;
      }
      unlink.push([cellId, seq]);
    }
    const behind = this.announcedLive([...moved]);
    if (this.persistent !== undefined && unlink.length > 0) {
      try {
        await this.persistent.supersedeAll(unlink, (cellId, err) => {
          if (!notDone.has(cellId)) notDone.set(cellId, err);
        });
      } catch (e) {
        for (const [cellId] of unlink) if (!notDone.has(cellId)) notDone.set(cellId, e);
      }
    }
    if (!(await behind)) {
      const err = new Error("the change feed's lines are not applied: a purge of what was drawn from the versions they replaced failed (counted in purgeFailures; retried at the next pull)");
      for (const cellId of moved) if (!notDone.has(cellId)) notDone.set(cellId, err);
    }
    if (moved.size > 0) this.rowsReturn();
    return notDone;
  }

  _attachStateFileNames(names: StateFileNames): void {
    this.stateFiles = names;
  }

  get stateFileNames(): StateFileNames {
    return this.stateFiles;
  }

  _attachFeedClose(c: FeedClose): void {
    this.feedClose = c;
  }
  private feedClose: FeedClose | undefined;

  _attachWriterLocks(locks: HeldLocks | undefined): void {
    this.writerLocks = locks;
    if (locks !== undefined && this.reconcileCfg?.persisted === true) {
      this.withheldGuard = locks.stateDirs.find((s) => s.holds.includes("withheld set"))?.lock ?? locks.index;
    }
  }

  get writerLock(): WriterLockStatus {
    const l = this.writerLocks;
    if (l !== undefined) {
      const i = l.index;
      return {
        mode: "held", path: i.path, pid: i.holder.pid, host: i.holder.host, startedAt: i.holder.startedAt, sharedInProcess: i.sharedInProcess,
        ...(l.stateDirs.length > 0 ? { stateDirs: l.stateDirs.map((s) => ({ path: s.lock.path, holds: s.holds, sharedInProcess: s.lock.sharedInProcess })) } : {}),
      };
    }
    return this.writerLocksReleased ?? { mode: "opted-out" };
  }

  get erasureFeed(): ErasureFeedStatus {
    if (this.feedWatcher === undefined) return this.feedUnwired ?? { mode: "not-wired", reason: "no feed watcher" };
    return { mode: "watching", ...this.feedWatcher.status };
  }

  async checkFeed(): Promise<number> {
    if (this.feedWatcher === undefined) {
      const st = this.erasureFeed;
      throw new Error(`checkFeed: the erasure feed is ${st.mode}${st.mode === "not-wired" ? `: ${st.reason}` : ""}`);
    }
    const inside = feedRunScope.getStore();
    if (inside?.publishing === true) {
      this.reentryCalls.checkFeed++;
      this.queueFeedRun(this.feedWatcher, inside);
      return 0;
    }
    const runs = this.insideRuns();
    if (this.waitsThroughRuns(["feed"], runs)) {
      this.reentryCalls.checkFeed++;
      this.reentryCalls.cycles++;
      this.queueFeedRun(this.feedWatcher, { publishing: false, failed: false });
      return 0;
    }
    return this.waitOn(["feed"], this.feedWatcher.runOnce(), runs);
  }

  private feedQueued = false;

  private queueFeedRun(feed: FeedWatcher, origin: FeedRunMark): void {
    if (this.feedQueued) return;
    this.feedQueued = true;
    void feed.settled().then(() => {
      this.feedQueued = false;
      if (origin.failed || this.closing) {
        this.reentryQueued.notRun++;
        return;
      }
      return this.countQueuedRun(feed.runOnce(), "checkFeed");
    });
  }

  get ingestStats(): IngestStats {
    return this.warm.ingest;
  }

  get reconciliation(): ReconciliationStatus {
    if (this.reconcileCfg === undefined) return this.reconcileUnwired ?? { mode: "not-wired", reason: "no reconciliation configured" };
    return {
      mode: "configured", last: this.lastReconcile, withheld: [...this.withheldNow].sort(), persisted: this.reconcileCfg.persisted,
      ...(this.withheldFault !== undefined ? { storeFault: this.withheldFault } : {}),
      ...(this.withheldLoadFault !== undefined ? { loadFault: this.withheldLoadFault } : {}),
      ...(this.withheldForeign !== undefined ? { foreignState: this.withheldForeign } : {}),
    };
  }

  async release(cellId: string, reason: string): Promise<ReleaseOutcome> {
    if (typeof cellId !== "string" || cellId.length === 0) throw new TypeError("release: a cell id is required");
    if (typeof reason !== "string" || reason.trim().length === 0) throw new TypeError("release: a reason is required — the trail records who lifted a doubt and why");
    if (this.reconcileCfg === undefined) {
      const st = this.reconciliation;
      throw new Error(`release: reconciliation is ${st.mode}${st.mode === "not-wired" ? `: ${st.reason}` : ""}`);
    }
    const why = reason.trim();
    const run = this.reconcileChain.then(() => this.chainRun(() => this.runRelease(cellId, why)));
    if (this.insideChainRun()) {
      this.reentryCalls.release++;
      this.reconcileChain = this.countQueuedRun(run, "release");
      return { cellId, reason: why, outcome: "queued" };
    }
    const runs = this.insideRuns();
    if (this.waitsThroughRuns(["chain"], runs)) {
      this.reentryCalls.release++;
      this.reentryCalls.cycles++;
      this.reconcileChain = this.countQueuedRun(run, "release");
      return { cellId, reason: why, outcome: "queued" };
    }
    this.reconcileChain = run.catch(() => {});
    return this.waitOn(["chain"], run, runs);
  }

  private async runRelease(cellId: string, reason: string): Promise<ReleaseOutcome> {
    if (!this.withheldNow.has(cellId)) {
      this.audit?.recordRelease({ cellId, reason, outcome: "not-withheld" });
      return { cellId, reason, outcome: "not-withheld" };
    }
    this.withheldNow.delete(cellId);
    this.retriever.setWithheld(this.withheldNow);
    const persisted = await this.persistWithheld();
    const fault = this.withheldFault;
    this.audit?.recordRelease({ cellId, reason, outcome: "released", persisted, ...(fault !== undefined ? { storeFault: fault } : {}) });
    return { cellId, reason, outcome: "released", persisted, ...(fault !== undefined ? { fault } : {}) };
  }

  private async persistWithheld(): Promise<boolean> {
    const cfg = this.reconcileCfg;
    if (cfg === undefined) return false;
    if (this.closed) {
      this.withheldFault = "the session is closed: no write lands after its writer locks go — this change is in memory only";
      return false;
    }
    if (this.withheldGuard !== undefined && !this.withheldGuard.newestInProcess) {
      this.withheldFault = "a newer session on this index holds the withheld set (the hot swap): this change is in memory only — make it on the newer session";
      return false;
    }
    try {
      const save = cfg.withheld.save([...this.withheldNow].sort());
      this.withheldSaves.add(save);
      try {
        await save;
      } finally {
        this.withheldSaves.delete(save);
      }
      this.withheldFault = undefined;
      return cfg.persisted;
    } catch (e) {
      this.withheldFault = `withheld store write failed: ${e instanceof Error ? e.message : String(e)} — doubts are per process until a write succeeds`;
      return false;
    }
  }

  async _loadWithheld(): Promise<void> {
    const cfg = this.reconcileCfg;
    if (cfg === undefined) return;
    const file = cfg.withheld instanceof FileWithheldStore ? cfg.withheld : undefined;
    if (file !== undefined && this.writerLocks === undefined) {
      try {
        await file.probeWritable();
      } catch (pe) {
        this.withheldFault = `withheld store directory not writable at open: ${pe instanceof Error ? pe.message : String(pe)} — doubts are per process until a write succeeds`;
      }
    }
    try {
      const ids = await cfg.withheld.load();
      const writtenBy = file?.lastLoadedOwner;
      const self = file?.opts.owner;
      const foreign = typeof writtenBy === "string" && self !== undefined && writtenBy !== self ? writtenBy : undefined;
      const held = (ids ?? []).filter((id) => this.retriever.holds(id));
      const dropped = (ids ?? []).length - held.length;
      if (foreign !== undefined) this.withheldForeign = { writtenBy: foreign, adopted: held.length, dropped };
      if (ids !== undefined && ids.length > 0) {
        this.withheldNow = new Set(held);
        this.retriever.setWithheld(this.withheldNow);
        if (dropped > 0) {
          this.withheldLoadNote =
            foreign !== undefined
              ? `${dropped} persisted doubt(s) were written by another index (${foreign}) and name rows this index does not hold: dropped — they were that index's doubts, not rows this index held; a state directory belongs to one deployment`
              : file !== undefined && writtenBy === null
                ? `${dropped} persisted doubt(s) name rows this index does not hold: dropped — the file names no owner (written by a previous release), so they may have been another index's doubts rather than this index's stale rows`
                : file === undefined
                  ? `${dropped} persisted doubt(s) name rows this index does not hold: dropped — the store records no writer, so whose doubts they were is unknown`
                  : `${dropped} persisted doubt(s) named rows this index no longer holds: dropped`;
        }
      }
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      let quarantined: string | undefined;
      try {
        quarantined = await cfg.withheld.quarantine?.();
      } catch (qe) {
        quarantined = undefined;
        this.withheldFault = `withheld store: the unreadable file could not be quarantined: ${qe instanceof Error ? qe.message : String(qe)}`;
      }
      this.withheldLoadFault = `withheld store unreadable at open: ${why} — every doubt held before this open is LOST${quarantined !== undefined ? ` (file moved to ${quarantined})` : ""}; every candidate is re-checked, and evidence re-raises a doubt only for a row still named as a candidate`;
      this.withheldLoadFaultOnce = this.withheldLoadFault;
      this.audit?.recordWithheldLost({ reason: this.withheldLoadFault, ...(quarantined !== undefined ? { quarantined } : {}) });
    }
  }

  readonly _onWithheldErased = async (cellId: string): Promise<void> => {
    if (!this.withheldNow.delete(cellId)) return;
    this.retriever.setWithheld(this.withheldNow);
    const persisted = await this.persistWithheld();
    this.audit?.recordWithheldErased({ cellId, persisted, ...(this.withheldFault !== undefined ? { storeFault: this.withheldFault } : {}) });
  };

  async reconcile(): Promise<ReconcileSummary> {
    if (this.reconcileCfg === undefined) {
      const st = this.reconciliation;
      throw new Error(`reconcile: reconciliation is ${st.mode}${st.mode === "not-wired" ? `: ${st.reason}` : ""}`);
    }
    const cfg = this.reconcileCfg;
    if (this.insideChainRun()) {
      this.reentryCalls.reconcile++;
      this.queueReconcileRun(cfg);
      return reconcileNotRun();
    }
    const runs = this.insideRuns();
    if (this.waitsThroughRuns(["chain"], runs)) {
      this.reentryCalls.reconcile++;
      this.reentryCalls.cycles++;
      this.queueReconcileRun(cfg);
      return reconcileNotRun();
    }
    if (this.closing) throw new Error(RECONCILE_AFTER_CLOSE);
    const run = this.reconcileChain.then(() => this.chainRun(() => this.runReconcile(cfg)));
    this.reconcileChain = run.catch(() => {});
    return this.waitOn(["chain"], run, runs);
  }

  private chainRunNow: ChainRunMark | undefined;
  private reconcileQueued = false;
  private chainCut = false;

  private chainRun<T>(fn: () => Promise<T>): Promise<T> {
    const mark: ChainRunMark = { failed: false };
    this.chainRunNow = mark;
    const done = (): void => {
      if (this.chainRunNow === mark) this.chainRunNow = undefined;
    };
    return inFreshScope({ chain: mark, phase: {} }, fn).then(
      (v) => {
        done();
        return v;
      },
      (e: unknown) => {
        mark.failed = true;
        done();
        throw e;
      },
    );
  }

  private insideChainRun(): boolean {
    const mark = reconcileRunScope.getStore();
    return mark !== undefined && mark === this.chainRunNow;
  }

  private queueReconcileRun(cfg: ResolvedReconcile): void {
    if (this.reconcileQueued) return;
    this.reconcileQueued = true;
    const origin = this.chainRunNow;
    this.reconcileChain = this.reconcileChain.then(() => {
      this.reconcileQueued = false;
      if (origin?.failed === true) {
        this.reentryQueued.notRun++;
        return undefined;
      }
      return this.countQueuedRun(this.chainRun(() => this.runReconcile(cfg)), "reconcile");
    });
  }

  private async runReconcile(cfg: ResolvedReconcile): Promise<ReconcileSummary> {
    if (this.chainCut) return reconcileCut();
    const listedCandidates = await cfg.candidates();
    if (this.chainCut) return reconcileCut();
    const seenIds = new Set<string>();
    const all = listedCandidates.filter((c) => (seenIds.has(c.cellId) ? false : (seenIds.add(c.cellId), true)));
    const held = all.filter((c) => this.retriever.holds(c.cellId));
    const notes: string[] = [];
    if (all.length < listedCandidates.length) notes.push(`${listedCandidates.length - all.length} duplicate candidate(s) ignored (first occurrence kept)`);
    if (held.length < all.length) notes.push(`${all.length - held.length} candidate(s) name rows this index does not hold: skipped`);
    let method: ReconcileSummary["method"] = "none";
    const decisions: ReconcileDecision[] = [];
    let deferred = 0;
    let entries: ReadonlyMap<string, IndexEntry> | undefined;
    try {
      const listed = await cfg.substrate.readIndex();
      entries = new Map(listed.map((e) => [e.cellId.toLowerCase(), e] as const));
    } catch {
      entries = undefined;
    }
    if (this.chainCut) return reconcileCut();
    let listingComplete = false;
    if (entries === undefined && cfg.listing && cfg.substrate.listVersionsPage !== undefined) {
      const substrate = cfg.substrate;
      const listing = await collectListing((after) => (this.chainCut ? Promise.reject(new Error("the session is closed")) : substrate.listVersionsPage!(after)));
      if (this.chainCut) return reconcileCut();
      if (listing.complete) {
        listingComplete = true;
        method = "listing";
        for (const c of held) decisions.push(decideFromListing(c as ListingCandidate, listing));
      } else {
        notes.push(`the version listing was incomplete (${listing.incompleteReason ?? "no reason given"}): probed instead; it ends nothing`);
      }
    }
    if (entries !== undefined) {
      method = "index";
      for (const c of held) decisions.push(decideFromIndex(c, entries));
    } else if (!listingComplete) {
      method = "recall";
      const probed = held.slice(0, Math.max(0, cfg.maxProbes));
      deferred = held.length - probed.length;
      for (const c of probed) {
        if (c.probe === undefined || c.probe.trim().length === 0) {
          decisions.push(decideFromProbe(c, undefined));
          continue;
        }
        let r: ProbeResult;
        try {
          if (cfg.substrate.recallByQueryWithMeta !== undefined) {
            const a = await cfg.substrate.recallByQueryWithMeta(c.probe);
            r = { ok: true, cap: cfg.recallCap, ...a };
          } else {
            r = { ok: true, bodies: await cfg.substrate.recallByQuery(c.probe), cap: cfg.recallCap };
          }
        } catch (e) {
          r = { ok: false, reason: e instanceof Error ? e.message : String(e) };
        }
        if (this.chainCut) return reconcileCut();
        decisions.push(decideFromProbe(c, r));
      }
    }
    const erased = decisions.filter((d) => d.verdict === "erased").map((d) => d.cellId);
    const suspect = decisions.filter((d) => d.verdict === "suspect").map((d) => d.cellId);
    const live = decisions.filter((d) => d.verdict === "live").map((d) => d.cellId);
    const restored = live.filter((id) => this.withheldNow.has(id));
    const next = new Set(this.withheldNow);
    for (const id of live) next.delete(id);
    for (const id of erased) next.delete(id);
    for (const id of suspect) next.add(id);
    this.withheldNow = next;
    this.retriever.setWithheld(next);
    const persisted = await this.persistWithheld();
    if (erased.length > 0) await this.bus.publish(erased);
    if (restored.length > 0) notes.push(`${restored.length} withheld row(s) RESTORED: found again on the substrate`);
    let loadFault: string | undefined;
    let loadNote: string | undefined;
    if (this.withheldLoadFaultOnce !== undefined) {
      loadFault = this.withheldLoadFaultOnce;
      notes.push(loadFault);
      this.withheldLoadFaultOnce = undefined;
    }
    if (this.withheldLoadNote !== undefined) {
      loadNote = this.withheldLoadNote;
      notes.push(loadNote);
      this.withheldLoadNote = undefined;
    }
    const storeFault = this.withheldFault;
    if (!persisted && cfg.persisted && storeFault !== undefined) notes.push(storeFault);
    const summary = summarize(method, decisions, deferred, notes);
    this.audit?.recordReconcile({ method, checked: summary.checked, live: summary.live, erased, suspect, restored, unverifiable: summary.unverifiable, deferred, withheld: [...this.withheldNow].sort(), persisted, ...(storeFault !== undefined ? { storeFault } : {}), ...(loadFault !== undefined ? { loadFault } : {}), ...(loadNote !== undefined ? { loadNote } : {}) });
    this.lastReconcile = summary;
    return summary;
  }

  async flush(): Promise<void> {
    await this.warm.flush();
  }

  close(): Promise<void> {
    const runs = this.insideRuns();
    const kinds = this.closeWaits();
    const direct = kinds.some((k) => runs.has(k));
    const through = !direct && this.waitsThroughRuns(kinds, runs);
    const run = (this.closeRun ??= this.runClose());
    if (!direct && !through) return run;
    this.reentryCalls.close++;
    if (through) this.reentryCalls.cycles++;
    void this.countQueuedRun(run, "close", () => undefined, false);
    return Promise.resolve();
  }

  private closeRun: Promise<void> | undefined;

  private closeWaits(): RunKind[] {
    return ["check", "chain", "feed", "pull", "versions"];
  }

  private async runClose(): Promise<void> {
    this.hostOwedBegin?.();
    const until = performance.now() + hostPhaseMs() + CLOSE_LANDING_MS;
    this.stopIndexRefresh();
    this.stopOrders?.();
    this.closing = true;
    this.versions?.beginClose(until);
    this.retriever.fence();
    this.bodies.fence();
    this.persistent?.fence();
    this.closeAbort.abort();
    const indexWatcher = this.watcher;
    indexWatcher?.close();
    this.watcher = undefined;
    this.feedWatcher?.close();
    this.changeFollower?.close();
    if (this.changeFollower !== undefined) await settledBy(this.changeFollower.settled(), until);
    await this.settleCheckRuns();
    const feedClose = this.feedClose;
    await settledUnlessStalled(this.feedWatcher?.settled() ?? Promise.resolve(), () => feedClose?.progressAt ?? 0);
    await indexWatcher?.settled();
    await this.refreshRun;
    for (let chain = this.reconcileChain; ; chain = this.reconcileChain) {
      if (!(await settledBy(chain, until))) {
        this.chainCut = true;
        break;
      }
      if (chain === this.reconcileChain) break;
    }
    const ruleWork = this.ruleWork;
    if (ruleWork !== undefined) {
      await settledBy(ruleWork.done, until);
      await ruleWork.stop(until);
    }
    await this.hostOwedClose?.();
    await this.versions?.settlePasses(until);
    await this.cascades?.settled(until);
    this.closed = true;
    await Promise.allSettled([...this.withheldSaves]);
    if (!(await settledBy(Promise.allSettled([...this.warmTakes]), until - CLOSE_LANDING_MS))) {
      this.takesAbort.abort();
      await settledBy(Promise.allSettled([...this.warmTakes]), Math.max(until, performance.now() + CLOSE_LANDING_MS / 2));
    }
    await this.standingWiring?.fence.settle();
    await this.feedClose?.fence.settle();
    await this.cascades?.shut(until);
    await this.hostOwedShut?.();
    await this.persistent?.settleWrites();
    await this.warm.shutDisk();
    await this.versions?.shutRecordAfterClose();
    const l = this.writerLocks;
    if (l !== undefined) {
      this.writerLocks = undefined;
      this.writerLocksReleased = { mode: "released", path: l.index.path, ...(l.stateDirs.length > 0 ? { stateDirs: l.stateDirs.map((s) => ({ path: s.lock.path, holds: s.holds })) } : {}) };
      await releaseLocks(l);
    }
  }

  get indexRefresh(): IndexRefreshStatus {
    const everyMs = this.refreshEveryMs;
    if (everyMs === undefined) return { mode: "off", reason: this.refreshOff };
    return {
      mode: this.refreshTimer !== undefined ? "on" : "stopped",
      everyMs,
      runs: this.refreshRuns,
      failures: this.refreshFailures,
      consecutiveFailures: this.refreshFailingRuns,
      skipped: this.refreshSkipped,
      ...(this.refreshLastFailure !== undefined ? { lastFailure: this.refreshLastFailure } : {}),
      ...(this.refreshLastRunMs !== undefined ? { lastRunMs: this.refreshLastRunMs } : {}),
    };
  }

  _startIndexRefresh(plan: { readonly everyMs: number } | { readonly off: string }): MemorySession {
    if ("off" in plan) {
      this.refreshOff = plan.off;
      return this;
    }
    if (this.refreshEveryMs !== undefined) return this;
    if (this.closing) {
      this.refreshOff = "not started: close() had begun when the open completed";
      return this;
    }
    this.refreshEveryMs = plan.everyMs;
    const timer = setInterval(() => this.refreshTick(), plan.everyMs);
    timer.unref?.();
    this.refreshTimer = timer;
    const everyMs = plan.everyMs;
    const listedOf = (cellId: string): { readonly seq: string | null; readonly commitment: string } | undefined => this.versions?.listedVersionWithin(cellId, 2 * everyMs);
    const persistent = this.persistent;
    const stands = (cellId: string): boolean => this.versions?.copyStands(cellId) === true;
    const out = (cellId: string): boolean => this.versions?.recallUnanswered(cellId) === true;
    const missed = (cellId: string): void => this.versions?.askMissed(cellId);
    persistent?.boundUnstated({ ms: plan.everyMs, listedOf, stands, out, missed });
    this.bodies.boundUnstated({ ms: plan.everyMs, listedOf, stands, out, missed, ...(persistent !== undefined ? { heldSince: (b: RecalledBody) => persistent.fetchedAtOfServed(b) } : {}) });
    this.versions?.armListingRetry(plan.everyMs, () => this.checkErasuresThen(true));
    return this;
  }

  private refreshTick(): void {
    if (this.refreshTimer === undefined) return;
    if (this.refreshRun !== undefined) {
      this.refreshSkipped++;
      this.refreshOwed = true;
      return;
    }
    const run: Promise<void> = Promise.resolve()
      .then(async () => {
        if (this.refreshTimer === undefined) return;
        const t0 = performance.now();
        try {
          await this.checkErasuresThen(false);
          this.refreshFailingRuns = 0;
        } catch (e) {
          this.refreshFailures++;
          this.refreshFailingRuns++;
          this.refreshLastFailure = refreshFailureText(e);
        }
        this.refreshRuns++;
        this.refreshLastRunMs = performance.now() - t0;
      })
      .catch((e: unknown) => {
        this.refreshFailures++;
        this.refreshFailingRuns++;
        this.refreshLastFailure = refreshFailureText(e);
      })
      .finally(() => {
        if (this.refreshRun === run) this.refreshRun = undefined;
        if (this.refreshOwed) {
          this.refreshOwed = false;
          this.refreshTick();
        }
      });
    this.refreshRun = run;
  }

  private stopIndexRefresh(): void {
    if (this.refreshTimer !== undefined) clearInterval(this.refreshTimer);
    this.refreshTimer = undefined;
  }
}

export async function openMemorySession(opts: OpenMemorySessionOptions): Promise<MemorySession> {
  const refresh = refreshPlan(opts.refreshMs);
  openSettleBound(opts.openSettleMs);
  const entitlement = await checkEntitlement(entitlementSource(opts), {
    ...(opts.entitlementTimeoutMs !== undefined ? { timeoutMs: opts.entitlementTimeoutMs } : {}),
    ...(opts.entitlementAttempts !== undefined ? { attempts: opts.entitlementAttempts } : {}),
  });
  const plan = planStateFiles(opts), waitMs = opts.writerLock === undefined || opts.writerLock === false ? 0 : opts.writerLock.waitMs;
  if (!(waitMs >= 0)) throw new RangeError("openMemorySession: writerLock.waitMs must be a number of milliseconds from 0 on");
  if (opts.writerLock === false) return (await openMemorySessionLocked(opts, plan, undefined, entitlement))._startIndexRefresh(refresh);
  const indexDir = await canonicalLockDir(opts.store.dir), lock = (dir: string): Promise<WriterLock> => acquireWriterLockWithin(dir, waitMs, { owner: indexDir });
  const locks: HeldLocks = { index: await lock(opts.store.dir), stateDirs: [] };
  let session: MemorySession;
  try {
    for (const g of await stateDirsOutside(plan, indexDir)) locks.stateDirs.push({ lock: await lock(g.dir), holds: g.holds });
    session = await openMemorySessionLocked(opts, plan, locks, entitlement);
  } catch (e) {
    await releaseLocks(locks);
    throw e;
  }
  return session._startIndexRefresh(refresh);
}

function refreshPlan(v: unknown): { readonly everyMs: number } | { readonly off: string } {
  const ms = v === undefined ? DEFAULT_REFRESH_MS : v;
  if (typeof ms !== "number" || Number.isNaN(ms) || ms < 0) {
    throw new RangeError(`openMemorySession: refreshMs must be 0 (off), a positive number of milliseconds, or Infinity (off), got ${typeof ms === "number" ? String(ms) : typeof ms}`);
  }
  if (ms === 0) return { off: "refreshMs is 0: no timer reads the index; changes arrive through checkErasures(), watch() or a feed" };
  if (ms === Number.POSITIVE_INFINITY) return { off: "refreshMs is Infinity: no timer reads the index; changes arrive through checkErasures(), watch() or a feed" };
  return { everyMs: Math.min(Math.max(Math.floor(ms), 1), MAX_REFRESH_TIMER_MS) };
}

export function openSettleBound(v: unknown): number {
  const ms = v === undefined ? OPEN_TEXTS_BOUND_MS : v;
  if (typeof ms !== "number" || Number.isNaN(ms) || ms < 0) {
    throw new RangeError(`openMemorySession: openSettleMs must be 0 (no wait) or a positive number of milliseconds, got ${typeof ms === "number" ? String(ms) : typeof ms}`);
  }
  return Math.min(Math.floor(ms), MAX_REFRESH_TIMER_MS);
}

function refreshFailureText(e: unknown): string {
  try {
    return e instanceof Error ? e.message : String(e);
  } catch {
    return "a failure whose message could not be read";
  }
}

interface CheckRun {
  readonly erased: readonly string[];
  readonly failure: unknown;
  readonly versionPass: Promise<void>;
}

const ABANDONED_CHECK_RUN: CheckRun = { erased: [], failure: undefined, versionPass: Promise.resolve() };

interface CheckAttempt {
  abandoned: boolean;
  readOut: boolean;
  discarded: boolean;
  readonly published: string[];
  hostCalls: number;
  hostEnded?: () => void;
  hostUntil?: number;
}

interface HostPhase {
  until?: number;
}

interface PassAttempt {
  abandoned: boolean;
  listingOut: boolean;
}

const checkRunScope = new AsyncLocalStorage<CheckAttempt | undefined>();

const pullWaitScope = new AsyncLocalStorage<WaitMark | undefined>();

interface WaitMark {
  waiting: boolean;
}

interface ChainRunMark {
  failed: boolean;
}

const reconcileRunScope = new AsyncLocalStorage<ChainRunMark | undefined>();

interface FeedRunMark {
  publishing: boolean;
  failed: boolean;
}

const feedRunScope = new AsyncLocalStorage<FeedRunMark | undefined>();

type RunKind = "check" | "chain" | "feed" | "pull" | "versions";

interface RunWait {
  readonly from: RunKind;
  readonly mark: unknown;
  readonly to: readonly RunKind[];
}

const versionWaitScope = new AsyncLocalStorage<WaitMark | undefined>();

const hostPhaseScope = new AsyncLocalStorage<HostPhase | undefined>();

interface RunFrame {
  readonly check?: CheckAttempt;
  readonly chain?: ChainRunMark;
  readonly feed?: FeedRunMark;
  readonly pull?: WaitMark;
  readonly versions?: WaitMark;
  readonly phase?: HostPhase;
}

function inFreshScope<T>(frame: RunFrame, fn: () => T): T {
  return checkRunScope.run(frame.check, () =>
    reconcileRunScope.run(frame.chain, () =>
      feedRunScope.run(frame.feed, () => pullWaitScope.run(frame.pull, () => versionWaitScope.run(frame.versions, () => hostPhaseScope.run(frame.phase, fn)))),
    ),
  );
}

function whileWaitedOn<T>(scope: AsyncLocalStorage<WaitMark | undefined>, fn: () => T): T {
  const mark: WaitMark = { waiting: true };
  const end = (): void => {
    mark.waiting = false;
  };
  let out: T;
  try {
    out = scope.run(mark, fn);
  } catch (e) {
    end();
    throw e;
  }
  if (out instanceof Promise) out.then(end, end);
  else end();
  return out;
}

const CHECK_AFTER_CLOSE = "checkErasures: close() has begun — no check run starts (a run close() does not wait on would apply its index read without the session's locks)";

const RECONCILE_AFTER_CLOSE = "reconcile: close() has begun — no reconcile run starts (a run close() does not wait on would publish its erasures and write without the session's locks)";
const STANDING_AFTER_CLOSE = "standing: close() has begun — nothing is read or recorded (a record close() does not wait on would be written without the session's locks)";
const WATCH_AFTER_CLOSE = "watch: close() has begun — no index watcher is armed (its runs could only reject: no check run starts from close())";
const WARM_AFTER_CLOSE = "warmBodies: close() has begun — no body is fetched or written at rest (a write close() does not wait on would land without the session's locks)";

function reconcileNotRun(): ReconcileSummary {
  return {
    method: "none",
    checked: 0,
    live: 0,
    erased: 0,
    suspect: 0,
    unverifiable: 0,
    deferred: 0,
    decisions: [],
    notes: ["NOT RUN: reconcile() was called from inside a reconcile or release run (an erasure listener of it, or work it waits on), or from a run that one waits on (b17b), and waiting would wait on itself — nothing was reconciled for this call; one more run is queued after the run in progress (reentry.reconcile)"],
  };
}

function reconcileCut(): ReconcileSummary {
  return { ...reconcileNotRun(), notes: ["NOT FINISHED: the session closed before this run had its answers — nothing of it was applied or written; the next reconcile() reads them again"] };
}

function inPullWait(hooks: ChangeFeedHooks): ChangeFeedHooks {
  const out: Record<string, unknown> = {};
  for (const [key, f] of Object.entries(hooks)) {
    out[key] = typeof f === "function" ? (...args: unknown[]): unknown => whileWaitedOn(pullWaitScope, () => (f as (...a: unknown[]) => unknown)(...args)) : f;
  }
  return out as unknown as ChangeFeedHooks;
}

function entitlementSource(opts: OpenMemorySessionOptions): SubscriptionSource | undefined {
  if (opts.entitlement !== undefined) return opts.entitlement;
  const port = opts.port as Partial<SubscriptionSource>;
  return typeof port.status === "function" ? (opts.port as unknown as SubscriptionSource) : undefined;
}

const WRITE_STALL_MS = 4_000;
class WriteFence {
  private shut = false;
  get isShut(): boolean {
    return this.shut;
  }
  private readonly inFlight = new Set<Promise<unknown>>();
  private movedAt = 0;
  private readonly oneEnded: (() => void)[] = [];
  over = false;
  refused = 0;
  run<T>(op: () => Promise<T>): Promise<T> {
    if (this.shut) {
      this.refused++;
      return Promise.reject(new SessionClosedError("a store write after close()"));
    }
    const p = op();
    this.inFlight.add(p);
    const done = (): void => {
      this.inFlight.delete(p);
      this.beat();
      for (const heard of this.oneEnded.splice(0)) heard();
    };
    p.then(done, done);
    return p;
  }
  beat(): void {
    this.movedAt = performance.now();
  }
  async shutNow(until = Infinity): Promise<void> {
    this.shut = true;
    while (this.inFlight.size > 0) {
      const left = Math.max(until, this.movedAt + WRITE_STALL_MS) - performance.now();
      if (left <= 0) break;
      await settledBy(new Promise<void>((resolve) => this.oneEnded.push(resolve)), performance.now() + Math.min(left, 2 ** 30));
    }
    this.over = true;
  }
  async settle(): Promise<void> {
    for (;;) {
      while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (this.inFlight.size === 0) break;
    }
    this.shut = true;
  }
}

interface FeedClose {
  readonly fence: WriteFence;
  progressAt: number;
}

function fencedCursor(c: FeedCursorStore, fence: WriteFence): FeedCursorStore {
  return { load: () => c.load(), save: (cursor) => fence.run(() => c.save(cursor)).catch((e: unknown) => (e instanceof SessionClosedError ? undefined : Promise.reject(e))) };
}

async function settledUnlessStalled(p: Promise<unknown>, progressAt: () => number): Promise<boolean> {
  const began = performance.now();
  let settled = false;
  const done = p.then(
    () => void (settled = true),
    () => void (settled = true),
  );
  for (;;) {
    const left = checkRunBounds.limitMs - (performance.now() - Math.max(began, progressAt()));
    if (left <= 0) return settled;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([done, new Promise<void>((resolve) => (timer = setTimeout(resolve, left)))]).finally(() => clearTimeout(timer));
    if (settled) return true;
  }
}

async function settledBy(p: Promise<unknown>, until: number): Promise<boolean> {
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = p.then(
    () => void (settled = true),
    () => void (settled = true),
  );
  const left = until - performance.now();
  if (left > 0) await Promise.race([done, new Promise<void>((resolve) => (timer = setTimeout(resolve, left)))]).finally(() => clearTimeout(timer));
  else await Promise.race([done, Promise.resolve()]);
  return settled;
}

async function boundedByLimit(p: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, checkRunBounds.limitMs);
    timer.unref?.();
  });
  await Promise.race([p.then(() => undefined, () => undefined), limit]).finally(() => clearTimeout(timer));
}

function boundedInStep(s: DerivedStoreWiring): DerivedStoreWiring {
  const call = <T>(what: string, f: () => T | Promise<T>): Promise<T> => {
    let p: Promise<T>;
    try {
      p = Promise.resolve(f());
    } catch (e) {
      p = Promise.reject(e);
    }
    return stepBounded(p, `the derived store's ${what} was not answered`);
  };
  const members: { readonly [K in keyof DerivedStoreWiring]-?: DerivedStoreWiring[K] | undefined } = {
    onSourceErased: (cellId) => call("onSourceErased", () => s.onSourceErased(cellId)),
    cascade: s.cascade !== undefined ? (cellId: string, why?: string, at?: string) => call("cascade", () => s.cascade!(cellId, why, at)) : undefined,
    keepsOrders: s.keepsOrders,
    noteOrders: s.noteOrders !== undefined ? (cellIds: readonly string[]) => call("noteOrders", () => s.noteOrders!(cellIds)) : undefined,
    lineageOf: s.lineageOf !== undefined ? (cellId: string) => s.lineageOf!(cellId) : undefined,
    retirements: s.retirements !== undefined ? () => s.retirements!() : undefined,
    list: s.list !== undefined ? () => call("list", () => s.list!()) : undefined,
    verify: s.verify !== undefined ? (cellId: string) => call("verify", () => s.verify!(cellId)) : undefined,
    ruleCheck: s.ruleCheck !== undefined ? (input: RuleCheckInput) => call("ruleCheck", () => s.ruleCheck!(input)) : undefined,
    foundByMark: s.foundByMark !== undefined ? (index: readonly IndexEntry[]) => s.foundByMark!(index) : undefined,
    watchOrders: s.watchOrders !== undefined ? (watcher: (cellIds: readonly string[], erased: boolean) => void) => s.watchOrders!(watcher) : undefined,
  };
  return Object.fromEntries(Object.entries(members).filter(([, f]) => f !== undefined)) as unknown as DerivedStoreWiring;
}

function versionOrder(a: string, b: string): "same" | "newer" | "older" | undefined {
  const [sa, ca] = [a.slice(0, a.indexOf(":")), a.slice(a.indexOf(":") + 1)];
  const [sb, cb] = [b.slice(0, b.indexOf(":")), b.slice(b.indexOf(":") + 1)];
  const numbers = /^\d+$/.test(sa) && /^\d+$/.test(sb);
  if (ca === cb && (!numbers || BigInt(sa) === BigInt(sb))) return "same";
  if (!numbers || BigInt(sa) === BigInt(sb)) return undefined;
  return BigInt(sa) > BigInt(sb) ? "newer" : "older";
}

async function releaseLocks(l: HeldLocks): Promise<void> {
  for (const s of [...l.stateDirs].reverse()) await s.lock.release();
  await l.index.release();
}

function namedIdentity(id: string | undefined): string | undefined {
  return typeof id === "string" && /^[0-9a-fA-F]{64}$/.test(id) ? id.toLowerCase() : undefined;
}

function ownCellEventsAdvertised(entitlement: Entitlement): boolean {
  const events = parseServerFeatures(entitlement.status ?? {}).events;
  return events.kind === "available" && events.value.ownCellEvents;
}

function ownReadsPlan(opts: OpenMemorySessionOptions, entitlement: Entitlement): { readonly reader: OwnCellReader } | { readonly reason: string } {
  const cf = opts.changeFeed;
  if (cf === undefined || cf === false) return { reason: "no change feed: only a cell the feed announces is read by id" };
  if (cf.ownReads === false) return { reason: "opted out (changeFeed.ownReads: false)" };
  const port = opts.port;
  if (port.recallOwn === undefined) return { reason: "the port offers no read by id (recallOwn)" };
  if (cf.ownReads !== true && !ownCellEventsAdvertised(entitlement)) {
    return { reason: "own-cell events are not advertised: reads by id run only where the server advertises them" };
  }
  return { reader: { recallOwn: (cellId) => port.recallOwn!(cellId) } };
}

async function refusedByErasedRecord(entries: readonly IndexEntry[], erased: ErasedRecord, readsCurrentOf: (cellId: string) => boolean, store: EncryptedIndexStore, space: { readonly modelId: string; readonly dim: number }): Promise<Set<string>> {
  const out = new Set<string>();
  let prior: Map<string, Set<string>> | undefined;
  let priorRead = false;
  for (const e of entries) {
    if (e.forgotten || readsCurrentOf(e.cellId)) continue;
    const verdict = erased.blocks(e.cellId, tieOfEntry(e));
    if (verdict === undefined) continue;
    if (verdict === "unknown") {
      if (!priorRead) {
        priorRead = true;
        try {
          const r = await store.load(space);
          if (r.state === "loaded") {
            prior = new Map();
            for (const row of r.rows) {
              let set = prior.get(row.cellId);
              if (set === undefined) prior.set(row.cellId, (set = new Set()));
              set.add(row.sourceHashHex);
            }
          }
        } catch {
          prior = undefined;
        }
      }
      if (prior?.get(e.cellId)?.has(sourceHash(e.label)) === true) continue;
    }
    out.add(e.cellId);
  }
  return out;
}

async function restoreIndexRows(ws: WarmStart, store: EncryptedIndexStore, space: { readonly modelId: string; readonly dim: number }, identity: string): Promise<WarmStartRestore> {
  let local: Awaited<ReturnType<EncryptedIndexStore["load"]>>;
  try {
    local = await store.load(space);
  } catch {
    return { outcome: "cold", reason: "the local index could not be read (its key): the build decides" };
  }
  if (local.state === "loaded") return { outcome: "skipped", reason: "a local index for this embedding space is present" };
  const r = await restoreOrCold(ws, { agentIdHash: identity });
  if (r.mode === "cold") return { outcome: "cold", reason: r.reason };
  const part = r.parts.get(INDEX_PART_NAME);
  if (part === undefined) return { outcome: "cold", reason: `the snapshot carries no ${INDEX_PART_NAME} part` };
  const d = decodeIndexPart(part, space);
  if (!d.ok) return { outcome: "cold", reason: `the snapshot's index part did not verify: ${d.reason}` };
  try {
    await store.save(d.rows, space);
  } catch {
    return { outcome: "cold", reason: "the restored rows could not be written to the local index" };
  }
  const erasedPart = r.parts.get(ERASED_PART_NAME);
  let erasedRecord: "restored" | "undecodable: written incomplete" | "a local record was kept" | "not in the snapshot" | "could not be written" = "not in the snapshot";
  if (erasedPart !== undefined) {
    try {
      if ((await store.loadErased()).state !== "absent") erasedRecord = "a local record was kept";
      else if (typeof decodeErasedPayload(erasedPart) === "string") {
        await store.saveErased(encodeErasedPayload(false, new Map()));
        erasedRecord = "undecodable: written incomplete";
      } else {
        await store.saveErased(erasedPart);
        erasedRecord = "restored";
      }
    } catch {
      erasedRecord = "could not be written";
    }
  }
  return { outcome: "restored", snapshotId: r.snapshotId, coversThrough: r.coversThrough, rows: d.rows.length, erasedRecord };
}

function reconcileSubstrate(r: ReconcileOptions, port: SaihmReadPort): { readonly substrate: SaihmReadPort } | { readonly reason: string } {
  const substrate = r.substrate ?? (port instanceof FederatedReadPort ? undefined : port);
  if (substrate === undefined) return { reason: "the session's port is a federation (tagged ids, a union index) — pass reconcile.substrate: the raw substrate port" };
  if (substrate instanceof FederatedReadPort) return { reason: "reconcile.substrate is a FederatedReadPort — its ids are tagged and its index is a union, so neither speaks for the substrate; pass the raw substrate port" };
  return { substrate };
}

function planStateFiles(opts: OpenMemorySessionOptions): StateFilePlan {
  const tenantId = opts.tenantId ?? opts.store.tenantId;
  let feedCursor: string | undefined;
  if (opts.erasureFeed !== false) {
    const fo: ErasureFeedOptions = opts.erasureFeed ?? {};
    if (fo.path !== undefined || (opts.agentIdHash ?? opts.port.agentIdHash) !== undefined) {
      feedCursor = tenantFilePath(fo.stateDir ?? opts.store.dir, FEED_CURSOR_NAME.prefix, tenantId, FEED_CURSOR_NAME.suffix);
    }
  }
  let withheld: string | undefined;
  if (opts.reconcile !== undefined && opts.reconcile !== false && opts.reconcile.withheld === undefined && "substrate" in reconcileSubstrate(opts.reconcile, opts.port)) {
    withheld = tenantFilePath(opts.reconcile.stateDir ?? opts.store.dir, WITHHELD_NAME.prefix, tenantId, WITHHELD_NAME.suffix);
  }
  const changePosition = changeFeedIdentity(opts) === undefined ? undefined : tenantFilePath(feedCursor !== undefined ? dirname(feedCursor) : opts.store.dir, CHANGE_POSITION_NAME.prefix, tenantId, CHANGE_POSITION_NAME.suffix);
  return { ...(feedCursor !== undefined ? { feedCursor } : {}), ...(withheld !== undefined ? { withheld } : {}), ...(changePosition !== undefined ? { changePosition } : {}) };
}

function changeFeedIdentity(opts: OpenMemorySessionOptions): string | undefined {
  if (opts.changeFeed === undefined || opts.changeFeed === false) return undefined;
  const id = opts.agentIdHash ?? opts.port.agentIdHash;
  return id !== undefined && /^[0-9a-f]{64}$/.test(id) ? id : undefined;
}

async function stateDirsOutside(plan: StateFilePlan, indexDir: string): Promise<{ readonly dir: string; readonly holds: StateFileRole[] }[]> {
  const out: { dir: string; holds: StateFileRole[] }[] = [];
  const roles: [StateFileRole, string | undefined][] = [["erasure-feed cursor", plan.feedCursor], ["withheld set", plan.withheld], ["change-feed position", plan.changePosition]];
  for (const [role, file] of roles) {
    if (file === undefined) continue;
    const dir = await canonicalLockDir(dirname(file));
    if (dir === indexDir) continue;
    const same = out.find((g) => g.dir === dir);
    if (same !== undefined) same.holds.push(role);
    else out.push({ dir, holds: [role] });
  }
  return out;
}

function planned(path: string | undefined, what: StateFileRole): string {
  if (path === undefined) throw new Error(`openMemorySession: internal — the lock plan does not cover the ${what} this wiring is about to write`);
  return path;
}

interface DerivedMark {
  readonly held: string | undefined;
  readonly differs: boolean;
  readonly exact: boolean;
}
interface DerivedChanges {
  readonly marks: Map<string, Map<string, DerivedMark>>;
  readonly heldDigest: Map<string, string>;
}
const derivedChangesOf = new WeakMap<object, DerivedChanges>();
const textDigest = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

class FiledLabels extends Map<string, string> {
  onFiled: ((cellId: string) => void) | undefined;
  override set(cellId: string, label: string): this {
    super.set(cellId, label);
    try {
      this.onFiled?.(cellId);
    } catch {
    }
    return this;
  }
}

function erasedBeforeFailure(e: unknown): readonly string[] {
  const forgotten = (e as { readonly report?: { readonly forgotten?: unknown } } | null)?.report?.forgotten;
  return Array.isArray(forgotten) ? (forgotten as string[]) : [];
}

async function openMemorySessionLocked(opts: OpenMemorySessionOptions, plan: StateFilePlan, locks: HeldLocks | undefined, entitlement: Entitlement): Promise<MemorySession> {
  if (opts.derivedStore?.load !== undefined) {
    try {
      await opts.derivedStore.load();
    } catch (e) {
      throw new Error(`openMemorySession: the derived store could not read its records, so none of its summaries could be judged — not opened: ${(e as Error).message}`, { cause: e });
    }
  }
  const setAside = opts.derivedStore?.ledgerSetAside;
  const readsCurrentOf = (cellId: string): boolean => (opts.port.readsCurrentFor !== undefined ? opts.port.readsCurrentFor(cellId) : opts.port.readsCurrent === true);
  const tenantId = opts.tenantId ?? opts.store.tenantId;
  const stateFiles: { feedCursor?: { path: string; raw: TenantFileMove }; withheld?: { path: string; raw: TenantFileMove }; changeFeedPosition?: { path: string } } = {};
  if (plan.feedCursor !== undefined) {
    const raw = await moveRawTenantFile(dirname(plan.feedCursor), FEED_CURSOR_NAME.prefix, tenantId, FEED_CURSOR_NAME.suffix);
    stateFiles.feedCursor = { path: tenantFileInUse(dirname(plan.feedCursor), FEED_CURSOR_NAME.prefix, tenantId, FEED_CURSOR_NAME.suffix, raw), raw };
  }
  if (plan.withheld !== undefined) {
    const raw = await moveRawTenantFile(dirname(plan.withheld), WITHHELD_NAME.prefix, tenantId, WITHHELD_NAME.suffix);
    stateFiles.withheld = { path: tenantFileInUse(dirname(plan.withheld), WITHHELD_NAME.prefix, tenantId, WITHHELD_NAME.suffix, raw), raw };
  }
  if (plan.changePosition !== undefined) stateFiles.changeFeedPosition = { path: plan.changePosition };
  const openReadBegan = performance.now();
  const indexReadAt = new WeakMap<readonly IndexEntry[], number>();
  const openReadAt = performance.now();
  const raw = await opts.port.readIndex();
  indexReadAt.set(raw, openReadAt);
  const exclude = new Set<Namespace>(opts.excludeNamespaces ?? []);
  const entries =
    exclude.size === 0 ? raw : raw.filter((e) => !exclude.has(parseLabel(e.label).namespace));

  const warmOpts: { tenantId: string; rrf?: Partial<RrfConfig>; namespaceSeparator?: string } = { tenantId };
  if (opts.rrf !== undefined) warmOpts.rrf = opts.rrf;
  if (opts.port instanceof FederatedReadPort) warmOpts.namespaceSeparator = opts.port.separator;
  const warmStartIdentity = opts.agentIdHash ?? opts.port.agentIdHash;
  const warmStartPlan: { readonly identity: string; readonly restore: WarmStartRestore } | { readonly reason: string } =
    opts.warmStart === undefined
      ? { reason: "not requested — pass warmStart (a snapshot client) to restore and take snapshots" }
      : warmStartIdentity === undefined || !/^[0-9a-f]{64}$/.test(warmStartIdentity)
        ? { reason: "identity unknown — pass agentIdHash (or a port that carries it): a snapshot belongs to one identity" }
        : { identity: warmStartIdentity, restore: await restoreIndexRows(opts.warmStart, opts.store, { modelId: opts.embedder.modelId, dim: opts.embedder.dim }, warmStartIdentity) };
  const erased = await ErasedRecord.load(opts.store, {
    indexUnopened: async () => {
      const r = await opts.store.load({ modelId: opts.embedder.modelId, dim: opts.embedder.dim });
      return r.state === "invalid" && r.reason === WRONG_KEY_REASON;
    },
  });
  for (const e of entries) if (e.forgotten && !readsCurrentOf(e.cellId)) erased.note(e.cellId);
  if (!(opts.port instanceof FederatedReadPort) && opts.port.listVersionsPage !== undefined && ownCellEventsAdvertised(entitlement)) erased.writeOnlyRebuilt();
  await erased.flush().catch(() => {});
  const refusedAtOpen = await refusedByErasedRecord(entries, erased, readsCurrentOf, opts.store, { modelId: opts.embedder.modelId, dim: opts.embedder.dim });
  const buildEntries = refusedAtOpen.size === 0 ? entries : entries.filter((e) => !refusedAtOpen.has(e.cellId));
  const inRead = new Set(raw.map((e) => e.cellId));
  let knownId = (id: string): boolean => inRead.has(id);
  const derivedIds = opts.derivedStore === undefined ? undefined : derivedInSessionIds(opts.derivedStore, opts.port, (id) => knownId(id));
  const derivedStore = derivedIds === undefined ? undefined : opts.derivedStore instanceof SaihmDerivedStore ? derivedIds.store : boundedInStep(derivedIds.store);
  const warm = await buildWarmIndex(buildEntries, opts.embedder, opts.store, warmOpts);

  const floors = new VersionFloors();
  floors.setAuthoritative(readsCurrentOf);
  for (const [id, floor, commitments] of erased.floors()) if (!readsCurrentOf(id)) floors.seedFloor(id, floor, commitments);
  let keeper: VersionKeeper | undefined;
  const source = new SaihmBodySource(opts.port, opts.bodyConfig ?? {}, { floors, readsCurrent: readsCurrentOf, refusePreview: (e) => (keeper !== undefined ? keeper.previewRefused(e) : !readsCurrentOf(e.cellId) && erased.blocks(e.cellId, tieOfEntry(e)) !== undefined) });
  source.noteIndex(raw);
  const ownPlan = ownReadsPlan(opts, entitlement);
  const byId = "reader" in ownPlan ? new OwnCellBodySource(source, ownPlan.reader, { floors }) : undefined;
  const live: BodySource = byId ?? source;
  const tierLatency = opts.tierLatency;
  const record = (tier: Tier, ms: number): void => tierLatency?.record(tier, ms);
  const versions: VersionView = { tieOf: (id) => keeper?.tieOf(id), listedOf: (id) => keeper?.listedVersion(id) };
  const textMoves = new Map<string, number>();
  let textMoved: (cellId: string) => void = () => {};
  let changedByRefetch: string | undefined;
  const onTextChanged = (cellId: string): void => {
    textMoves.set(cellId, (textMoves.get(cellId) ?? 0) + 1);
    changedByRefetch = cellId;
    textMoved(cellId);
  };
  let fullTextHeld: (cellId: string, body: RecalledBody) => void = () => {};
  const textChangedAtRest = (cellId: string): void => {
    bodies.evict(cellId);
    onTextChanged(cellId);
  };
  const persistent = opts.bodyStore
    ? new PersistentBodySource(live, opts.bodyStore, { ...(tierLatency !== undefined ? { onServed: (step: ServeStep, ms: number) => record(step === "own" ? "warm" : "cold", ms) } : {}), versions, floors, onTextChanged: textChangedAtRest })
    : undefined;
  const auditTrail = opts.audit;
  const bodies: CachingBodySource = new CachingBodySource(persistent ?? live, {
    ...DEFAULT_CACHE_CONFIG,
    floors,
    onTextChanged,
    onFullText: (cellId, body) => fullTextHeld(cellId, body),
    ...(tierLatency !== undefined
      ? {
          onServed: (step: ServeStep, ms: number) => {
            if (step === "own") record("hot", ms);
            else if (persistent === undefined) record("cold", ms);
          },
        }
      : {}),
    ...(auditTrail !== undefined
      ? {
          onEvict: (cellId: string) => {
            const at = opts.bodyStore?.presenceSync(cellId) ?? "absent";
            auditTrail.recordPaging(
              {
                cellId,
                from: "hot",
                to: at === "present" ? "warm" : "cold",
                reason: at === "unknown" ? "RAM cache capacity (LRU); the at-rest copy could not be checked" : "RAM cache capacity (LRU)",
              },
              "applied",
            );
          },
        }
      : {}),
  });

  const labelOf = new FiledLabels();
  for (const e of buildEntries) if (!e.forgotten) labelOf.set(e.cellId, e.label);
  knownId = (id) => inRead.has(id) || labelOf.has(id);
  let forgetStamp: (cellId: string) => void = () => {};
  let onMoved: (cellIds: readonly string[]) => Promise<void> = async () => {};
  const movedAtOpen: string[] = [];
  const heldAtRest = new Map<string, string>();
  const unchangedAtRest = new Map<string, string>();
  const startAnnounced: string[] = [];
  let onAnnounced: (cellIds: readonly string[]) => Promise<void> = async (ids) => {
    startAnnounced.push(...ids);
  };
  let publishErasures: (cellIds: readonly string[]) => Promise<void> = async () => {};
  const lister = opts.port instanceof FederatedReadPort || opts.port.listVersionsPage === undefined || !ownCellEventsAdvertised(entitlement) ? undefined : opts.port;
  keeper = new VersionKeeper(entries, {
    floors, bodies, persistent, source, byId, retriever: warm.retriever, warm, embedder: opts.embedder, labelOf,
    forgetStamp: (id) => forgetStamp(id),
    keep: (e) => exclude.size === 0 || !exclude.has(parseLabel(e.label).namespace),
    listVersionsPage: lister === undefined ? undefined : (after, o) => (o?.signal !== undefined ? lister.listVersionsPage!(after, { signal: o.signal }) : lister.listVersionsPage!(after)),
    onMoved: (ids) => onMoved(ids),
    onAnnounced: (ids) => onAnnounced(ids),
    publish: (ids) => publishErasures(ids),
    labelOfBody: opts.port instanceof FederatedReadPort || opts.port.labelOfBody === undefined ? undefined : (p) => opts.port.labelOfBody!(p),
    readOwn: lister === undefined || opts.port.recallOwn === undefined ? undefined : (id) => opts.port.recallOwn!(id),
    readsCurrent: readsCurrentOf,
    ownMinted: (id) => lister !== undefined && derivedStore?.lineageOf?.(id) !== undefined,
    erased,
    identity: namedIdentity(opts.agentIdHash ?? opts.port.agentIdHash),
    previewsRefused: () => source.previewsRefused,
    indexReadsDropped: () => source.indexReadsDropped,
  });
  keeper.oweRows(refusedAtOpen);
  const versionKeeper = keeper;
  floors.setListing((id) => versionKeeper.listedFloorVersion(id));

  persistent?.holdPrior();
  const listedAtOpen = await versionKeeper.readListing(entries.filter((e) => !e.forgotten).length);
  if (lister !== undefined && !listedAtOpen) {
    versionKeeper.holdUnconfirmedOwn(entries.filter((e) => !e.forgotten).map((e) => e.cellId));
    versionKeeper.confirmOwn();
  } else versionKeeper.endUnconfirmed();
  if (listedAtOpen) for (const rec of (await derivedStore?.list?.().catch(() => undefined)) ?? []) for (const src of rec.sources) if (src.version !== undefined) versionKeeper.named.add(src.cellId);
  const absentAtOpen = listedAtOpen ? entries.filter((e) => !e.forgotten && versionKeeper.isNamed(e.cellId) && versionKeeper.tieOf(e.cellId) !== undefined && !versionKeeper.isListed(e.cellId)).map((e) => e.cellId) : [];
  for (const id of absentAtOpen) floors.withhold(id);
  versionKeeper.noteWithheldAtOpen(absentAtOpen.length);
  if (persistent && absentAtOpen.length > 0) {
    const failed = await persistent.evictAll(absentAtOpen).catch(() => new Set(absentAtOpen));
    for (let i = 0; i < failed.size; i++) versionKeeper.notePurgeFailure();
  }
  const feedConfigured = plan.feedCursor !== undefined;
  const distrustNow = !feedConfigured && !listedAtOpen && lister === undefined;
  const missedAtOpen: string[] = [];
  if (opts.bodyStore && persistent) {
    try {
      const liveInIndex = new Set(raw.filter((e) => !e.forgotten).map((e) => e.cellId));
      const forgottenInIndex = new Set(raw.filter((e) => e.forgotten).map((e) => e.cellId));
      const notLive = (id: string, tie: VersionTie | undefined): void => {
        if (forgottenInIndex.has(id)) return versionKeeper.onErased(id, tie);
        versionKeeper.noteMissingAtOpen(id, tie);
        missedAtOpen.push(id);
      };
      const onStale = (id: string, text: string): void => {
        heldAtRest.set(id, textDigest(text));
        movedAtOpen.push(id);
      };
      let citedNow: ReadonlySet<string> | undefined;
      if (distrustNow && derivedStore !== undefined) {
        try {
          const cites = new Set<string>();
          if (derivedStore.list !== undefined) for (const rec of await derivedStore.list()) for (const src of rec.sources) cites.add(src.cellId);
          else if (derivedStore.lineageOf !== undefined) for (const e of raw) for (const src of derivedStore.lineageOf(e.cellId) ?? []) cites.add(src);
          citedNow = cites;
        } catch {
          citedNow = undefined;
        }
      }
      const onDistrusted = (id: string, text: string | undefined): void => {
        if (text !== undefined) heldAtRest.set(id, textDigest(text));
        movedAtOpen.push(id);
      };
      const onUnchanged = (id: string, text: string): void => {
        unchangedAtRest.set(id, textDigest(text));
      };
      versionKeeper.atRestAtOpen = await persistent.reconcileAtRest((id) => versionKeeper.tieOf(id) !== undefined || liveInIndex.has(id), notLive, {
        distrustAll: distrustNow,
        onStale,
        ...(citedNow !== undefined ? { readDistrusted: (id: string) => citedNow.has(id), onDistrusted, onUnchanged } : {}),
      });
    } catch {
    }
    await versionKeeper.flushErased().catch(() => {});
  }
  if (listedAtOpen) await versionKeeper.compareWithListing();

  const bus = new ErasureBus();
  publishErasures = (ids) => bus.publish([...ids]);
  const hostOwed = new Map<ErasureListener, readonly string[]>();
  const emptyPasses = new Map<ErasureListener, number>();
  const stopped = new Map<ErasureListener, readonly string[]>();
  let hostOwedClosed = false;
  let hostOwedShut = false;
  let opening = true;
  let openUntil: number | undefined;
  let cursorOwed: (() => Promise<void>) | undefined;
  const lateCalls = new Set<{ readonly listener: ErasureListener; readonly id: string }>();
  const retryDelay = (): number => Math.min(HOST_RETRY_DELAY_MS, checkRunBounds.limitMs / 2);
  const owedStore = opts.store as { readonly erasedPath?: unknown; readonly hostOwedCipher?: unknown };
  const erasedRecord = owedStore.erasedPath;
  const owedLog =
    typeof erasedRecord === "string" && typeof owedStore.hostOwedCipher === "function" ? new HostOwedLog(`${erasedRecord}.host-owed`, opts.store.hostOwedCipher()) : undefined;
  const inHost = new Map<string, number>();
  const keepOwed = new Set<string>();
  const owedWrites = new Set<Promise<void>>();
  const hostCuts = new Set<() => void>();
  const saihmWaits = new Set<() => void>();
  const endSaihmWaits = (): void => {
    for (const end of [...saihmWaits]) end();
    saihmWaits.clear();
  };
  const idleWaiters = new Set<() => void>();
  let hostCutDone = false;
  let cutTimer: ReturnType<typeof setTimeout> | undefined;
  let cutReached: (() => void) | undefined;
  const cutSignal = new Promise<void>((resolve) => (cutReached = resolve));
  let owedLoaded: readonly string[] = [];
  const dropOwed = (ids: Iterable<string>): void => {
    if (owedLog === undefined || hostOwedShut) return;
    const done = [...new Set(ids)].filter(
      (id) =>
        owedLog.has(id) &&
        !inHost.has(id) &&
        !keepOwed.has(id) &&
        ![...hostOwed.values(), ...stopped.values()].some((owed) => owed.includes(id)) &&
        ![...retrying].some((r) => !r.counted && r.ids.indexOf(id) >= r.at),
    );
    if (done.length === 0) return;
    const write = owedLog.remove(done).catch(() => {});
    owedWrites.add(write);
    void write.finally(() => owedWrites.delete(write));
  };
  const oweHost = (listener: ErasureListener, all: readonly string[], running?: Promise<void>): void => {
    if (hostOwedShut) return;
    const ids = all.filter((id) => !versionKeeper.hasReceived(listener, id));
    if (ids.length === 0) return;
    if (hostOwedClosed) {
      for (const id of ids) keepOwed.add(id);
      return versionKeeper.noteUndelivered(listener, ids);
    }
    const owed = hostOwed.get(listener) ?? [];
    hostOwed.set(listener, [...owed, ...ids.filter((id) => !owed.includes(id))]);
    if (running !== undefined && ids[0] === all[0]) {
      const call = { listener, id: ids[0]! };
      lateCalls.add(call);
      running.then(
        () => {
          lateCalls.delete(call);
          received(call.listener, call.id);
        },
        () => void lateCalls.delete(call),
      );
    }
    if (!opening) scheduleRetry(listener, retryDelay());
  };
  const received = (listener: ErasureListener, id: string): void => {
    if (hostOwedShut) return;
    versionKeeper.noteReceived(listener, id);
    emptyPasses.delete(listener);
    const back = stopped.get(listener);
    if (back !== undefined && !hostOwedClosed) {
      stopped.delete(listener);
      const again = back.filter((x) => x !== id && !versionKeeper.hasReceived(listener, x));
      for (const x of again) if (![...stopped.values()].some((s) => s.includes(x))) keepOwed.delete(x);
      if (again.length > 0) {
        hostOwed.set(listener, [...again, ...(hostOwed.get(listener) ?? []).filter((x) => !again.includes(x))]);
        scheduleRetry(listener, retryDelay());
      }
    }
    const owed = hostOwed.get(listener);
    if (owed === undefined || !owed.includes(id)) return;
    const left = owed.filter((x) => x !== id);
    if (left.length > 0) hostOwed.set(listener, left);
    else {
      hostOwed.delete(listener);
      clearTimeout(retryTimers.get(listener));
      retryTimers.delete(listener);
    }
    dropOwed([id]);
    void releaseCursor();
  };
  const publishes = new Set<{ readonly ids: readonly string[]; readonly hosts: readonly ErasureListener[] }>();
  const writeAhead = (): { begin(ids: readonly string[], hosts?: readonly ErasureListener[]): Promise<void> | undefined; end(): void } => {
    let one: { readonly ids: readonly string[]; readonly hosts: readonly ErasureListener[] } | undefined;
    let write: Promise<void> | undefined;
    return {
      begin: (ids, hosts = []) => {
        if (one !== undefined) return write;
        publishes.add((one = { ids, hosts }));
        for (const id of ids) inHost.set(id, (inHost.get(id) ?? 0) + 1);
        if (owedLog === undefined || hostOwedShut || ids.every((id) => owedLog.has(id))) return undefined;
        write = owedLog.add(ids);
        const landed = write.catch(() => {});
        owedWrites.add(landed);
        void landed.finally(() => owedWrites.delete(landed));
        return write;
      },
      end: () => {
        if (one !== undefined) publishes.delete(one);
      },
    };
  };
  const hostLimit = (owe: boolean, inRun?: CheckAttempt, phase?: HostPhase, cells = writeAhead()): HostLimit => ({
    begun: (ids, hosts) => void cells.begin(ids, hosts),
    within: (run) => {
      if (hostCutDone) return Promise.resolve(false);
      let ms = checkRunBounds.limitMs;
      if (opening) {
        openUntil ??= performance.now() + Math.min(openSettleBound(opts.openSettleMs), HOST_PHASE_MS);
        ms = openUntil - performance.now();
        if (ms <= 0) return Promise.resolve(false);
      }
      if (inRun !== undefined) {
        inRun.hostUntil ??= performance.now() + hostPhaseMs();
        ms = Math.min(ms, inRun.hostUntil - performance.now());
        if (ms <= 0) return Promise.resolve(false);
      } else if (phase !== undefined && !opening) {
        phase.until ??= performance.now() + hostPhaseMs();
        ms = Math.min(ms, phase.until - performance.now());
        if (ms <= 0) return Promise.resolve(false);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      let cut: (() => void) | undefined;
      const call = Promise.race([
        run().then(() => true),
        new Promise<boolean>((r) => {
          timer = setTimeout(() => r(false), ms);
          cut = () => r(false);
        }),
      ]);
      if (cut !== undefined) hostCuts.add(cut);
      if (inRun !== undefined) inRun.hostCalls++;
      return call.finally(() => {
        clearTimeout(timer);
        if (cut !== undefined) hostCuts.delete(cut);
        if (inRun === undefined) return;
        inRun.hostCalls--;
        inRun.hostEnded?.();
      });
    },
    cutOff: (listener, ids, running) => (owe ? oweHost(listener, ids, running) : versionKeeper.noteUndelivered(listener, ids)),
    failed: (listener, id) => (owe ? oweHost(listener, [id]) : versionKeeper.noteUndelivered(listener, [id])),
    delivered: (listener, id) => received(listener, id),
    ahead: async (ids) => {
      const write = cells.begin(ids);
      if (write !== undefined) {
        if (hostCutDone) return;
        let release!: () => void;
        const cut = new Promise<void>((resolve) => (release = resolve));
        hostCuts.add(release);
        await Promise.race([write, cut]).finally(() => hostCuts.delete(release));
      }
    },
    settled: (ids) => {
      cells.end();
      for (const id of ids) {
        const k = (inHost.get(id) ?? 1) - 1;
        if (k > 0) inHost.set(id, k);
        else inHost.delete(id);
      }
      dropOwed(ids);
      if (inHost.size === 0) {
        for (const w of idleWaiters) w();
        idleWaiters.clear();
      }
    },
  });
  bus.boundHosts(() => hostLimit(true, checkRunScope.getStore(), hostPhaseScope.getStore() ?? {}));
  const releaseCursor = async (): Promise<void> => {
    if (hostOwed.size > 0 || cursorOwed === undefined) return;
    const save = cursorOwed;
    cursorOwed = undefined;
    await save().catch(() => {});
  };
  const heldCursor = (c: FeedCursorStore): FeedCursorStore => ({
    load: () => c.load(),
    save: (cursor) => {
      if (hostOwed.size === 0) {
        cursorOwed = undefined;
        return c.save(cursor);
      }
      cursorOwed = () => c.save(cursor);
      return Promise.resolve();
    },
  });
  const retryTimers = new Map<ErasureListener, ReturnType<typeof setTimeout>>();
  const retryRuns = new Set<Promise<void>>();
  type Pass = { readonly fn: ErasureListener; readonly ids: readonly string[]; at: number; counted: boolean };
  const retrying = new Set<Pass>();
  const countRest = (r: Pass): void => {
    if (r.counted) return;
    r.counted = true;
    versionKeeper.noteUndelivered(r.fn, r.ids.slice(r.at));
    for (const id of r.ids.slice(r.at + 1)) if (!versionKeeper.hasReceived(r.fn, id)) keepOwed.add(id);
  };
  const passAgain = (fn: ErasureListener, r: Pass, down: boolean): void => {
    if (down && !hostOwedClosed && !r.counted) {
      const rest = r.ids.slice(r.at + 1).filter((id) => !versionKeeper.hasReceived(fn, id));
      if (rest.length > 0) stopped.set(fn, [...(stopped.get(fn) ?? []).filter((id) => !rest.includes(id)), ...rest]);
    }
    if (hostOwedClosed || r.counted || down) return countRest(r);
    r.counted = true;
    versionKeeper.noteUndelivered(fn, [r.ids[r.at]!]);
    const rest = r.ids.slice(r.at + 1).filter((id) => !versionKeeper.hasReceived(fn, id));
    if (rest.length === 0) return;
    hostOwed.set(fn, [...rest, ...(hostOwed.get(fn) ?? []).filter((id) => !rest.includes(id))]);
    scheduleRetry(fn, retryDelay());
  };
  const publishOwedAgain = async (owed: ReadonlyMap<ErasureListener, readonly string[]>): Promise<void> => {
    for (const [fn, ids] of owed) {
      const left = (hostOwed.get(fn) ?? []).filter((id) => !ids.includes(id));
      if (left.length > 0) hostOwed.set(fn, left);
      else hostOwed.delete(fn);
    }
    const again = hostLimit(false);
    const callAgain = async (fn: ErasureListener, ids: readonly string[]): Promise<void> => {
      const r: Pass = { fn, ids, at: 0, counted: false };
      retrying.add(r);
      let called = false;
      let delivered = false;
      const emptyInARow = (): number => {
        if (!called || delivered) return 0;
        const n = (emptyPasses.get(fn) ?? 0) + 1;
        emptyPasses.set(fn, n);
        return n;
      };
      try {
        for (; r.at < ids.length && !r.counted; r.at++) {
          const id = ids[r.at]!;
          if (versionKeeper.hasReceived(fn, id)) continue;
          if (hostCutDone) keepOwed.add(id);
          called = true;
          let threw = false;
          const answered = await again.within(() => (async () => fn(id))()).catch(() => {
            threw = true;
            if (!r.counted) versionKeeper.noteUndelivered(fn, [id]);
            return true;
          });
          if (!answered) return passAgain(fn, r, emptyInARow() >= 2);
          if (!threw) {
            delivered = true;
            received(fn, id);
          }
        }
        emptyInARow();
      } finally {
        retrying.delete(r);
        dropOwed(ids);
      }
    };
    await Promise.all([...owed].map(([fn, ids]) => callAgain(fn, ids))).catch(() => versionKeeper.notePurgeFailure());
    await releaseCursor();
  };
  const startRetry = (listeners: Iterable<ErasureListener>): void => {
    const owed = new Map<ErasureListener, readonly string[]>();
    for (const fn of listeners) {
      const ids = hostOwed.get(fn);
      if (ids !== undefined) owed.set(fn, ids);
    }
    if (owed.size === 0) return;
    const run = publishOwedAgain(owed);
    retryRuns.add(run);
    void run.finally(() => retryRuns.delete(run));
  };
  const scheduleRetry = (listener: ErasureListener, ms: number): void => {
    if (retryTimers.has(listener) || hostOwedClosed) return;
    const timer = setTimeout(() => {
      retryTimers.delete(listener);
      if (!hostOwedClosed) startRetry([listener]);
    }, ms);
    timer.unref?.();
    retryTimers.set(listener, timer);
  };
  const retryOpenOwed = (): void => {
    for (const [fn, ids] of hostOwed) {
      const running = [...lateCalls].some((c) => c.listener === fn && ids.includes(c.id));
      scheduleRetry(fn, running ? retryDelay() : 0);
    }
  };
  const cutHosts = (): void => {
    if (hostCutDone) return;
    hostCutDone = true;
    hostOwedClosed = true;
    clearTimeout(cutTimer);
    for (const timer of retryTimers.values()) clearTimeout(timer);
    retryTimers.clear();
    for (const cut of [...hostCuts]) cut();
    endSaihmWaits();
    cutReached?.();
  };
  const beginHostClose = (): void => {
    if (cutTimer !== undefined || hostCutDone) return;
    cutTimer = setTimeout(cutHosts, hostPhaseMs());
  };
  const hostIdle = (): Promise<void> => (inHost.size === 0 ? Promise.resolve() : new Promise<void>((resolve) => idleWaiters.add(resolve)));
  const closeHostOwed = async (): Promise<void> => {
    beginHostClose();
    for (const timer of retryTimers.values()) clearTimeout(timer);
    retryTimers.clear();
    if (!hostCutDone) startRetry([...hostOwed.keys()]);
    hostOwedClosed = true;
    await Promise.race([Promise.allSettled([...retryRuns, hostIdle()]), cutSignal]);
    if (hostCutDone) await new Promise<void>((resolve) => setImmediate(resolve));
    for (const r of retrying) countRest(r);
    const cut = [...retrying].flatMap((r) => (r.at < r.ids.length ? [r.ids[r.at]!] : []));
    for (const [fn, ids] of hostOwed) {
      versionKeeper.noteUndelivered(fn, ids);
      for (const id of ids) keepOwed.add(id);
    }
    hostOwed.clear();
    stopped.clear();
    dropOwed(cut);
    await boundedByLimit(Promise.allSettled([...owedWrites]));
    void releaseCursor();
  };
  const shutHostOwed = async (): Promise<void> => {
    for (const { ids, hosts } of publishes) for (const fn of hosts) oweHost(fn, ids);
    hostOwedShut = true;
    clearTimeout(cutTimer);
    await boundedByLimit(Promise.allSettled([...owedWrites]));
  };
  bus.subscribeBatch((cellIds) => {
    for (const cellId of cellIds) versionKeeper.onErased(cellId);
  });
  if (persistent) bus.subscribeBatch((cellIds) => persistent.forgetAll(cellIds));
  bus.subscribe(() => versionKeeper.flushErased());
  bus.subscribeBatch((cellIds) => warm.onErasedMany(cellIds));
  bus.subscribe(async (cellId) => {
    await bodies.forget(cellId);
    await source.forget(cellId);
    byId?.forget(cellId);
  });

  const detectorPort: SaihmReadPort = {
    tenantId: opts.port.tenantId,
    readIndex: async () => {
      const stamp = floors.stamp();
      const order = versionKeeper.beginRead();
      const out = checkRunScope.getStore();
      if (out !== undefined && !out.discarded) {
        out.readOut = true;
        session._readOutNow();
      }
      const readAt = performance.now();
      const read = await opts.port.readIndex();
      indexReadAt.set(read, readAt);
      const attempt = checkRunScope.getStore();
      if (attempt !== undefined) {
        attempt.readOut = false;
        if (attempt.discarded) return read;
      }
      source.noteIndex(read);
      versionKeeper.pend(read, stamp, order);
      return read;
    },
    recallByQuery: (query, o) => opts.port.recallByQuery(query, o),
  };
  const confirmPlan = refreshPlan(opts.refreshMs);
  const confirmMs = "everyMs" in confirmPlan ? confirmPlan.everyMs : DEFAULT_REFRESH_MS;
  const listedLive = (id: string): boolean => versionKeeper.listedVersionWithin(id, 2 * confirmMs) !== undefined;
  let judgeMissingCiting: () => Promise<unknown> = async () => {};
  const notOrders = new Set<string>();
  const detector = new ErasureDetector(detectorPort, bus, {
    sourceRead: readsCurrentOf,
    sourceConfirmMs: confirmMs,
    onConfirmed: (ids) => {
      for (const id of ids) notOrders.add(id);
      return () => {
        for (const id of ids) notOrders.delete(id);
      };
    },
    onMissing: async (ids) => {
      await versionKeeper.withholdMissing(ids, listedLive);
      await judgeMissingCiting().catch(() => versionKeeper.notePurgeFailure());
    },
    onBack: async (ids) => {
      versionKeeper.releaseListed(ids);
      await judgeMissingCiting().catch(() => versionKeeper.notePurgeFailure());
    },
  });
  detector.prime(entries);
  versionKeeper.missed = () => detector.missing();
  versionKeeper.onMissedWithheld = () => judgeMissingCiting();
  if (missedAtOpen.length > 0) {
    detector.watchMissing(missedAtOpen, openReadBegan);
    await versionKeeper.withholdMissing(missedAtOpen, listedLive);
  }

  let answerRetriever: RankRetriever = warm.retriever;
  {
    bus.subscribe((cellId) => {
      labelOf.delete(cellId);
    });
  }

  let stampOf: StampLookup;
  if (opts.stampOf) {
    stampOf = opts.stampOf;
  } else {
    const stampMemo = new Map<string, LifecycleStamp>();
    bus.subscribe((cellId) => {
      stampMemo.delete(cellId);
    });
    forgetStamp = (cellId) => {
      stampMemo.delete(cellId);
    };
    stampOf = (id) => {
      const hit = stampMemo.get(id);
      if (hit !== undefined) return hit;
      const label = labelOf.get(id);
      const stamp = label === undefined ? {} : parseLifecycle(label);
      if (label !== undefined) stampMemo.set(id, stamp);
      return stamp;
    };
  }

  const texts = opts.port.texts?.bind(opts.port);
  const stackDeps: LeverStackDeps = {
    base: answerRetriever,
    labelOf: (id) => labelOf.get(id),
    bodies,
    ...(opts.reranker !== undefined ? { reranker: opts.reranker } : {}),
    stampOf,
    ...(opts.onRerankFallback !== undefined ? { onRerankFallback: opts.onRerankFallback } : {}),
    ...(texts !== undefined ? { passages: (question, wanted, on) => { const may = warm.retriever.readable(on); return passagesOn(question, () => only(texts(), ({ cellId }) => may.has(cellId) && wanted.among?.has(cellId) !== false), wanted); } } : {}),
  };
  const stack = composeLeverStack(stackDeps, opts);
  answerRetriever = stack.retriever;
  const rerankRetriever = stack.rerankRetriever;
  const threadRetriever = stack.threadRetriever;

  let standingWiring: StandingWiring | undefined;
  if (opts.standingStore) {
    const versioned = opts.standingLabelOf === undefined && !opts.standingBodies && opts.port.listVersionsPage !== undefined;
    const standingText = (id: string): string | undefined => {
      const label = labelOf.get(id);
      if (label === undefined || (detector.isMissing(id) && floors.refuses(id))) return undefined;
      if (opts.standingBodies) return label;
      const moves = textMoves.get(id);
      return moves === undefined ? label : `${label}\u{0}t${moves}`;
    };
    const heldVersion = (id: string): string | undefined => {
      if (!versionKeeper.ownKnown(id)) return undefined;
      try {
        const ram = bodies.peek(id);
        const v = ram !== undefined && ram.partial !== true && ram.commitment !== undefined ? ram : persistent?.versionsAtRest().get(id);
        return v?.commitment === undefined ? undefined : `${v.seq ?? ""}:${v.commitment}`;
      } catch {
        return undefined;
      }
    };
    const standingVersion = (id: string): string | undefined => {
      const v = versionKeeper.listedVersion(id);
      if (v !== undefined) return `${v.seq ?? ""}:${v.commitment}`;
      return versioned && !versionKeeper.everListed ? heldVersion(id) : undefined;
    };
    const printed = (text: string, version: string | undefined): string => (version === undefined ? text : `${text}\u{0}v${version}`);
    const standingLabelOf: LabelLookup =
      opts.standingLabelOf ??
      ((id) => {
        const text = standingText(id);
        return text === undefined || opts.standingBodies ? text : printed(text, standingVersion(id));
      });
    const unchanged = (id: string, ref: EvidenceRef): boolean => {
      if (!versioned || ref.version === undefined) return false;
      const text = standingText(id);
      if (text === undefined || contentFingerprint(printed(text, ref.version)) !== ref.fingerprint) return false;
      const now = standingVersion(id);
      if (now === undefined) return !versionKeeper.everListed;
      const order = versionOrder(ref.version, now);
      return order === "same" || (order === "newer" && !versionKeeper.everListed);
    };
    const unjudgeable = (id: string, ref: EvidenceRef): boolean => {
      if (!versioned) return false;
      if (ref.version !== undefined) {
        const held = versionKeeper.everListed ? undefined : heldVersion(id);
        return held !== undefined && versionOrder(ref.version, held) === undefined;
      }
      if (!versionKeeper.everListed) return true;
      const text = standingText(id);
      return text !== undefined && contentFingerprint(text) === ref.fingerprint;
    };
    const versionOf = (id: string, fingerprint: string): string | undefined => {
      const [text, version] = versioned ? [standingText(id), standingVersion(id)] : [];
      return text !== undefined && version !== undefined && contentFingerprint(printed(text, version)) === fingerprint ? version : undefined;
    };
    const index = new ContentFingerprintIndex(
      standingLabelOf,
      { ...(opts.standingBodies ? { bodies: opts.standingBodies } : {}), unchanged },
    );
    const fence = new WriteFence();
    const raw = opts.standingStore;
    const store: StandingSessionStore = {
      snapshot: () => raw.snapshot(),
      record: (answer) => fence.run(async () => raw.record(answer)),
      purge: (cellId) => fence.run(async () => raw.purge(cellId)),
      ...(raw.purgeWhere !== undefined ? { purgeWhere: (drop: (answer: StandingAnswer) => boolean) => fence.run(async () => raw.purgeWhere!(drop)) } : {}),
      ...(raw.load !== undefined ? { load: () => raw.load!() } : {}),
    };
    bus.subscribe(store.purge);
    bus.subscribe((cellId) => index.forget(cellId));
    const hides = (id: string): { readonly missing: boolean; readonly derivedRefused: boolean } => ({
      missing: floors.withholds(id) || (detector.isMissing(id) && floors.refuses(id)),
      derivedRefused: floors.suppressed().includes(id),
    });
    standingWiring = { store, index, fence, scope: opts.standingBodies ? "label+body" : "label", hides, provisional: () => versioned && !versionKeeper.everListed, unjudgeable, versionOf };
  }

  let refuseErasedCiting: (cellIds: readonly string[], sourceGone: ReadonlySet<string>) => Promise<void> = async () => {};
  const erasureReasons = new Map<string, string>();
  const erasedSummaries = new Set<string>();
  const cameBack = new Set<string>();
  const erasedLog: string[] = [];
  const noteErased = (id: string): void => void (erasedSummaries.add(id), cameBack.delete(id), erasedLog.push(id));
  const notErasedNow = new WeakSet<object>(), ordersKept = new WeakSet<object>();
  const cascadeOwed = new Set<string>();
  const publishBounded = (ids: readonly string[], owe: boolean): Promise<void> =>
    bus.publish(ids, undefined, hostLimit(owe, checkRunScope.getStore(), hostPhaseScope.getStore() ?? {}));
  const cascadeFence = new WriteFence();
  const cascadesOut = new Set<Promise<unknown>>();
  const saihmCut: Required<Pick<StepBounds, "cut" | "onCut">> = {
    cut: () => hostCutDone || cascadeFence.isShut,
    onCut: (end) => {
      if (hostCutDone || cascadeFence.isShut) {
        end();
        return () => undefined;
      }
      saihmWaits.add(end);
      return () => void saihmWaits.delete(end);
    },
  };
  const cascadeStep: StepBounds = { limitMs: Infinity, open: () => !cascadeFence.isShut, write: (op) => cascadeFence.run(op), over: () => cascadeFence.over, beat: () => cascadeFence.beat(), ...saihmCut };
  const ordersNoted = async (fence: WriteFence, ids: readonly string[]): Promise<string | undefined> => {
    const ds = derivedStore;
    if (ds?.noteOrders === undefined || ids.length === 0) return undefined;
    const step: StepBounds = { limitMs: Infinity, open: () => !fence.over, write: (op) => op(), over: () => fence.over, beat: () => fence.beat(), ...saihmCut };
    return fence.run(() => withinStep(step, () => ds.noteOrders!(ids)));
  };
  const ordersOpen = new Set<string>();
  const ruleHidden = new Map<string, string>();
  let ruleHeld: readonly string[] = [];
  const noLongerThere = (id: string): void => {
    ruleHidden.delete(id);
    if (ruleHidden.size === 0) ruleHeld = [];
  };
  let cascadeOne: (cellId: string, notedAt?: string) => Promise<void> = async () => {};
  if (derivedStore) {
    const ds = derivedStore;
    const cascade = ds.cascade;
    const tracked = <T>(run: Promise<T>): Promise<T> => {
      cascadesOut.add(run);
      return run.finally(() => cascadesOut.delete(run));
    };
    const inOwnStep = <T>(work: () => Promise<T>): Promise<T> => tracked(currentStep() === undefined ? withinStep(cascadeStep, work) : work());
    cascadeOne = async (cellId, notedAt) => {
      if (cascade === undefined) return inOwnStep(async () => ds.onSourceErased(cellId));
      let report: { readonly forgotten: readonly string[] };
      try {
        report = await inOwnStep(() => (notedAt === undefined ? cascade(cellId) : cascade(cellId, undefined, notedAt)));
      } catch (e) {
        for (const id of erasedBeforeFailure(e)) noteErased(id);
        if (typeof e === "object" && e !== null) notErasedNow.add(e);
        throw e;
      }
      for (const id of report.forgotten) noteErased(id), ordersOpen.delete(id), noLongerThere(id);
      if (report.forgotten.length > 0 && !stepClosed() && !cascadeFence.isShut) await publishBounded(report.forgotten, true);
    };
    bus.subscribeBatch((cellIds) => tracked((async () => {
      const sourceGone = new Set(cellIds.filter((id) => notOrders.has(id)));
      const due = cellIds.filter((id) => !sourceGone.has(id) && !cascadeOwed.has(id));
      const noted = ordersNoted(cascadeFence, due).catch(() => undefined);
      await refuseErasedCiting(cellIds, sourceGone).catch(() => versionKeeper.notePurgeFailure());
      await boundedByLimit(noted);
      const notedAt = await Promise.race([noted, Promise.resolve(undefined)]);
      const runs = await Promise.allSettled(due.map((cellId) => cascadeOne(cellId, notedAt)));
      ruleHeld = ruleHeld.filter((id) => !due.includes(id));
      const failed = runs.flatMap((r) => (r.status === "rejected" ? [r.reason as unknown] : []));
      if (failed.length === 0) return;
      const failure = new AggregateError(failed, `derived cascade: ${failed.length} of ${due.length} failed`);
      if (notedAt !== undefined && ds.keepsOrders === true && failed.every((e) => typeof e === "object" && e !== null && notErasedNow.has(e))) ordersKept.add(failure);
      throw failure;
    })()));
  }
  const soon: { timer?: ReturnType<typeof setTimeout> | undefined; of: "opening" | "owed" | "closed" | MemorySession } = { of: "opening" };
  const checkSoon = (afterMs = 1_000): void => {
    if ("everyMs" in confirmPlan || soon.timer !== undefined || soon.of === "closed") return;
    if (typeof soon.of === "string") return void (soon.of = "owed");
    const session = soon.of;
    soon.timer = setTimeout(() => {
      soon.timer = undefined;
      void (async () => {
        const recs = (await derivedStore?.list?.()) ?? [];
        if (!recs.some((r) => r.sources.some((src) => src.order !== undefined))) return;
        await session.checkErasures().catch(() => undefined);
        checkSoon(Math.min(2 * afterMs, 60_000));
      })().catch(() => undefined);
    }, afterMs);
    soon.timer.unref?.();
  };
  const SOURCE_GONE_WHY = "its port reads its source itself, and two reads at least one refresh period apart did not list it";
  const audited = opts.audit?.erasureListener((cellId) => erasureReasons.get(cellId) ?? (notOrders.has(cellId) ? SOURCE_GONE_WHY : undefined));
  if (audited !== undefined) bus.subscribe(audited);
  const shared = opts.derivedLineage;
  if (shared?.forget) bus.subscribeHost((cellId) => shared.forget!(cellId));
  const own = derivedStore;
  const sharedLineage = shared === undefined ? undefined : lineageInSessionIds((cellId) => shared.lineageOf(cellId), opts.port);
  const lineageLookup = (cellId: string): readonly string[] | undefined =>
    own?.lineageOf?.(cellId) ?? sharedLineage?.(cellId);
  if (own?.retirements) {
    const apply = () => warm.retriever.setRetirements(own.retirements!());
    apply();
    bus.subscribe(() => apply());
  }

  if (owedLog !== undefined) {
    owedLoaded = (await owedLog.load()).ids;
    const pending = owedLoaded.length;
    versionKeeper.attachHostOwedLog(() => ({ ...owedLog.counts, pending }));
  }
  if (opts.onErased !== undefined) bus.subscribeHost(opts.onErased);
  let feed: FeedWatcher | undefined;
  let feedUnwired: ErasureFeedStatus | undefined;
  let feedPathWired: string | undefined;
  let feedClose: FeedClose | undefined;
  let feedReadAtOpen = false;
  let follower: ChangeFeedFollower | undefined;
  let lastFeedPoint: { readonly ino: number; readonly offset: number } | undefined;
  if (opts.erasureFeed === false) {
    feedUnwired = { mode: "opted-out" };
  } else {
    const fo: ErasureFeedOptions = opts.erasureFeed ?? {};
    const identity = opts.agentIdHash ?? opts.port.agentIdHash;
    if (identity !== undefined && !/^[0-9a-f]{64}$/.test(identity)) throw new Error("openMemorySession: agentIdHash must be a 64-hex agentIdHash");
    let feedPath = fo.path;
    if (feedPath === undefined) {
      if (identity === undefined) {
        feedUnwired = { mode: "not-wired", reason: "identity unknown — pass agentIdHash (or a port that carries it; a FederatedReadPort forwards the one identity its sources agree on) so the per-identity feed can be located, or erasureFeed: false to opt out explicitly" };
      } else {
        feedPath = resolveFeedPath({ identity, env: fo.env ?? process.env, homeDir: fo.homeDir ?? homedir() });
      }
    }
    if (feedPath !== undefined) {
      const trail = auditTrail;
      const map = fo.mapCellId ?? ((id: string): readonly string[] => [id]);
      const closeOf: FeedClose = { fence: new WriteFence(), progressAt: 0 };
      feedClose = closeOf;
      feedPathWired = feedPath;
      const sink: FeedSink = {
        consume: async (batch) => {
          const mark: FeedRunMark = { publishing: true, failed: false };
          return inFreshScope({ feed: mark, phase: {} }, async () => {
            try {
              const fresh = batch.filter((b) => b.line.complete || b.line.reason !== "not-found" || !map(b.line.cellId).some((id) => detector.listsLive(id)));
              const ids = [...new Set(fresh.flatMap((b) => map(b.line.cellId)))];
              for (const b of fresh) {
                const t = Date.parse(b.line.at);
                if (Number.isNaN(t)) continue;
                const by = /\.\d+Z$/.test(b.line.at) ? t : t + 999;
                for (const id of map(b.line.cellId)) versionKeeper.noteErasedBy(id, by);
              }
              if (ids.length > 0) {
                await bus.publish(ids, () => (closeOf.progressAt = performance.now())).catch((e: unknown) => {
                  if (!(e instanceof AggregateError) || !e.errors.every((x: unknown) => typeof x === "object" && x !== null && ordersKept.has(x))) throw e;
                  versionKeeper.notePublishFailure(e);
                  try {
                    fo.onError?.(e);
                  } catch {
                  }
                });
                checkSoon();
              }
              if (trail !== undefined) for (const b of batch) trail.recordFeed(b);
              if (follower !== undefined) for (const b of batch) follower.erased(b.line.cellId);
            } catch (e) {
              mark.failed = true;
              if (saihmCut.cut()) void closeOf.fence.shutNow();
              if (closeOf.fence.isShut) return;
              throw e;
            } finally {
              mark.publishing = false;
            }
          });
        },
        progressed: (point) => {
          lastFeedPoint = point;
          follower?.erasureProgress(point);
        },
        ...(trail !== undefined ? { fault: (f: FeedFault) => trail.recordFeedFault(f) } : {}),
      };
      feed = new FeedWatcher(
        {
          path: feedPath,
          ...(identity !== undefined ? { agentIdHash: identity } : {}),
          cursor: heldCursor(fencedCursor(new FileFeedCursorStore(planned(stateFiles.feedCursor?.path, "erasure-feed cursor")), closeOf.fence)),
          ...(fo.pollMs !== undefined ? { pollMs: fo.pollMs } : {}),
          ...(fo.onError !== undefined ? { onError: fo.onError } : {}),
          ...(fo.now !== undefined ? { now: fo.now } : {}),
          ...(fo.watch !== undefined ? { watch: fo.watch } : {}),
        },
        sink,
      );
      await feed.load();
      const consumedBefore = trail !== undefined ? await feed.consumedLines() : [];
      await feed.start();
      const reader = feed;
      versionKeeper.feedRewritesOf = () => reader.status.rewrites;
      feedReadAtOpen = feed.status.present && (await canRead(feedPath));
      if (trail !== undefined) {
        const live = new Set(entries.filter((e) => !e.forgotten).map((e) => e.cellId));
        for (const l of consumedBefore) if (map(l.cellId).some((id) => live.has(id))) trail.recordFeedLive(l.cellId);
      }
    }
  }

  let reconcileCfg: ResolvedReconcile | undefined;
  let reconcileUnwired: ReconciliationStatus | undefined;
  if (opts.reconcile === false) {
    reconcileUnwired = { mode: "opted-out" };
  } else if (opts.reconcile === undefined) {
    reconcileUnwired = { mode: "not-wired", reason: "no candidates named — pass reconcile: { candidates, substrate } to reconcile copied rows against the substrate, or reconcile: false to opt out explicitly" };
  } else {
    const wiring = reconcileSubstrate(opts.reconcile, opts.port);
    if (!("substrate" in wiring)) {
      reconcileUnwired = { mode: "not-wired", reason: wiring.reason };
    } else {
      const substrate = wiring.substrate;
      const withheld = opts.reconcile.withheld ?? new FileWithheldStore(planned(stateFiles.withheld?.path, "withheld set"), { owner: locks?.index.dir ?? (await canonicalLockDir(opts.store.dir)) });
      reconcileCfg = {
        candidates: opts.reconcile.candidates, substrate, atOpen: opts.reconcile.atOpen ?? true, maxProbes: opts.reconcile.maxProbes ?? 25, recallCap: opts.reconcile.recallCap ?? 200,
        listing: opts.reconcile.listing ?? (substrate.listVersionsPage !== undefined && ownCellEventsAdvertised(entitlement)),
        withheld, persisted: !(withheld instanceof MemoryWithheldStore),
      };
    }
  }

  const session = MemorySession._create(
    warm.retriever, bodies, answerRetriever, bus, detector, warm, opts.port, persistent, opts.bodyStore,
    rerankRetriever, threadRetriever, standingWiring, labelOf, stampOf, lineageLookup, opts.embedder, opts.audit,
    feed, feedUnwired, reconcileCfg, reconcileUnwired,
  );
  session._attachWriterLocks(locks);
  session._attachStateFileNames(stateFiles);
  if (feedClose !== undefined) session._attachFeedClose(feedClose);
  session._attachOwnReads(byId, "reason" in ownPlan ? ownPlan.reason : "");
  session._attachWarmStart(opts.warmStart !== undefined && "identity" in warmStartPlan ? { client: opts.warmStart, ...warmStartPlan } : undefined, "reason" in warmStartPlan ? warmStartPlan.reason : "");
  session._attachVersions(versionKeeper);
  session._attachPaths((levers) => composeLeverStack(stackDeps, { ...opts, ...levers }).retriever, stackDeps.passages);

  const changeIdentity = opts.agentIdHash ?? opts.port.agentIdHash;
  if (opts.changeFeed === undefined || opts.changeFeed === false) {
    session._attachChangeFeed(undefined, { mode: "not-wired", reason: opts.changeFeed === false ? "opted out" : "not requested — pass changeFeed: {} to follow the identity's change feed" });
  } else if (changeIdentity === undefined || !/^[0-9a-f]{64}$/.test(changeIdentity)) {
    session._attachChangeFeed(undefined, { mode: "not-wired", reason: "identity unknown — pass agentIdHash (or a port that carries it) so the per-identity change feed can be located" });
  } else {
    const co = opts.changeFeed;
    const changesPath = co.path ?? resolveChangesPath({ identity: changeIdentity, env: co.env ?? process.env, homeDir: co.homeDir ?? homedir() });
    const map = (opts.erasureFeed !== false ? opts.erasureFeed?.mapCellId : undefined) ?? ((id: string): readonly string[] => [id]);
    follower = new ChangeFeedFollower(
      {
        path: changesPath,
        erasurePath: feedPathWired ?? joinPath(dirname(changesPath), "erasures.ndjson"),
        agentIdHash: changeIdentity,
        ...(co.pollMs !== undefined ? { pollMs: co.pollMs } : {}),
        ...(co.livenessMs !== undefined ? { livenessMs: co.livenessMs } : {}),
        ...(co.reconcileRetryMs !== undefined ? { reconcileRetryMs: co.reconcileRetryMs } : {}),
        ...(co.now !== undefined ? { now: co.now } : {}),
        ...(co.onError !== undefined ? { onError: co.onError } : {}),
        ...(co.timer !== undefined ? { timer: co.timer } : {}),
        positionStore: new FileChangesPositionStore(planned(stateFiles.changeFeedPosition?.path, "change-feed position"), { changesPath, agentIdHash: changeIdentity }),
      },
      inPullWait({
        invalidate: async (cellId, version) => {
          for (const id of map(cellId)) await session._dropCachedBody(id, version.seq);
        },
        invalidateAll: async (lines) => {
          const notDone = new Map<string, unknown>();
          const idsOf: (readonly [string, readonly string[]])[] = [];
          for (const l of lines) {
            try {
              idsOf.push([l.cellId, map(l.cellId)]);
            } catch (e) {
              notDone.set(l.cellId, e);
            }
          }
          const seqOf = new Map(lines.map((l) => [l.cellId, l.version.seq] as const));
          const failed = await session._dropCachedBodies(idsOf.flatMap(([cellId, ids]) => ids.map((id) => [id, seqOf.get(cellId)] as const)));
          for (const [cellId, ids] of idsOf) {
            const bad = ids.find((id) => failed.has(id));
            if (bad !== undefined) notDone.set(cellId, failed.get(bad));
          }
          return notDone;
        },
        ...(co.onChanged !== undefined ? { onChanged: co.onChanged } : {}),
        ...(reconcileCfg !== undefined ? { reconcileByListing: async () => (await session.reconcile()).method === "listing" } : {}),
      }),
    );
    session._attachChangeFeed(follower, undefined);
    if (lastFeedPoint !== undefined) follower.erasureProgress(lastFeedPoint);
  }

  if (reconcileCfg !== undefined) {
    bus.subscribe(session._onWithheldErased);
    await session._loadWithheld();
    if (reconcileCfg.atOpen && follower === undefined) await session.reconcile();
  }
  if (follower !== undefined) {
    session._changeStart(true);
    try {
      await follower.start();
    } catch (e) {
      await session.close();
      throw e;
    } finally {
      session._changeStart(false);
    }
    if (reconcileCfg !== undefined && reconcileCfg.atOpen && follower.status.reconcileAttempts === 0) await session.reconcile();
  }

  const rawById = new Map(raw.map((e) => [e.cellId, e] as const));
  const ds = derivedStore;
  if (derivedIds !== undefined) versionKeeper.derivedIds = derivedIds.status;
  if (setAside !== undefined) {
    const { file, aside, reason, read, carried, uncleared, kept = [] } = setAside;
    const left = kept.some((k) => k.file === aside);
    const note = [
      `the derived store's ledger ${file} could not be read (${reason}): a new ledger started in its place`,
      ...(read === undefined ? [`It was set aside as ${aside}`] : read > 0 ? [`${read} of its records could be read, and ${carried ?? 0} of them (erasures and orders to erase) go on in the new ledger`] : left ? [] : ["None of its records could be read: repeat any erase you asked for that SAIHM had not confirmed"]),
      ...(read === undefined || left || uncleared?.includes(aside) === true ? [] : [`${aside} keeps ids, times and receipts, no contents`]),
      ...(kept.length > 0 ? [`Left as ${kept.length > 1 ? "they were" : "it was"}: ${kept.map((k) => `${k.file} (${k.why})`).join(", ")}`] : []),
      ...(uncleared !== undefined ? [`Not cleared yet, tried again at the next open: ${uncleared}`] : []),
    ].join(". ");
    versionKeeper.ledgerSetAside = { ...setAside, note };
  }
  const suppressedDerived = new Set<string>();
  let ruleStands: ReadonlyMap<string, ReadonlySet<string>> = new Map();
  let goneBefore: ReadonlySet<string> = new Set();
  const erasedCiting = new Map<string, number>();
  let erasureReports = 0;
  const changes: DerivedChanges | undefined = ds === undefined ? undefined : (derivedChangesOf.get(opts.port) ?? { marks: new Map(), heldDigest: new Map() });
  if (changes !== undefined) derivedChangesOf.set(opts.port, changes);
  if (changes !== undefined) for (const [id, digest] of unchangedAtRest) if (!changes.heldDigest.has(id)) changes.heldDigest.set(id, digest);
  unchangedAtRest.clear();
  const derivedServing = { unjudged: 0, textsRead: 0, earlierVerdict: 0, verifyFailed: 0 };
  const verdicts = new Map<string, "fresh" | "stale">();
  const verifyRefused = new Set<string>();
  const verifyRetry = new Map<string, { due: number; wait: number }>();
  const verifying = new Map<string, { readonly p: Promise<"fresh" | "stale" | "none" | "failed">; readonly at: number }>();
  let passes = 0;
  let verifyAsks = 0;
  const verdictAsk = new Map<string, number>();
  const verifyOne = (id: string, fresh = false): Promise<"fresh" | "stale" | "none" | "failed"> => {
    const was = verifying.get(id);
    if (was !== undefined && !fresh && performance.now() - was.at < TEXT_READ_TIMEOUT_MS) return was.p;
    let asked: Promise<{ readonly status: string } | undefined>;
    try {
      asked = Promise.resolve(ds?.verify?.(id));
    } catch (e) {
      asked = Promise.reject(e);
    }
    const p = asked.then(
      (v): "fresh" | "stale" | "none" => (v === undefined ? "none" : v.status === "stale" ? "stale" : "fresh"),
      (): "failed" => {
        derivedServing.verifyFailed++;
        return "failed";
      },
    );
    const mine = ++verifyAsks;
    const out = p.then((r) => {
      if (verifying.get(id)?.p === out) verifying.delete(id);
      if ((r === "fresh" || r === "stale") && (verdictAsk.get(id) ?? 0) < mine) {
        verdicts.set(id, r);
        verdictAsk.set(id, mine);
      }
      return r;
    });
    verifying.set(id, { p: out, at: performance.now() });
    return out;
  };
  const refuseByVerdict = (id: string): void => {
    verifyRefused.add(id);
    if (!verifyRetry.has(id)) verifyRetry.set(id, { due: passes + 1, wait: 1 });
  };
  const releaseVerdict = (id: string): void => {
    verifyRefused.delete(id);
    verifyRetry.delete(id);
  };
  if (changes !== undefined) {
    versionKeeper.derivedServing = () => {
      let changed = 0;
      const uncomparable = { labelOnly: 0, otherScheme: 0, noPrint: 0 };
      for (const [cellId, m] of changes.marks) {
        if (![...m.values()].some((mk) => mk.differs)) continue;
        changed++;
        const blind = [...m].find(([, mk]) => mk.differs && !mk.exact);
        if (blind === undefined) continue;
        const print = printsOf.get(cellId)?.get(blind[0]);
        const scope = print === undefined ? undefined : fingerprintScope(print);
        if (print === undefined) uncomparable.noPrint++;
        else if (scope === "label") uncomparable.labelOnly++;
        else uncomparable.otherScheme++;
      }
      return {
        unjudged: derivedServing.unjudged,
        changed,
        provisional: changes.marks.size - changed,
        uncomparable,
        textsRead: derivedServing.textsRead,
        verifyRefused: verifyRefused.size,
        earlierVerdict: derivedServing.earlierVerdict,
        verifyFailed: derivedServing.verifyFailed,
      };
    };
  }
  const printsOf = new Map<string, ReadonlyMap<string, string>>();
  const citedSources = new Set<string>();
  let lastRecs: readonly { readonly cellId: string; readonly sources: readonly string[] }[] | undefined;
  const derivedSources = async (): Promise<readonly { readonly cellId: string; readonly sources: readonly string[] }[] | undefined> => {
    const out: { cellId: string; sources: readonly string[] }[] = [];
    if (ds?.list !== undefined) {
      for (const rec of await ds.list()) {
        out.push({ cellId: rec.cellId, sources: rec.sources.map((src) => src.cellId) });
        printsOf.set(rec.cellId, new Map(rec.sources.flatMap((src) => (typeof src.fingerprint === "string" ? [[src.cellId, src.fingerprint] as const] : []))));
      }
    } else {
      const lineage = ds?.lineageOf;
      if (lineage === undefined) return undefined;
      for (const id of labelOf.keys()) {
        const sources = lineage(id);
        if (sources !== undefined) out.push({ cellId: id, sources });
      }
    }
    for (const rec of out) for (const src of rec.sources) citedSources.add(src);
    lastRecs = out;
    return out;
  };
  const markChanged = (cellId: string, src: string, heldBefore: string | undefined): void => {
    if (changes === undefined) return;
    const m = changes.marks.get(cellId) ?? new Map<string, DerivedMark>();
    const was = m.get(src);
    m.set(src, { held: was !== undefined ? was.held : heldBefore, differs: false, exact: false });
    changes.marks.set(cellId, m);
  };
  const heldText = (cellId: string): RecalledBody | undefined => {
    try {
      const b = bodies.peek(cellId);
      return b !== undefined && b.partial !== true ? b : undefined;
    } catch {
      return undefined;
    }
  };
  const provisionalFor = (src: string): boolean => {
    if (changes !== undefined) for (const m of changes.marks.values()) if (m.get(src)?.differs === false) return true;
    return false;
  };
  const textsAsked = new Set<string>();
  const textsReading = new Map<string, Promise<unknown>>();
  const textsOwed = new Map<string, { due: number; wait: number }>();
  const readText = async (id: string): Promise<void> => {
    try {
      if (bodies.peek(id)?.partial === true) bodies.evict(id);
    } catch {
    }
    let reading: Promise<unknown>;
    try {
      reading = bodies.fetchByIds([id]);
    } catch (e) {
      reading = Promise.reject(e);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([reading.catch(() => undefined), new Promise<void>((r) => (timer = setTimeout(r, TEXT_READ_TIMEOUT_MS)).unref?.())]);
    clearTimeout(timer);
  };
  const askTexts = (srcs: Iterable<string>): void => {
    const ask = [...new Set(srcs)].filter((id) => !textsAsked.has(id) && provisionalFor(id) && heldText(id) === undefined);
    if (ask.length === 0) return;
    derivedServing.textsRead += ask.length;
    const ends = new Map<string, () => void>();
    for (const id of ask) {
      textsAsked.add(id);
      const ended = new Promise<void>((r) => ends.set(id, r));
      textsReading.set(id, ended);
      ended.then(() => {
        textsAsked.delete(id);
        if (textsReading.get(id) === ended) textsReading.delete(id);
        if (!provisionalFor(id) || heldText(id) !== undefined) {
          textsOwed.delete(id);
          return;
        }
        const was = textsOwed.get(id);
        const wait = was === undefined ? 1 : Math.min(was.wait * 2, RETRY_MAX_PASSES);
        textsOwed.set(id, { due: passes + wait, wait });
      });
    }
    const queue = [...ask];
    const worker = async (): Promise<void> => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        await readText(id).catch(() => undefined);
        ends.get(id)!();
      }
    };
    try {
      inFreshScope({}, () => {
        for (let i = 0; i < Math.min(TEXT_READS_AT_ONCE, ask.length); i++) void worker();
      });
    } catch {
      for (const end of ends.values()) end();
    }
  };
  const askOwedTexts = (): void => {
    const due: string[] = [];
    for (const [id, o] of textsOwed) {
      if (!provisionalFor(id) || heldText(id) !== undefined) textsOwed.delete(id);
      else if (o.due <= passes && !textsAsked.has(id)) due.push(id);
    }
    if (due.length > 0) askTexts(due);
  };
  const settleHeld = (src: string, body: RecalledBody): boolean => {
    if (changes === undefined) return false;
    const digest = textDigest(body.plaintext);
    const label = labelOf.get(src);
    let changed = false;
    for (const [cellId, m] of changes.marks) {
      const mk = m.get(src);
      if (mk === undefined) continue;
      const print = printsOf.get(cellId)?.get(src);
      const scope = print === undefined ? undefined : fingerprintScope(print);
      let same: boolean;
      let exact = false;
      if (scope === "label+body") {
        if (label === undefined) continue;
        same = contentFingerprint(label, body.plaintext) === print;
        exact = true;
      } else if (mk.held !== undefined && mk.held === digest) {
        same = true;
      } else {
        same = false;
        exact = scope === "label" && label !== undefined && contentFingerprint(label) !== print;
      }
      if (same) {
        m.delete(src);
        if (m.size === 0) changes.marks.delete(cellId);
        changed = true;
      } else if (!mk.differs || mk.exact !== exact) {
        m.set(src, { held: mk.held, differs: true, exact });
        changed = true;
      }
    }
    if (citedSources.has(src)) changes.heldDigest.set(src, digest);
    return changed;
  };
  const marked = (exact: boolean): string[] => {
    const out: string[] = [];
    if (changes !== undefined) for (const [id, m] of changes.marks) if ([...m.values()].some((mk) => mk.differs && mk.exact) === exact) out.push(id);
    return out;
  };
  const applyRefusals = (recs: readonly { readonly cellId: string; readonly sources: readonly string[] }[]): { readonly purge: Set<string>; readonly judged: number } => {
    const refusedNow = new Set<string>([...suppressedDerived, ...erasedCiting.keys(), ...marked(true)]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const rec of recs) {
        if (refusedNow.has(rec.cellId) || !rec.sources.some((src) => refusedNow.has(src))) continue;
        refusedNow.add(rec.cellId);
        grew = true;
      }
    }
    const refusedJudged = new Set([...refusedNow, ...verifyRefused]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const rec of recs) {
        if (refusedJudged.has(rec.cellId) || !rec.sources.some((src) => refusedJudged.has(src))) continue;
        refusedJudged.add(rec.cellId);
        grew = true;
      }
    }
    const refusedServing = new Set([...refusedJudged, ...marked(false), ...ruleHidden.keys()]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const rec of recs) {
        if (refusedServing.has(rec.cellId) || !rec.sources.some((src) => refusedServing.has(src) || (detector.isMissing(src) && floors.refuses(src) && ruleStands.get(rec.cellId)?.has(src) !== true))) continue;
        refusedServing.add(rec.cellId);
        grew = true;
      }
    }
    warm.retriever.setSuppressed(refusedServing);
    const was = new Set(floors.suppressed());
    floors.setSuppressed(refusedServing);
    if (was.size !== refusedServing.size || [...refusedServing].some((id) => !was.has(id))) source.invalidate();
    return { purge: refusedNow, judged: refusedJudged.size };
  };
  const suppressStaleDerived = async (citing?: ReadonlySet<string>, heldBefore?: ReadonlyMap<string, string | undefined>): Promise<number> => {
    const recs = await derivedSources();
    if (recs === undefined) return 0;
    if (citing !== undefined && citing.size > 0) {
      for (const rec of recs) for (const src of rec.sources) if (citing.has(src)) markChanged(rec.cellId, src, heldBefore?.get(src));
      for (const src of citing) {
        const held = heldText(src);
        if (held !== undefined) settleHeld(src, held);
      }
      askTexts(citing);
    }
    if (ds?.list !== undefined && ds.verify !== undefined) {
      for (const rec of recs) {
        if (citing !== undefined && !rec.sources.some((src) => citing.has(src))) continue;
        const r = await verifyOne(rec.cellId, citing !== undefined && citing.size > 0);
        if (r === "stale") refuseByVerdict(rec.cellId);
        else if (r !== "failed") releaseVerdict(rec.cellId);
      }
    }
    if (citing === undefined && (ds?.list === undefined || ds.verify === undefined)) {
      const notLiveAtOpen = (id: string): boolean => {
        const e = rawById.get(id);
        return e === undefined || e.forgotten === true;
      };
      for (const rec of recs) if (rec.sources.some((src) => notLiveAtOpen(src) && !detector.isMissing(src) && !listedLive(src))) suppressedDerived.add(rec.cellId);
    }
    const { purge, judged } = applyRefusals(recs);
    const st = standingWiring;
    if (st !== undefined) {
      const cited = new Set(st.store.snapshot().all().flatMap((a) => a.evidence.map((e) => e.cellId)));
      for (const id of purge) if (cited.has(id)) await st.store.purge(id);
    }
    return judged;
  };
  refuseErasedCiting = async (cellIds, sourceGone) => {
    const report = ++erasureReports;
    const recs = await derivedSources();
    const erasedNow = new Set(cellIds.filter((id) => !sourceGone.has(id)));
    if (recs !== undefined) for (const rec of recs) if (rec.sources.some((src) => erasedNow.has(src))) erasedCiting.set(rec.cellId, report), derivedStore?.cascade !== undefined && ordersOpen.add(rec.cellId);
    const st = standingWiring;
    if (st !== undefined) for (const id of cellIds) await st.store.purge(id);
    await suppressStaleDerived(new Set<string>());
  };
  judgeMissingCiting = () => suppressStaleDerived(new Set<string>());
  const refuseAtOnce = (cellIds: Iterable<string>): void => {
    const was = floors.suppressed();
    const now = new Set([...was, ...cellIds]);
    if (now.size === was.length) return;
    warm.retriever.setSuppressed(now);
    floors.setSuppressed(now);
    source.invalidate();
  };
  const stopOrders = ds?.watchOrders?.((cellIds, erased) => {
    if (erased) return cellIds.forEach((id) => (ordersOpen.delete(id), noLongerThere(id)));
    const report = ++erasureReports;
    for (const id of cellIds) erasedCiting.set(id, report), ordersOpen.add(id);
    refuseAtOnce(cellIds);
    const st = standingWiring;
    if (st === undefined) return;
    void (async () => {
      const cited = new Set(st.store.snapshot().all().flatMap((a) => a.evidence.map((e) => e.cellId)));
      for (const id of cellIds) if (cited.has(id)) await st.store.purge(id);
    })().catch(() => versionKeeper.notePurgeFailure());
  });
  session._attachOrders(() => (stopOrders?.(), (soon.of = "closed"), clearTimeout(soon.timer)));
  const refuseChangedCiting = (cellIds: Iterable<string>, heldBefore: ReadonlyMap<string, string | undefined>): void => {
    const moved = new Set(cellIds);
    const from = new Set(moved);
    try {
      for (let grew = true; grew; ) {
        grew = false;
        for (const id of labelOf.keys()) {
          if (from.has(id)) continue;
          const sources = lineageLookup(id);
          if (sources === undefined || !sources.some((src) => from.has(src))) continue;
          from.add(id);
          for (const src of sources) if (moved.has(src)) markChanged(id, src, heldBefore.get(src));
          grew = true;
        }
      }
    } catch {
    }
    refuseAtOnce([...from].filter((id) => !moved.has(id)));
  };
  fullTextHeld = (cellId, body) => {
    const viaRefetch = changedByRefetch === cellId;
    changedByRefetch = undefined;
    if (changes === undefined) return;
    if (![...changes.marks.values()].some((m) => m.has(cellId))) {
      if (!citedSources.has(cellId)) return;
      const digest = textDigest(body.plaintext);
      const before = changes.heldDigest.get(cellId);
      if (viaRefetch || before === undefined || before === digest) {
        changes.heldDigest.set(cellId, digest);
        return;
      }
      textMoved(cellId);
    }
    if (!settleHeld(cellId, body) || lastRecs === undefined) return;
    applyRefusals(lastRecs);
    void suppressStaleDerived(new Set<string>()).catch(() => versionKeeper.notePurgeFailure());
  };
  const standingOwed = new Set<string>();
  const purgeOwed = new Set<string>();
  const purgeExact = async (st: StandingWiring, id: string): Promise<void> => {
    try {
      await st.store.purge(id);
      purgeOwed.delete(id);
    } catch (e) {
      purgeOwed.add(id);
      throw e;
    }
  };
  const letGo = async (ids: readonly string[]): Promise<void> => {
    if (ids.length === 0) return;
    await versionKeeper.dropGone(ids);
    const st = standingWiring;
    if (st !== undefined) {
      const cited = new Set(st.store.snapshot().all().flatMap((a) => a.evidence.map((e) => e.cellId)));
      for (const id of ids) {
        if (cited.has(id)) await purgeExact(st, id).catch(() => versionKeeper.notePurgeFailure());
        st.index.forget(id);
      }
    }
    for (const id of ids) await audited?.(id), erasureReasons.delete(id);
    await bus.publishHosts(ids).catch(() => versionKeeper.notePurgeFailure());
  };
  const reverifyRefused = (): void => {
    if (ds?.verify === undefined || verifyRefused.size === 0) return;
    const due = [...verifyRefused].filter((id) => (verifyRetry.get(id)?.due ?? 0) <= passes);
    if (due.length === 0) return;
    inFreshScope({}, () => {
      for (const id of due) {
        void verifyOne(id)
          .then((r) => {
            if (!verifyRefused.has(id)) return;
            if (r === "fresh" || r === "none") {
              releaseVerdict(id);
              if (lastRecs !== undefined) applyRefusals(lastRecs);
              return;
            }
            const wait = Math.min((verifyRetry.get(id)?.wait ?? 1) * 2, RETRY_MAX_PASSES);
            verifyRetry.set(id, { due: passes + wait, wait });
          })
          .catch(() => {});
      }
    });
  };
  versionKeeper.onPass = async () => {
    passes++;
    askOwedTexts();
    reverifyRefused();
    const st = standingWiring;
    if (st === undefined || purgeOwed.size === 0) return;
    let failed: unknown;
    for (const id of [...purgeOwed]) await purgeExact(st, id).catch((e: unknown) => (failed = e ?? new Error("purge failed")));
    if (failed !== undefined) throw failed;
  };
  bus.subscribe((cellId) => {
    standingOwed.delete(cellId);
    purgeOwed.delete(cellId);
  });
  const purgeDrawn = async (st: StandingWiring, id: string, prints: ReadonlySet<string>): Promise<void> => {
    const drawn = (a: StandingAnswer): boolean => a.evidence.some((e) => e.cellId === id && prints.has(e.fingerprint));
    if (st.store.purgeWhere !== undefined) return void (await st.store.purgeWhere(drawn));
    const others = st.store.snapshot().all().filter((a) => a.evidence.some((e) => e.cellId === id) && !drawn(a));
    await st.store.purge(id);
    for (const a of others) await st.store.record(a);
  };
  let standingUnjudged = false;
  const purgeChangedStanding = async (only?: ReadonlySet<string>): Promise<number> => {
    const st = standingWiring;
    if (st === undefined) return 0;
    const recorded = new Map<string, Map<string, EvidenceRef>>();
    for (const a of st.store.snapshot().all()) {
      for (const ev of a.evidence) {
        if (only !== undefined && !only.has(ev.cellId)) continue;
        let refs = recorded.get(ev.cellId);
        if (refs === undefined) recorded.set(ev.cellId, (refs = new Map()));
        refs.set(ev.fingerprint, ev);
      }
    }
    if (recorded.size === 0) return 0;
    if (only === undefined && st.provisional()) standingUnjudged = true;
    const exactOnly = st.scope === "label+body";
    const unfiled = new Set<string>();
    const leftView = new Set<string>();
    if (exactOnly && opts.standingLabelOf === undefined) for (const id of recorded.keys()) if (!labelOf.has(id) && !detector.isMissing(id)) (versionKeeper.tieOf(id) === undefined ? leftView : unfiled).add(id);
    for (const id of unfiled) standingOwed.add(id);
    let purged = 0;
    for (const id of leftView) {
      await purgeExact(st, id);
      purged++;
    }
    const ids = [...recorded.keys()].filter((id) => !unfiled.has(id) && !leftView.has(id));
    if (ids.length === 0) return purged;
    await st.index.refresh(ids);
    for (const id of ids) {
      const refs = [...(recorded.get(id)?.values() ?? [])];
      const now = st.index.lookup(id);
      if (now === undefined && detector.isMissing(id)) continue;
      if (exactOnly && (now === undefined || fingerprintScope(now) !== "label+body")) continue;
      const changed = refs.filter((ref) => st.index.lookup(id, ref) !== ref.fingerprint);
      const kept = only === undefined && now !== undefined ? changed.filter((ref) => st.unjudgeable(id, ref)) : [];
      if (now === undefined || changed.length > kept.length) {
        const drop = new Set(changed.filter((ref) => !kept.includes(ref)).map((ref) => ref.fingerprint));
        await (exactOnly ? purgeExact(st, id) : drop.size === refs.length || now === undefined ? st.store.purge(id) : purgeDrawn(st, id, drop));
        purged++;
      }
    }
    return purged;
  };
  labelOf.onFiled = (id) => {
    if (provisionalFor(id)) {
      const held = heldText(id);
      if (held !== undefined && settleHeld(id, held) && lastRecs !== undefined) {
        applyRefusals(lastRecs);
        void suppressStaleDerived(new Set<string>()).catch(() => versionKeeper.notePurgeFailure());
      }
    }
    if (standingWiring === undefined || !standingOwed.delete(id)) return;
    let work: Promise<unknown>;
    try {
      work = inFreshScope({}, () => whileWaitedOn(versionWaitScope, () => purgeChangedStanding(new Set([id]))));
    } catch (e) {
      work = Promise.reject(e);
    }
    versionKeeper.joinMovedWork(work);
  };
  if (absentAtOpen.length > 0) warm.retriever.setListingWithheld(floors.withheld());
  const feedLost = feed === undefined ? 0 : feed.status.predecessorLost + feed.status.inodeReused + feed.status.predecessorPartial + feed.status.malformed + feed.status.foreign + feed.status.rewrites + feed.status.prefixUnverified;
  const feedVouches = feed !== undefined && feedReadAtOpen && feedLost === 0;
  const changeKept = follower?.status.keptPosition;
  const portIdentity = opts.port.agentIdHash;
  const composedPort =
    opts.port instanceof FederatedReadPort || typeof (opts.port as { readonly identityNote?: unknown }).identityNote === "string"
      ? "a federation, whose other sources' cells no line reports"
      : opts.port instanceof MarkdownDirPort
        ? "a Markdown folder, whose notes no line reports"
        : undefined;
  const changeCoversPort = composedPort === undefined && portIdentity !== undefined && portIdentity === changeIdentity;
  const changesCovered = changeCoversPort && changeKept?.cleanAtStart === true;
  const trustKept = listedAtOpen || (feedVouches && changesCovered);
  let late = { deleted: 0, deleteFailures: 0, listFailed: false };
  const trustPostponed = !trustKept && lister !== undefined;
  const emptyStore = !trustKept && !trustPostponed;
  if (!emptyStore) persistent?.releasePrior();
  else if (!distrustNow && persistent !== undefined) late = await persistent.distrustPrior();
  let standingEmptied = 0;
  let standingFailed = false;
  if (emptyStore && standingWiring !== undefined) {
    try {
      await standingWiring.store.load?.();
      const before = standingWiring.store.snapshot().all();
      for (const id of new Set(before.flatMap((a) => a.evidence.map((e) => e.cellId)))) await standingWiring.store.purge(id);
      standingEmptied = before.length - standingWiring.store.snapshot().all().length;
    } catch {
      standingFailed = true;
    }
  }
  if (emptyStore && (opts.bodyStore !== undefined || standingWiring !== undefined)) {
    const r = versionKeeper.atRestAtOpen;
    const atRest = (r?.distrusted ?? 0) + late.deleted;
    const deleteFailures = (r?.deleteFailures ?? 0) + late.deleteFailures;
    const listFailed = (r?.listFailed ?? false) || late.listFailed;
    const listingWhy = "there is no version listing";
    const feedWhy = feedReadAtOpen
      ? `the erasure feed lost, could not apply, or saw rewritten ${feedLost} line${feedLost === 1 ? "" : "s"} or file${feedLost === 1 ? "" : "s"} while no session was open (predecessorLost ${feed?.status.predecessorLost ?? 0}, inodeReused ${feed?.status.inodeReused ?? 0}, predecessorPartial ${feed?.status.predecessorPartial ?? 0}, malformed ${feed?.status.malformed ?? 0}, foreign ${feed?.status.foreign ?? 0}, rewrites ${feed?.status.rewrites ?? 0}, prefixUnverified ${feed?.status.prefixUnverified ?? 0})`
      : "the erasure feed is configured but its file was not present and readable at open";
    const changeWhy =
      follower === undefined
        ? "no change feed is followed (opt-in: changeFeed)"
        : !changeCoversPort
          ? `the change feed reports only its identity's own SAIHM cells, and this port ${composedPort !== undefined ? `is ${composedPort}` : portIdentity === undefined ? "carries no identity (agentIdHash), so none of its cells is shown to be one of them (a Markdown folder, or an adapter of the deployment's own)" : "carries another identity than the one the change feed follows"}`
          : changeKept?.atStart === "none"
            ? "the change feed had no kept position (its first session here, or the first since an upgrade)"
            : changeKept?.atStart === "unreadable"
              ? `the change feed's kept position could not be used (${changeKept.lastFailure ?? "unreadable"})`
              : follower.status.liveness?.live !== true
                ? `the change feed's writer is not live (${follower.status.liveness?.live === false ? follower.status.liveness.detail : "no heartbeat read"}): a change it has not written cannot be ruled out`
                : "the change feed read a gap, or a line it could not apply, after its kept position";
    const why = feedConfigured && feedVouches
      ? `the erasure feed reports erasures but not updates, ${changeWhy}, and ${listingWhy}, so an update made while no session was open cannot be learned`
      : feedConfigured
      ? `${feedWhy}, and ${listingWhy}, so an erasure made while no session was open cannot be learned`
      : "with no erasure feed and no version listing an erasure made while no session was open cannot be learned";
    const failed = deleteFailures > 0 || listFailed ? ` (${listFailed ? "the store could not be listed" : `${deleteFailures} delete${deleteFailures === 1 ? "" : "s"} failed`}: every copy an earlier session wrote stays refused)` : "";
    versionKeeper.emptiedAtOpen = {
      atRest,
      standing: standingEmptied,
      deleteFailures,
      listFailed,
      feedConfigured,
      note: `at open, ${atRest} at-rest body cop${atRest === 1 ? "y" : "ies"} and ${standingEmptied} standing answer${standingEmptied === 1 ? "" : "s"} kept from earlier sessions were deleted${failed}, because ${why}`,
    };
  }
  let keepChangePosition = false;
  if (follower !== undefined) {
    const r = versionKeeper.atRestAtOpen;
    const atRestKnown = !(distrustNow && opts.bodyStore !== undefined && persistent !== undefined && r === undefined);
    const emptiedClean = atRestKnown && (r?.deleteFailures ?? 0) + late.deleteFailures === 0 && !(r?.listFailed ?? false) && !late.listFailed && !standingFailed;
    keepChangePosition = trustKept || (emptyStore && emptiedClean);
  }
  const atOpen: { erasedSources: number; purgedChanged: number; suppressed: number; faults: number; settlePending?: number } = { erasedSources: 0, purgedChanged: 0, suppressed: 0, faults: 0 };
  await rm(tenantFilePath(opts.store.dir, LEGACY_ABSENCES.prefix, tenantId, LEGACY_ABSENCES.suffix), { force: true }).catch(() => {
    atOpen.faults++;
  });
  let ruleChecks = 0;
  const observedErased = new Set<string>();
  let ruleStillHeld = 0;
  let ruleFailedForgets = 0;
  let ruleLastFailure: string | undefined;
  let ruleNotRun: string | undefined;
  let ruleMissing: ReadonlyMap<string, string> = new Map();
  let ruleServed: ReadonlySet<string> = new Set();
  const markHidden = new Set<string>();
  const hideByMark = (raw: readonly IndexEntry[], why: string): string[] => {
    const fresh: string[] = [];
    for (const id of ds?.foundByMark?.(raw) ?? []) {
      if (ruleServed.has(id) || ruleHidden.has(id)) continue;
      ruleHidden.set(id, why);
      markHidden.add(id);
      fresh.push(id);
    }
    if (fresh.length > 0) refuseAtOnce(fresh);
    return fresh;
  };
  const keepUnjudged = (raw: readonly IndexEntry[]): void => {
    const read = new Set(raw.map((e) => e.cellId));
    for (const id of markHidden) {
      if (read.has(id)) markHidden.delete(id);
      else if (!ruleHidden.has(id)) ruleHidden.set(id, "found by its mark, not judged yet: the last check did not read it — hidden until one does");
    }
  };
  const RULE_CHECK_GRACE_MS = 2_000;
  let forgetsOut: Promise<void> = Promise.resolve();
  const forgetsInFlight = new Set<Promise<void>>();
  const forgetCallsOut = new Set<string>();
  const ruleCheck = ds?.ruleCheck !== undefined ? (input: Parameters<NonNullable<typeof ds.ruleCheck>>[0]) => ds.ruleCheck!(input) : undefined;
  let ruleWorkRunning = false;
  let ruleCheckBehind: { readonly raw: readonly IndexEntry[]; readonly listedNow: boolean; readonly budgetMs: number } | undefined;
  const runRuleCheck = async (raw: readonly IndexEntry[], listedNow: boolean, budgetMs: number, inWork = false): Promise<void> => {
    if (ruleCheck === undefined) return;
    if (ruleWorkRunning && !inWork) {
      ruleCheckBehind = { raw, listedNow, budgetMs };
      await suppressStaleDerived(new Set<string>());
      return;
    }
    await judgeByRule(ruleCheck, raw, listedNow, budgetMs);
  };
  const judgeByRule = async (check: NonNullable<typeof ruleCheck>, raw: readonly IndexEntry[], listedNow: boolean, budgetMs: number): Promise<void> => {
    const listing = { complete: listedNow, refused: versionKeeper.listRefused, commitment: (id: string) => (listedNow ? versionKeeper.listedVersion(id)?.commitment : undefined), version: (id: string) => (listedNow ? versionKeeper.listedVersion(id) : undefined), leavesOut: listedNow && versionKeeper.leavesOut };
    let r: Awaited<ReturnType<typeof check>>;
    await Promise.all([forgetsOut, ...forgetsInFlight]);
    const reportsBefore = erasureReports;
    const erasedBefore = erasedLog.length;
    const erasedSince = (): ReadonlySet<string> => new Set(erasedLog.slice(erasedBefore));
    let checkStopped = false;
    let forgetBegun = false;
    const inFlight = new Set<Promise<void>>();
    const outer = currentStep();
    const base = outer ?? cascadeStep;
    const inner: StepBounds = {
      get limitMs() {
        return outer?.limitMs ?? checkRunBounds.limitMs;
      },
      open: () => !checkStopped && base.open(),
      write: (op) => base.write(op),
      over: () => base.over?.() === true,
      beat: () => base.beat?.(),
      ...saihmCut,
      forgetOut: (cellId) => forgetCallsOut.has(cellId) || (outer?.forgetOut?.(cellId) ?? false),
      forgetting: (p, cellId, call) => {
        forgetBegun = true;
        const settled = p.then(() => undefined, () => undefined);
        inFlight.add(settled);
        forgetsInFlight.add(settled);
        void settled.then(() => {
          inFlight.delete(settled);
          forgetsInFlight.delete(settled);
        });
        if (cellId !== undefined && call !== undefined) {
          const id: string = cellId;
          forgetCallsOut.add(id);
          void call.then(() => forgetCallsOut.delete(id), () => forgetCallsOut.delete(id));
        }
        outer?.forgetting?.(p, cellId, call);
      },
    };
    try {
      const until = performance.now() + budgetMs;
      const readAt = indexReadAt.get(raw);
      const asked = Promise.resolve(withinStep(inner, () => check({ index: raw, listing, until, ...(readAt !== undefined ? { readAt } : {}) })));
      asked.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, fail) => {
        timer = setTimeout(() => {
          if (forgetBegun) return;
          checkStopped = true;
          fail(new Error(`the erase rule's check did not end within its deadline (${Math.round(budgetMs)} ms) and ${RULE_CHECK_GRACE_MS} ms more: the last answers stand`));
        }, Math.max(0, until + RULE_CHECK_GRACE_MS - performance.now()));
        timer.unref?.();
      });
      r = await Promise.race([asked, late]).finally(() => clearTimeout(timer));
    } catch (e) {
      checkStopped = true;
      forgetsOut = Promise.all([...inFlight]).then(() => undefined);
      ruleLastFailure = (e as Error).message;
      try {
        if (hideByMark(raw, "found by its mark, not judged yet: the check failed — hidden until one ends").length > 0) await suppressStaleDerived(new Set<string>());
      } finally {
        await forgetsOut;
      }
      return;
    }
    if (stepClosed() || cascadeFence.isShut) return;
    if (r === undefined) {
      ruleNotRun = undefined;
      ruleHidden.clear();
      ruleStands = new Map();
      keepUnjudged(raw);
    } else if (r.notRun !== undefined) {
      ruleNotRun = r.notRun;
      ruleHidden.clear();
      ruleStands = new Map();
      const since = erasedSince();
      for (const [id, why] of r.hidden) if (!since.has(id)) ruleHidden.set(id, why);
      keepUnjudged(raw);
      refuseAtOnce(r.hidden.keys());
    } else {
      ruleChecks++;
      ruleNotRun = undefined;
      ruleHidden.clear();
      ruleStands = r.unlisted ?? new Map();
      const since = erasedSince();
      for (const [id, why] of r.hidden) if (!since.has(id)) ruleHidden.set(id, why);
      keepUnjudged(raw);
      refuseAtOnce(r.hidden.keys());
      for (const id of [...r.hidden.keys(), ...r.forgotten, ...(r.recordedErased ?? [])]) ordersOpen.delete(id);
      ruleServed = new Set(r.served);
      for (const id of r.served) if ((erasedCiting.get(id) ?? 0) <= reportsBefore) erasedCiting.delete(id), ordersOpen.delete(id);
      for (const id of r.forgotten) noteErased(id);
      for (const id of r.served) if (erasedSummaries.has(id) && !since.has(id)) cameBack.add(id);
      ruleStillHeld = r.stillHeld?.length ?? 0;
      ruleFailedForgets += r.failed.length;
      ruleHeld = r.held;
      ruleMissing = r.missing;
      if (!listedNow && opts.port.listVersionsPage !== undefined) versionKeeper.heardById(r.notFound ?? [], r.foundById ?? []);
      if (r.notKept !== undefined) ruleLastFailure = r.notKept;
      if (r.held.length > 0) await versionKeeper.withholdMissing(r.held, () => false);
      const seenGone = r.observedErased ?? [];
      for (const id of seenGone) observedErased.add(id);
      if (seenGone.length > 0) await versionKeeper.withholdMissing(seenGone, () => false);
      const notHeld = new Set(r.notHeld ?? []);
      const gone = [...r.gone.keys()].filter((id) => !goneBefore.has(id));
      goneBefore = new Set(r.gone.keys());
      for (const id of gone) erasureReasons.set(id, r.gone.get(id)!);
      await letGo([...new Set([...gone, ...notHeld])]);
      const erased = r.forgotten.filter((id) => !notHeld.has(id));
      if (erased.length > 0) await publishBounded(erased, true).catch(() => versionKeeper.notePurgeFailure());
      for (const id of verifyRefused) if (ruleServed.has(id)) verifyRetry.set(id, { due: passes, wait: 1 });
      reverifyRefused();
    }
    await suppressStaleDerived(new Set<string>());
  };
  versionKeeper.onListed = async (raw, listedNow) => {
    await runRuleCheck(raw, listedNow, listingBounds.pageMs);
    if (listedNow && standingUnjudged) {
      standingUnjudged = false;
      await purgeChangedStanding();
    }
  };
  if (ruleCheck !== undefined) {
    versionKeeper.onRead = (raw) => {
      hideByMark(raw, "found by its mark, not judged yet: hidden until a check judges it");
    };
  }
  versionKeeper.summaries = () => ({
    checks: ruleChecks,
    hidden: new Set([...ruleHidden.keys(), ...[...ordersOpen].filter((id) => knownId(id))]).size,
    erased: erasedSummaries.size - cameBack.size,
    failed: ruleFailedForgets,
    held: ruleHeld.length,
    missing: [...ruleMissing].map(([original, why]) => ({ original, why })),
    ...(ruleStillHeld > 0 ? { stillHeld: ruleStillHeld } : {}),
    ...(ruleLastFailure !== undefined ? { lastFailure: ruleLastFailure } : {}),
    ...(observedErased.size > 0 ? { observedErased: observedErased.size } : {}),
    ...(ruleNotRun !== undefined ? { notRun: ruleNotRun } : {}),
  });
  try {
    const listedForgotten = new Set<string>();
    const absent = new Set<string>();
    if (standingWiring !== undefined) {
      await standingWiring.store.load?.();
      for (const a of standingWiring.store.snapshot().all()) {
        for (const ev of a.evidence) {
          const e = rawById.get(ev.cellId);
          if (e === undefined) absent.add(ev.cellId);
          else if (e.forgotten) listedForgotten.add(ev.cellId);
        }
      }
    }
    if (ds?.list !== undefined) for (const rec of await ds.list()) for (const src of rec.sources) if (rawById.get(src.cellId)?.forgotten === true) listedForgotten.add(src.cellId);
    if (ds?.list !== undefined) for (const rec of await ds.list()) for (const src of rec.sources) if (!rawById.has(src.cellId)) absent.add(src.cellId);
    if (absent.size > 0) {
      for (const id of absent) versionKeeper.noteMissingAtOpen(id, undefined);
      detector.watchMissing(absent, openReadBegan);
      await versionKeeper.withholdMissing([...absent], listedLive);
    }
    if (ruleCheck !== undefined) {
      for (const rec of (await ds?.list?.()) ?? []) ruleHidden.set(rec.cellId, "the open's first check of its originals has not ended");
      for (const id of ds?.foundByMark?.(raw) ?? []) if (!ruleHidden.has(id)) ruleHidden.set(id, "found by its mark: the open's first check has not ended");
      refuseAtOnce(ruleHidden.keys());
      await suppressStaleDerived(new Set<string>());
    }
    const owed = ds !== undefined ? [...listedForgotten] : [];
    for (const id of owed) cascadeOwed.add(id);
    let publishFailure: { readonly e: unknown } | undefined;
    try {
      if (listedForgotten.size > 0) await bus.publish([...listedForgotten]);
    } catch (e) {
      publishFailure = { e };
    }
    if (ruleCheck !== undefined || owed.length > 0) {
      const settleMs = openSettleBound(opts.openSettleMs);
      let stopped = false;
      const takeBehind = (): typeof ruleCheckBehind => {
        const q = ruleCheckBehind;
        ruleCheckBehind = undefined;
        return q;
      };
      ruleWorkRunning = true;
      const fence = new WriteFence();
      const bounds: StepBounds = {
        get limitMs() {
          return checkRunBounds.limitMs;
        },
        open: () => !fence.isShut,
        write: (op) => fence.run(op),
        over: () => fence.over,
        beat: () => fence.beat(),
        ...saihmCut,
      };
      const done = inFreshScope({ phase: {} }, () =>
        whileWaitedOn(versionWaitScope, () => withinStep(bounds, async () => {
          try {
            try {
              await runRuleCheck(raw, listedAtOpen, settleMs, true);
            } catch {
              atOpen.faults++;
            }
            const notedAt = stopped ? undefined : await ordersNoted(fence, owed).catch(() => void atOpen.faults++);
            for (const id of owed) {
              if (stopped || (notedAt !== undefined && saihmCut.cut())) break;
              cascadeOwed.delete(id);
              try {
                await cascadeOne(id, notedAt ?? undefined);
              } catch {
                atOpen.faults++;
              }
            }
            for (let q = takeBehind(); q !== undefined && !stopped; q = takeBehind()) {
              await runRuleCheck(q.raw, q.listedNow, q.budgetMs, true).catch(() => versionKeeper.notePurgeFailure());
            }
          } finally {
            ruleWorkRunning = false;
          }
        })),
      ).catch(() => {
        atOpen.faults++;
      });
      session._attachRuleWork({
        done,
        stop: (until) => {
          stopped = true;
          closeHostOwed();
          return fence.shutNow(until);
        },
      });
      if (settleMs > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([done, new Promise<void>((r) => (timer = setTimeout(r, settleMs)))]).finally(() => clearTimeout(timer));
      }
    }
    if (publishFailure !== undefined) throw publishFailure.e;
    atOpen.erasedSources = listedForgotten.size;
    atOpen.purgedChanged = await purgeChangedStanding();
    atOpen.suppressed = await suppressStaleDerived();
  } catch {
    atOpen.faults++;
  }
  if (changes !== undefined && changes.marks.size > 0) refuseAtOnce(changes.marks.keys());
  if (changes !== undefined && changes.marks.size > 0) askTexts([...changes.marks.values()].flatMap((m) => [...m.keys()]));
  versionKeeper.derivedAtOpen = atOpen;
  onMoved = async (ids) => {
    const heldBefore = new Map(ids.map((id) => [id, changes?.heldDigest.get(id)] as const));
    refuseChangedCiting(ids, heldBefore);
    await purgeChangedStanding(new Set(ids));
    await suppressStaleDerived(new Set(ids), heldBefore);
  };
  textMoved = (id) => {
    void onMoved([id]).catch(() => versionKeeper.notePurgeFailure());
  };
  warm.retriever.setHitsJudge((hits) => {
    const store = ds;
    if (store?.verify === undefined) return undefined;
    const drawnFrom = new Map<string, Set<string>>();
    try {
      for (const h of hits) {
        const derivedCells = new Set<string>();
        const climb = (id: string): void => {
          const sources = lineageLookup(id);
          if (sources === undefined || derivedCells.has(id)) return;
          derivedCells.add(id);
          for (const src of sources) climb(src);
        };
        climb(h.cellId);
        if (derivedCells.size > 0) drawnFrom.set(h.cellId, derivedCells);
      }
    } catch {
      return undefined;
    }
    if (drawnFrom.size === 0) return undefined;
    const judged = new Set([...drawnFrom.values()].flatMap((cells) => [...cells]));
    return new Promise<ReadonlySet<string>>((resolve) => {
      const now = new Map<string, "fresh" | "stale" | "none" | "failed">();
      let decided = false;
      const decide = (): void => {
        if (decided) return;
        decided = true;
        const out = new Set<string>();
        let unjudged = 0;
        let earlier = 0;
        for (const [hit, cells] of drawnFrom) {
          let stale = false;
          let unknown = false;
          let usedEarlier = false;
          for (const id of cells) {
            const r = now.get(id);
            const v = r === "fresh" || r === "none" ? "fresh" : r === "stale" ? "stale" : verdicts.get(id);
            if (r !== "fresh" && r !== "none" && r !== "stale" && v !== undefined) usedEarlier = true;
            if (v === "stale") stale = true;
            else if (v === undefined) unknown = true;
          }
          if (stale || unknown) out.add(hit);
          if (!stale && unknown) unjudged++;
          else if (!stale && usedEarlier) earlier++;
        }
        derivedServing.unjudged += unjudged;
        derivedServing.earlierVerdict += earlier;
        resolve(out);
      };
      const turn = setImmediate(decide);
      void Promise.all(
        [...judged].map(async (id) => {
          now.set(id, await verifyOne(id));
        }),
      )
        .then(() => {
          clearImmediate(turn);
          const stale = new Set([...judged].filter((id) => now.get(id) === "stale"));
          if (stale.size > 0) {
            const refused = [...drawnFrom].filter(([, cells]) => [...cells].some((id) => stale.has(id))).map(([hit]) => hit);
            for (const id of stale) refuseByVerdict(id);
            refuseAtOnce([...stale, ...refused]);
            void suppressStaleDerived(new Set<string>()).catch(() => versionKeeper.notePurgeFailure());
          }
          decide();
        })
        .catch(() => decide());
    });
  });
  onAnnounced = async (ids) => {
    if (standingWiring !== undefined && standingWiring.scope === "label") for (const id of new Set(ids)) await standingWiring.store.purge(id);
  };
  if (movedAtOpen.length > 0) {
    const moved = [...new Set(movedAtOpen)];
    const heldBefore = new Map(moved.map((id) => [id, heldAtRest.get(id) ?? changes?.heldDigest.get(id)] as const));
    try {
      refuseChangedCiting(moved, heldBefore);
      await suppressStaleDerived(new Set(moved), heldBefore);
      const reads = [...new Set(moved.flatMap((id) => {
        const r = textsReading.get(id);
        return r === undefined ? [] : [r];
      }))];
      const settleMs = openSettleBound(opts.openSettleMs);
      if (reads.length > 0 && settleMs > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([Promise.all(reads), new Promise<void>((r) => (timer = setTimeout(r, settleMs)))]);
        clearTimeout(timer);
      }
      const pending = moved.filter((id) => textsReading.has(id)).length;
      if (pending > 0) atOpen.settlePending = pending;
    } catch {
      atOpen.faults++;
    }
  }
  heldAtRest.clear();
  movedAtOpen.length = 0;
  let announcedPurged = true;
  if (startAnnounced.length > 0) {
    try {
      await onAnnounced(startAnnounced);
    } catch {
      atOpen.faults++;
      announcedPurged = false;
    }
    try {
      await onMoved(startAnnounced);
    } catch {
      atOpen.faults++;
    }
    try {
      await session.checkErasures();
    } catch {
      atOpen.faults++;
    }
  }
  if (follower !== undefined && keepChangePosition && announcedPurged) await follower.keepPosition();
  opening = false;
  retryOpenOwed();
  if (owedLoaded.length > 0) {
    const loaded = owedLoaded;
    setTimeout(() => {
      if (!hostOwedClosed) void bus.publishHosts(loaded).catch(() => versionKeeper.notePurgeFailure());
    }, 0).unref?.();
  }
  session._attachHostOwed(closeHostOwed, shutHostOwed, beginHostClose);
  session._attachCascades({
    settled: async (until) => {
      while (cascadesOut.size > 0) if (!(await settledBy(Promise.allSettled([...cascadesOut]), until))) return;
      await settledBy(hostIdle(), until);
    },
    shut: async (until) => {
      const landed = cascadeFence.shutNow(until);
      endSaihmWaits();
      await landed;
    },
  });
  bus.hostsFromNow();
  const owed = soon.of === "owed";
  if (soon.of !== "closed") soon.of = session;
  if (owed) checkSoon();
  return session;
}
