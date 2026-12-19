export type ListSays =
  | "names-same"
  | "names-other"
  | "omits"
  | "incomplete"
  | "refuses";

export type ByIdSays =
  | "same"
  | "new"
  | "not-found"
  | "no-answer"
  | "refuses";

export interface OriginalState {
  readonly list: ListSays;
  readonly byId: ByIdSays;
  readonly order: boolean;
  readonly control: boolean;
  readonly vouch: boolean;
  readonly index: boolean;
}

export type Row = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;

export function ruleRow(s: OriginalState): Row {
  if (s.list === "names-same" || s.byId === "same") return 1;
  if (s.byId === "new" || (s.list === "names-other" && (s.byId === "no-answer" || s.byId === "refuses"))) return 2;
  const notFound = s.byId === "not-found";
  const mute = s.byId === "no-answer" || s.byId === "refuses";
  if (notFound && s.order) return 3;
  if (mute && s.order) return 9;
  if (!s.vouch) return s.index ? 10 : 11;
  if (notFound) return s.list === "omits" && s.control ? 4 : 5;
  if (s.byId === "refuses" || s.list === "refuses") return 7;
  return s.list === "omits" ? 6 : 8;
}

export type RowEffect = "erase" | "hide" | "serve" | "last";

export function rowEffect(row: Row): RowEffect {
  if (row === 3 || row === 4) return "erase";
  if (row === 1 || row === 10) return "serve";
  if (row === 8) return "last";
  return "hide";
}

export function rowReason(row: Row): string {
  switch (row) {
    case 1:
      return "SAIHM holds its original with the same text";
    case 2:
      return "its original has a new text in SAIHM: rebuild the summary, or erase it";
    case 3:
      return "its original was ordered erased and SAIHM no longer holds it";
    case 4:
      return "SAIHM no longer holds its original: its listing omits it, a read by id finds nothing, and the summary itself is still there";
    case 5:
      return "SAIHM does not find its original, but its listing is incomplete or the summary itself cannot be read back: asked again at the next check";
    case 6:
      return "SAIHM's listing omits its original and the read by id did not answer: asked again at the next check";
    case 7:
      return "SAIHM refuses to answer for its original (plan or sign-in): asked again at the next check";
    case 8:
      return "SAIHM could not be reached about its original: the last answer stands";
    case 9:
      return "its original was ordered erased and SAIHM could not confirm it yet: erased as soon as SAIHM answers";
    case 10:
      return "SAIHM cannot vouch for its original, and the index lists it";
    case 11:
      return "its original is missing: SAIHM cannot vouch for it and the index does not list it";
  }
}

export const SAIHM_REFUSALS: ReadonlySet<string> = new Set(["plan_inactive", "quota_hard_cap", "verification_failed"]);

export function refusedBySaihm(e: unknown): boolean {
  for (let x: unknown = e, depth = 0; x instanceof Error && depth < 8; x = (x as { readonly cause?: unknown }).cause, depth++) {
    const code = (x as { readonly code?: unknown }).code;
    if (typeof code === "string" && SAIHM_REFUSALS.has(code)) return true;
  }
  return false;
}

export const BRAKE_ORIGINALS = 20;
export const BRAKE_WINDOW_MS = 24 * 3_600_000;
