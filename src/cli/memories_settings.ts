import { MOST_TEXTS, type CellsState } from "../saihm_client/cells_port.js";

export interface MemoriesSettings {
  readonly only?: readonly string[];
  readonly except?: readonly string[];
}

export const MOST_MEMORY_WORDS = 50, MOST_WORD_CHARS = 120;
export function memoriesProblem(v: unknown): string | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return '"memories" must be an object';
  for (const [key, list] of Object.entries(v)) {
    if (key !== "only" && key !== "except") return `"memories" has a field this version does not know: ${JSON.stringify(key)}`;
    if (!Array.isArray(list) || list.length === 0 || list.length > MOST_MEMORY_WORDS || list.some((x) => typeof x !== "string" || x.trim() === "" || x.length > MOST_WORD_CHARS)) return `"memories.${key}" must be a list of 1 to ${MOST_MEMORY_WORDS} texts of at most ${MOST_WORD_CHARS} characters`;
  }
  return undefined;
}

const POINTS = /[\u0300-\u036F\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E8\u06EA-\u06ED]/g;
const plain = (line: string): string =>
  line.replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, "").replace(/[\u2018-\u201B\u02BC`\u00B4]/g, "'").replace(/[\u201C-\u201F\u00AB\u00BB]/g, '"').normalize("NFKD").replace(POINTS, "").toLowerCase()
    .replace(/[ßςıœæđðłø]/g, (c) => ALIKE[c]!).replace(/[\p{Pd}\u2212]/gu, "-").replace(/\s+/g, " ").trim();
const ALIKE: Readonly<Record<string, string>> = { ß: "ss", ς: "σ", ı: "i", œ: "oe", æ: "ae", đ: "d", ð: "d", ł: "l", ø: "o" };
const LETTER = /[\p{L}\p{N}\p{M}]/u, MARK = /\p{M}/u, LATIN = /[\p{sc=Latin}\p{N}]/u, UNPARTED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;
const parted = (a: string | undefined, b: string | undefined): boolean => a === undefined || b === undefined || (!MARK.test(b) && (!LETTER.test(a) || !LETTER.test(b) || LATIN.test(a) !== LATIN.test(b) || UNPARTED.test(a) || UNPARTED.test(b)));
function hasWords(line: string, words: string): boolean {
  for (let at = line.indexOf(words); at >= 0; at = line.indexOf(words, at + 1)) if (parted(line[at - 1], words[0]) && parted(words.at(-1), line[at + words.length])) return true;
  return false;
}

export class Wanted {
  private readonly only: ReadonlyMap<string, string> | undefined;
  private readonly except: ReadonlyMap<string, string> | undefined;
  private readonly met = new Set<string>();

  constructor(s: MemoriesSettings) {
    const all = (list: readonly string[] | undefined): ReadonlyMap<string, string> | undefined => list && new Map(list.map((x) => [x, plain(x)]));
    this.only = all(s.only);
    this.except = all(s.except);
  }

  readonly wants = (firstLine: string, cut = false): boolean | undefined => {
    const line = plain(firstLine), among = (list: ReadonlyMap<string, string>, has: (words: string) => boolean): boolean => [...list].filter(([x, words]) => words !== "" && has(words) && this.met.add(x)).length > 0;
    const only = this.only === undefined || among(this.only, (words) => hasWords(line, words)), except = this.except !== undefined && among(this.except, (words) => line.includes(words));
    return except ? false : !cut ? only : this.except === undefined && only ? true : undefined;
  };

  get unmet(): readonly string[] {
    return [...(this.only?.keys() ?? []), ...(this.except?.keys() ?? [])].filter((x) => !this.met.has(x));
  }
}

export interface MemoriesState extends CellsState {
  readonly unmet?: readonly string[];
  readonly unopened?: string;
}

export function memoriesStateOf(v: unknown): MemoriesState | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>, count = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
  const { shown, unread, notHeld, unwanted, waiting, lookedAt, failed, unmet, unopened } = o;
  if (!count(shown) || !count(unread) || !count(notHeld) || !count(unwanted)) return undefined;
  return { shown, unread, notHeld, unwanted, ...(count(waiting) && waiting > 0 ? { waiting } : {}), ...(count(lookedAt) ? { lookedAt } : {}), ...(typeof failed === "string" ? { failed: failed.slice(0, 300) } : {}), ...(typeof unopened === "string" ? { unopened: unopened.slice(0, 300) } : {}), ...(Array.isArray(unmet) && unmet.length > 0 ? { unmet: unmet.filter((x): x is string => typeof x === "string").slice(0, 2 * MOST_MEMORY_WORDS) } : {}) };
}

export function memoriesLine(s: MemoriesState, now = Date.now()): string {
  const n = (k: number, one: string, more: string): string => `${k} ${k === 1 ? one : more}`;
  const ago = s.lookedAt === undefined ? undefined : Math.max(0, Math.round((now - s.lookedAt) / 60_000));
  return `SAIHM memories: ${[
    s.unopened !== undefined ? `none searched: their index can't be opened (${s.unopened})` : s.lookedAt === undefined ? "none searched yet" : `${s.shown} searched`,
    ...(s.unread > 0 && s.unopened === undefined ? [`${s.unread} of them by their first lines alone until SHM has read them${s.shown > MOST_TEXTS ? `, which it does with the newest ${MOST_TEXTS}, and with any other one when a question finds it` : ""}`] : []),
    ...(s.waiting !== undefined ? [`${n(s.waiting, "more comes", "more come")} once SHM has read ${s.waiting === 1 ? "it: its first line goes on" : "them: their first lines go on"}, and what stands there can leave ${s.waiting === 1 ? "it" : "them"} out`] : []),
    ...(s.notHeld > 0 ? [`${n(s.notHeld, "more isn't", "more aren't")} on this device, so SHM leaves ${s.notHeld === 1 ? "it" : "them"} out: one that SAIHM reads here, which counts as a read, is searched from then on`] : []),
    ...(s.notHeld > 0 && s.shown === 0 ? ["where your own SAIHM client names a file for its copy of them (SAIHM_RECALL_CACHE_PATH), SHM's service needs the same setting"] : []),
    ...(s.unwanted > 0 ? [`${n(s.unwanted, "is", "are")} left out by what shm setup was told`] : []),
    ...(s.lookedAt !== undefined && s.unmet !== undefined && s.notHeld === 0 ? [`no first line has ${s.unmet.map((x) => JSON.stringify(x)).join(" or ")}, which shm setup was told: is it written right?`] : []),
    ...(ago !== undefined ? [`looked at ${ago === 0 ? "just now" : ago < 120 ? `${n(ago, "minute", "minutes")} ago` : `${Math.round(ago / 60)} hours ago`}`] : []),
    ...(s.failed !== undefined ? [`the last look failed: ${s.failed}`] : []),
  ].join("; ")}`;
}
