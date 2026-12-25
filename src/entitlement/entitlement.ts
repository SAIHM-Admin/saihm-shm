import { NoSaihmIdentityError } from "../saihm_client/types.js";

export const PAID_SUBSCRIPTION_TIERS: readonly string[] = Object.freeze(["PRO", "PRO_FAST", "ENTERPRISE", "ENTERPRISE_FAST"]);

export function isPaidSubscriptionTier(tier: unknown): tier is string {
  return typeof tier === "string" && PAID_SUBSCRIPTION_TIERS.includes(tier);
}

export const SAIHM_TIER_NAME = /^[A-Z][A-Z0-9_]{0,39}$/;

export function isSaihmAccountTier(tier: unknown): tier is string {
  return typeof tier === "string" && SAIHM_TIER_NAME.test(tier);
}

export interface SubscriptionSource {
  status(): Promise<unknown>;
}

export type EntitlementRefusal = "no-source" | "no-identity" | "status-failed" | "status-timeout" | "unpaid-tier" | "unknown-tier";

export class EntitlementError extends Error {
  readonly code: EntitlementRefusal;
  readonly tier: string | undefined;
  readonly cause?: unknown;
  constructor(code: EntitlementRefusal, message: string, tier?: string, cause?: unknown) {
    super(message);
    this.name = "EntitlementError";
    this.code = code;
    this.tier = tier;
    if (cause !== undefined) this.cause = cause;
  }
}

export interface Entitlement {
  readonly tier: string;
  readonly paid: boolean;
  readonly checkedAt: string;
  readonly status?: Readonly<Record<string, unknown>>;
}

export interface CheckEntitlementOptions {
  readonly timeoutMs?: number;
  readonly now?: () => Date;
  readonly attempts?: number;
  readonly retryDelayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export const DEFAULT_ENTITLEMENT_TIMEOUT_MS = 15_000;
export const DEFAULT_ENTITLEMENT_ATTEMPTS = 3;
export const DEFAULT_ENTITLEMENT_RETRY_DELAY_MS = 1_000;

const PREFIX = "SHM requires a SAIHM account (any plan, the free one included)";
const TIMED_OUT: unique symbol = Symbol("timed out");

function noIdentityIn(e: unknown): NoSaihmIdentityError | undefined {
  try {
    let at: unknown = e;
    for (let depth = 0; depth < 5 && at instanceof Error; depth++) {
      if (at instanceof NoSaihmIdentityError) return at;
      at = (at as { readonly cause?: unknown }).cause;
    }
  } catch {
  }
  return undefined;
}

function shown(tier: string): string {
  return JSON.stringify(tier.length > 40 ? `${tier.slice(0, 40)}…` : tier);
}

export async function checkEntitlement(source: SubscriptionSource | undefined, opts: CheckEntitlementOptions = {}): Promise<Entitlement> {
  const noSource = () => new EntitlementError("no-source", `${PREFIX}; no account source was given to confirm one. Pass your SAIHM client (or McpSaihmClient) as \`entitlement\`.`);
  if (typeof source !== "object" || source === null) throw noSource();
  let status: unknown;
  try {
    status = (source as { status?: unknown }).status;
  } catch (e) {
    throw new EntitlementError("status-failed", `${PREFIX}; the account source could not be read, so none could be confirmed.`, undefined, e);
  }
  if (typeof status !== "function") throw noSource();
  const call = status as (this: SubscriptionSource) => Promise<unknown>;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_ENTITLEMENT_TIMEOUT_MS;
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError(`checkEntitlement: timeoutMs must be a positive finite number of milliseconds, got ${String(timeoutMs)}`);
  }
  const attempts = opts.attempts ?? DEFAULT_ENTITLEMENT_ATTEMPTS;
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 10) {
    throw new RangeError(`checkEntitlement: attempts must be a whole number from 1 to 10, got ${String(attempts)}`);
  }
  const retryDelayMs = opts.retryDelayMs ?? DEFAULT_ENTITLEMENT_RETRY_DELAY_MS;
  if (typeof retryDelayMs !== "number" || !Number.isFinite(retryDelayMs) || retryDelayMs < 0) {
    throw new RangeError(`checkEntitlement: retryDelayMs must be a finite number of milliseconds, 0 or more, got ${String(retryDelayMs)}`);
  }
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let tier: unknown;
  let reportedStatus: Readonly<Record<string, unknown>> | undefined;
  for (let attempt = 1; ; attempt++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const reported = await Promise.race([
        Promise.resolve().then(() => call.call(source)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(TIMED_OUT), timeoutMs);
        }),
      ]);
      if (typeof reported === "object" && reported !== null && !Array.isArray(reported)) reportedStatus = reported as Readonly<Record<string, unknown>>;
      tier = reportedStatus !== undefined ? reportedStatus["tier"] : undefined;
      break;
    } catch (e) {
      const absent = noIdentityIn(e);
      if (absent !== undefined) {
        throw new EntitlementError("no-identity", `${PREFIX}; the SAIHM client found no SAIHM identity on this machine. It says: ${absent.clientText}`, undefined, absent);
      }
      if (attempt < attempts) {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        await sleep(retryDelayMs);
        continue;
      }
      const tried = attempts > 1 ? ` (${attempts} attempts)` : "";
      if (e === TIMED_OUT) {
        throw new EntitlementError(
          "status-timeout",
          `${PREFIX}; the SAIHM status call did not answer within ${timeoutMs} ms${tried}, so none could be confirmed. ` +
            "Check this machine's connection and try again. A first start of the SAIHM MCP server after an install or upgrade can take longer while it downloads: start it once beforehand (in code, entitlementTimeoutMs raises the limit).",
        );
      }
      throw new EntitlementError("status-failed", `${PREFIX}; the SAIHM status call failed${tried}, so none could be confirmed.`, undefined, e);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  if (isSaihmAccountTier(tier)) {
    return Object.freeze({
      tier,
      paid: isPaidSubscriptionTier(tier),
      checkedAt: (opts.now ?? (() => new Date()))().toISOString(),
      ...(reportedStatus !== undefined ? { status: reportedStatus } : {}),
    });
  }
  if (typeof tier === "string") {
    throw new EntitlementError("unknown-tier", `${PREFIX}; SAIHM reported the tier ${shown(tier)}, which is not a tier name, so no account could be confirmed.`, tier);
  }
  throw new EntitlementError("unknown-tier", `${PREFIX}; the SAIHM status carried no tier, so none could be confirmed.`);
}
