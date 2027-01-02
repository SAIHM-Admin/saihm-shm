export interface IndexEntry {
  readonly cellId: string;
  readonly label: string;
  readonly epoch: number;
  readonly byteSize: number;
  readonly tier: string;
  readonly forgotten: boolean;
  readonly forgottenEpoch?: number;
}

export interface RecalledBody {
  readonly cellId: string;
  readonly plaintext: string;
  readonly epoch: number;
  readonly tier: string;
  readonly partial?: boolean;
  readonly seq?: string;
  readonly commitment?: string;
}

export interface OwnCellRead {
  readonly cellId: string;
  readonly seq: string;
  readonly commitment: string;
  readonly plaintext: string;
}

export interface RecallOptions {
  readonly timeoutMs?: number;
}

export interface StoredText {
  readonly cellId: string;
  readonly text: string;
  readonly low?: string;
  readonly start?: number;
  readonly name?: string;
  readonly marks?: Uint32Array;
}

export interface RecallFailing {
  readonly at: number;
  readonly ms: number;
  readonly inARow: number;
  readonly waiting?: true;
}

export interface SaihmReadPort {
  readonly tenantId: string;
  readonly agentIdHash?: string | undefined;
  readIndex(): Promise<IndexEntry[]>;
  recallByQuery(query: string, opts?: RecallOptions): Promise<RecalledBody[]>;
  recallByQueryWithMeta?(query: string, opts?: RecallOptions): Promise<RecallAnswer>;
  listVersionsPage?(after?: string, opts?: { readonly signal?: AbortSignal }): Promise<ListingPage>;
  labelOfBody?(plaintext: string): string;
  readonly readsCurrent?: boolean;
  readsCurrentFor?(cellId: string): boolean;
  recallFailing?(cellId: string): RecallFailing | undefined;
  recallOf?(cellId: string, query: string, opts?: RecallOptions): Promise<RecalledBody[]>;
  texts?(): Iterable<StoredText>;
  recallOwn?(cellId: string): Promise<{ readonly found: OwnCellRead | null; readonly servedBy?: string; readonly asOf?: string }>;
  readShared?(
    sharerAgentIdHash: string,
    sharerRecord: { readonly mldsaPubKey: string; readonly mlkemPubKey: string; readonly mlkemPubKeySelfSig: string },
    cellId: string,
  ): Promise<string | undefined>;
}

export interface ListingPage {
  readonly cells: readonly { readonly cellId: string; readonly seq: string | null; readonly commitment: string }[];
  readonly next: string | null;
  readonly asOf?: string;
  readonly servedBy?: string;
  readonly needNewer?: number;
}

export interface FirstLineRow {
  readonly cellId: string;
  readonly seq: string | null;
  readonly firstLine?: string;
  readonly copy?: "none" | "older";
}

export interface FirstLinesPage {
  readonly rows: readonly FirstLineRow[];
  readonly next: string | null;
  readonly total?: number;
  readonly notLoaded?: number;
  readonly needNewer?: number;
  readonly asOf?: string;
}

export interface RecallAnswer {
  readonly bodies: RecalledBody[];
  readonly servedBy?: string;
  readonly asOf?: string;
  readonly complete?: boolean;
  readonly missing?: number;
  readonly reason?: string;
  readonly needNewer?: number;
}

export interface RememberReceipt {
  readonly cellId: string;
  readonly shardId?: string;
  readonly seq?: string;
  readonly commitmentHash?: string;
  readonly commitment?: string;
  readonly at?: string;
}

export type ShareScope = "read" | "write" | "readwrite";

export interface ShareRecipient {
  readonly agentIdHash: string;
  readonly record?: {
    readonly mldsaPubKey: string;
    readonly mlkemPubKey: string;
    readonly mlkemPubKeySelfSig: string;
  };
}

export interface ShareOptions {
  readonly expiryEpoch?: string;
  readonly kind?: "temporary" | "permanent" | "syndicate";
}

export interface ShareReceipt {
  readonly cellId: string;
  readonly recipientAgentIdHash: string;
  readonly scope: ShareScope;
  readonly contractId?: string;
}

export interface ForgetReceipt {
  readonly complete?: boolean;
  readonly reason?: string;
  readonly destructionAnchor?: string;
  readonly at?: string;
}

export interface SaihmWritePort {
  remember(content: string): Promise<RememberReceipt>;
  forget(cellId: string): Promise<ForgetReceipt | void>;
  share(cellId: string, recipient: ShareRecipient, scope: ShareScope, opts?: ShareOptions): Promise<ShareReceipt>;
}

export type SaihmPort = SaihmReadPort & SaihmWritePort;

export class SaihmTransportError extends Error {
  readonly cause?: unknown;
  readonly code?: string;
  constructor(message: string, cause?: unknown, code?: string) {
    super(message);
    this.name = "SaihmTransportError";
    if (cause !== undefined) this.cause = cause;
    if (code !== undefined) this.code = code;
  }
}

export class PartialAnswerError extends SaihmTransportError {
  constructor(message: string) {
    super(message);
    this.name = "PartialAnswerError";
  }
}

export function nothingInAPart(e: unknown): [] {
  if (e instanceof PartialAnswerError) return [];
  throw e;
}

export class NoSaihmIdentityError extends SaihmTransportError {
  override readonly code = "no-identity" as const;
  constructor(readonly clientText: string) {
    super(`the tool reported an error: ${clientText}`);
    this.name = "NoSaihmIdentityError";
  }
}

export class IgnoredParameterError extends SaihmTransportError {
  override readonly code = "ignored-parameter" as const;
  constructor(readonly parameter: string, message: string) {
    super(message);
    this.name = "IgnoredParameterError";
  }
}
