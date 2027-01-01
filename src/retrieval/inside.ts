import type { Around, Beside, InsideHit, Passages } from "../answer/answer_layer.js";
import type { StoredText } from "../saihm_client/types.js";
import { asksHeld, beginsWith, dayPoints, daysAsked, daysIn, A_LABEL, entriesIn, indentOf, isDay, isLikeName, isOfCalendar, isOlder, likelyDay, likeliness, meantBy, monthsIn, namesYear, nearest, nearestPlace, onlyDays, OTHER_YEAR, rather, SENTENCES, yearlyOf, type Entry, daysApart, isLone, writtenAs, isPageOf } from "./days.js";
import { namesIn } from "./names.js";
import { SMALL } from "./words.js";

export interface Passage {
  readonly cellId: string;
  readonly text: string;
  readonly found?: string;
  readonly name?: string;
  readonly below?: string;
  readonly repeats?: string;
  readonly another?: true;
  readonly asks?: string;
  readonly less?: number;
  readonly named?: true;
  readonly called?: true;
  readonly behind?: true;
  readonly second?: true;
  readonly more?: number;
  readonly on?: number;
  readonly around?: Around;
  readonly beside?: true;
  readonly having?: number;
}

const entriesRead = new WeakMap<StoredText, readonly Entry[]>();
function entriesOf(of: StoredText): readonly Entry[] {
  const its = entriesRead.get(of) ?? entriesIn(of.text, of.start ?? 0, of.cellId);
  if (!entriesRead.has(of)) entriesRead.set(of, its);
  return its;
}
const monthsRead = new WeakMap<StoredText, readonly Entry[]>();
function monthsOf(of: StoredText): readonly Entry[] {
  const its = monthsRead.get(of) ?? monthsIn(of.text, of.start ?? 0, of.cellId);
  if (!monthsRead.has(of)) monthsRead.set(of, its);
  return its;
}
export async function readAhead(texts: Iterable<StoredText>, going: () => boolean = () => true): Promise<void> {
  for (const of of texts) {
    if (entriesRead.has(of) && monthsRead.has(of)) continue;
    await new Promise<void>((next) => void setImmediate(next));
    if (!going()) return;
    entriesOf(of);
    monthsOf(of);
  }
}
const ENTRY_CHARS = 600;
const lengthOf = ({ text }: StoredText, { at, to }: Entry): number => text.slice(at, to).trim().length;
function besideOf(of: StoredText, e: Entry): Beside {
  const text = entryText(of, e), length = lengthOf(of, e), passage = onlyThere(of.text, e.at, text), year = yearOf(e);
  return { passage, ...(length > text.length ? { length: passage.indexOf(text) + length } : {}), ...(year === undefined ? {} : { year }), ...linesOf(of, e) };
}
const linesOf = ({ text }: StoredText, { at, lines }: Entry, above = at): Pick<Around, "lines"> => (lines !== undefined ? { lines: above === at ? lines : lines.filter((line) => text.lastIndexOf(line, at) < above) } : HAS_LINES.test(text.slice(0, at)) ? { lines: [] } : {});
const HAS_LINES = /^[ \t]*(?:\*\*|__|(?:={3,}|-{3,}|(?:19|20)\d\d:?)[ \t]*\r?$)/m;
function standsIn(of: StoredText, at: number): { readonly around?: Around } {
  const all = entriesOf(of), n = all.findIndex((x) => x.at > at), next = n < 0 ? undefined : all[n], e = n < 0 ? all.at(-1) : all[n - 1], known = (its: Around): { readonly around?: Around } => (Object.keys(its).length === 0 ? {} : { around: its });
  const name = next?.label === undefined ? -1 : of.text.lastIndexOf(next.label, next.at);
  if (name > (e?.at ?? -1) && at >= name) return known(at < name + next!.label!.length ? { lines: [] } : linesOf(of, next!, at));
  if (e === undefined) return {};
  const end = of.text.indexOf("\n", at), lines = of.text.slice(e.end, end < 0 ? undefined : end).split("\n").slice(1), indent = indentOf(of.text.slice(e.at, e.end));
  const year = at >= e.to ? undefined : yearOf(e);
  if (at >= e.to && lines.slice(0, -1).some((line) => /^(?: {1,3}(?=##))?#{1,6}\s/.test(line))) return {};
  if (of.text.slice(e.end, at).search(A_LABEL) >= 0) return known(year === undefined ? {} : { year });
  let body = isLone(of.text, e.end) ? "next" : "", close = true;
  const isOf = (line: string, i: number): boolean => {
    const isItem = AN_ITEM.test(line), isPart = line.trim() === "" || (e.label !== undefined && isLikeName(line, e.label) ? false : indentOf(line) > indent + 1 || body === "next") || (body === "items" && isItem) || (i === lines.length - 1 && close && isText(line));
    if (line.trim() === "") close = false;
    if (line.trim() !== "") body = body !== "" && isItem && !AN_ITEM.test(e.label ?? "") ? "items" : "";
    return isPart;
  };
  if (!(next?.label !== undefined && next.label === e.label && next.under === e.under) && !lines.every(isOf)) return known({ lines: [] });
  return known({ ...(year === undefined ? {} : { year }), ...linesOf(of, e) });
}
const AN_ITEM = /^\s*[-*+•]\s/;
const isText = (line: string): boolean => line.trim().split(/\s+/).length > 5 && !/^\s*(?:\*\*|__)|:\s*$/.test(line);
const isAgain = (a: Entry, b: Entry): boolean => a.under === b.under && !a.spans[0]!.year && !b.spans[0]!.year && a.spans[0]!.from === b.spans[0]!.from && likelyDay(a).spans[0]!.from !== likelyDay(b).spans[0]!.from;
const isTold = (e: Entry): boolean => e.spans.every((s) => s.year) || (e.likely !== undefined && e.ordered !== true);
const yearOf = (e: Entry): number | undefined => { const its = e.ordered === true || e.numbered === true ? likelyDay(e).spans.find((s) => s.year) : undefined; return its === undefined ? undefined : new Date(its.from * 86_400_000).getUTCFullYear(); };
function entryText({ text }: StoredText, { at, end, to }: Entry): string {
  const most = at + ENTRY_CHARS;
  return text.slice(at, to <= most ? to : Math.max(end, text.lastIndexOf("\n", most), text.lastIndexOf(". ", most) + 1)).trim();
}

const MORE_LINES = 8;
function onlyThere(text: string, at: number, part: string): string {
  if (at < 0 || text.indexOf(part) === at) return part;
  let from = at, to = at + part.length;
  for (let n = 0; n < MORE_LINES && to < text.length; n++) {
    const next = text.indexOf("\n", to + 1);
    to = next < 0 ? text.length : next;
    if (text.indexOf(text.slice(at, to)) === at) return text.slice(at, to);
  }
  for (let n = 0; n < MORE_LINES && from > 0; n++) {
    from = from < 2 ? 0 : text.lastIndexOf("\n", from - 2) + 1;
    if (text.indexOf(text.slice(from, at + part.length)) === from) return text.slice(from, at + part.length);
  }
  return part;
}

const STOP = new Set(("a an the and or but if then than that this these those of in on at to for from with without by as is are was were be been being am do does did doing done have has had having i me my we us our you your he him his she her it its they them their what which "
  + "who whom whose when where why how can could should would will shall may might must not no nor so such only own same too very just there here about into over under again further once all any both each few more most other some get gets got use used using make makes made want need know "
  + "tell say says way per out up down off").split(" "));
const LETTER = /[\p{L}\p{M}\p{N}]/u, NUMBER = /\p{N}/u, VERSION = /(?:^|[^\p{L}\p{M}\p{N}])v$/u;
const MOST_DAYS = 30;
const MOST_STEMS = 24;
const CLOSELY = 40;
const TO_TELL = 10;
const PLACES = 200;
const PASSAGE_CHARS = 260;
const READ_AT_ONCE = 100;
const LONGEST_MS = 250, CLOSELY_CHARS = 4_000_000;
const AT_ONCE = 250_000;

interface Stem {
  readonly begins: string;
  readonly most: number;
}
const ENDINGS = ["edly", "ing", "ies", "ied", "ed", "es", "ly", "s"] as const;
const DOUBLED = /([bdgmnprt])\1$|(?<=^.{4,})ll$/;
export function stemOf(word: string): Stem {
  const ending = ENDINGS.find((e) => word.endsWith(e) && word.length - e.length >= (e === "s" ? 3 : 4) && !(e === "s" && /[siu]s$/.test(word))) ?? "";
  const cut = word.slice(0, word.length - ending.length);
  const begins = /^(?:edly|ing|ed)$/.test(ending) && DOUBLED.test(cut) ? cut.slice(0, -1) : cut.length <= 4 ? cut : cut.replace(/e$|(?<=[b-df-hj-np-tv-z])y$/, "");
  return { begins, most: Math.max(begins.length > 3 ? 5 : 2, word.length - begins.length) };
}
export const isOf = ({ begins, most }: Stem, word: string): boolean => word.startsWith(begins) && word.length - begins.length <= most;
const TOLD_WORD = /\p{N}+(?:\.\p{N}+)+|[\p{L}\p{M}\p{N}]+/gu;
const stemsOf = (question: string): readonly Stem[] =>
  [...new Map((question.toLowerCase().replace(/(?<![\p{L}\p{M}\p{N}])v(?=\p{N}+\.\p{N})/gu, "").match(TOLD_WORD) ?? []).filter((w) => w.length > 1 && !STOP.has(w)).map(stemOf).map((s) => [s.begins, s])).values()].slice(0, MOST_STEMS);

export function lowerCase(text: string): string {
  const low = text.toLowerCase();
  return low.length === text.length ? low : text.replace(/\p{Lu}/gu, (c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c));
}

const known = new Uint8Array(1 << 16);
function inWord(code: number): boolean {
  let is = known[code]!;
  if (is === 0) known[code] = is = LETTER.test(String.fromCharCode(code)) ? 1 : 2;
  return is === 1;
}
const MARKED = 4;
const mark = (hash: number, code: number): number => (Math.imul(hash, 31) + code) | 0;
const place = (hash: number, bits: number): number => (Math.imul(hash ^ (hash >>> 15), 0x9e3779b1) >>> 7) & (bits - 1);

export function storedText(cellId: string, text: string, { start = 0, name }: { readonly start?: number; readonly name?: string } = {}): StoredText {
  const low = lowerCase(text), marks = new Uint32Array(2 ** Math.min(11, Math.max(4, Math.ceil(Math.log2(low.length - start + 1)) - 5))), bits = marks.length * 32;
  for (let i = start, hash = 0, n = 0; i < low.length; i++) {
    const code = low.charCodeAt(i);
    if (!inWord(code)) hash = n = 0;
    else if (n < MARKED) {
      hash = mark(hash, code);
      if (++n > 1) {
        const at = place(hash, bits);
        marks[at >> 5]! |= 1 << (at & 31);
      }
    }
  }
  return { cellId, text, low, start, marks, ...(name !== undefined ? { name } : {}) };
}
const markOf = ({ begins }: Stem): number | undefined => (/[\uD800-\uDFFF.]/.test(begins) ? undefined : [...begins.slice(0, MARKED)].reduce((hash, c) => mark(hash, c.charCodeAt(0)), 0));
function mayHold(marks: Uint32Array | undefined, hash: number | undefined): boolean {
  if (marks === undefined || hash === undefined) return true;
  const at = place(hash, marks.length * 32);
  return (marks[at >> 5]! & (1 << (at & 31))) !== 0;
}

function wordAt(low: string, stem: Stem, from: number): { readonly at: number; readonly end: number } | undefined {
  const { begins } = stem, number = NUMBER.test(begins.at(-1)!), dotted = begins.includes(".");
  for (let at = low.indexOf(begins, from); at >= 0; at = low.indexOf(begins, at + 1)) {
    if (at > 0 && LETTER.test(low[at - 1]!) && !(dotted && VERSION.test(low.slice(Math.max(0, at - 2), at)))) continue;
    const most = at + begins.length + stem.most;
    let end = at + begins.length;
    if (number && end < low.length && NUMBER.test(low[end]!)) continue;
    if (dotted && (/\p{N}\.$/u.test(low.slice(Math.max(0, at - 2), at)) || /^\.\p{N}/u.test(low.slice(end, end + 2)))) continue;
    while (end < low.length && end <= most && LETTER.test(low[end]!)) end++;
    if (end <= most) return { at, end };
  }
  return undefined;
}

const between = (text: string, at: number): number => (/^[\uDC00-\uDFFF]/.test(text.slice(at, at + 1)) && /[\uD800-\uDBFF]$/.test(text.slice(0, at).slice(-1)) ? at - 1 : at);

const LONG = 4096, LONGER = 0.75;
const REPEATED = 3, SHARE = 0.8, LEAST = 4, QUOTED_CHARS = 600;
const IN_QUOTES = new RegExp(["\"[^\"\\n]", "“[^”\\n]", "„[^“”\\n]", "«[^»\\n]"].map((opens, i) => `${opens}{2,${QUOTED_CHARS}}${["\"", "”", "[“”]", "»"][i]!}`).join("|"), "gu"), WORDS = /[\p{L}\p{M}\p{N}]+/gu;
const ASKING = /[?？؟]|^\W*(?:what|which|who|whom|whose|when|where|why|how|can|could|may|should|would|will|do|does|did|is|are|was|were|has|have)(?!\p{L})/iu;
function repeats(text: string, begin: number, end: number, question: string): boolean {
  const asked = question.toLowerCase().match(WORDS) ?? [], least = Math.max(LEAST, Math.ceil(asked.length * SHARE));
  if (asked.length < least || least > QUOTED_CHARS / 6 || ASKING.test(question)) return false;
  const line = Math.max(text.lastIndexOf("\n", begin) + 1, begin - 4 * QUOTED_CHARS), last = text.indexOf("\n", end);
  return [...text.slice(line, Math.min(last < 0 ? text.length : last, end + QUOTED_CHARS)).matchAll(IN_QUOTES)].some((quote) => {
    if (line + quote.index >= end || line + quote.index + quote[0].length <= begin) return false;
    const said = quote[0].toLowerCase().match(WORDS) ?? [], begins = asked.slice(0, asked.length - least + 1);
    return said.some((_, i) => begins.some((_, j) => { let n = 0; while (n < least && said[i + n] !== undefined && said[i + n] === asked[j + n]) n++; return n === least; }));
  });
}
const lessOf = (text: string, begin: number, end: number, question: string): number => (text.length <= LONG ? 0 : LONGER * Math.log2(text.length / LONG) + (repeats(text, begin, end, question) ? REPEATED : 0));

function around(text: string, start: number, from: number, to: number): readonly [begin: number, end: number] {
  const room = Math.max(0, PASSAGE_CHARS - (to - from)), left = Math.max(start, from - Math.floor(room * 0.45)), right = Math.min(text.length, to + Math.ceil(room * 0.55));
  const before = text.slice(left, from), after = text.slice(to, right);
  const begins = Math.max(before.lastIndexOf("\n"), before.lastIndexOf(". ")), sentence = after.lastIndexOf(". "), ends = sentence > 40 ? sentence + 1 : after.lastIndexOf(" ");
  const a = left === start ? left : left + (begins >= 0 ? begins : Math.max(0, before.indexOf(" "))) + 1;
  return [between(text, Math.min(a, from)), between(text, right === text.length || ends < 0 ? right : to + ends)];
}

export function* only<T>(all: Iterable<T>, may: (one: T) => boolean): Iterable<T> {
  for (const one of all) if (may(one)) yield one;
}

interface Place {
  readonly at: number;
  readonly end: number;
  readonly i: number;
}

function outside(places: readonly Place[], entries: readonly Entry[]): Place[] {
  let k = 0;
  return places.filter(({ at }) => {
    while (k < entries.length && entries[k]!.to <= at) k++;
    return !(k < entries.length && entries[k]!.at <= at);
  });
}

const ON_DAY = 1000;
const EXACT = /^\p{N}+(?:\.\p{N}+){2,}$/u, FEW = 2;

function heaviest(places: readonly Place[], weights: readonly number[]): { readonly weight: number; readonly from: number; readonly to: number } {
  let best = { weight: 0, from: 0, to: 0 };
  for (const [k, { at }] of places.entries()) {
    const seen = new Set<number>();
    let weight = 0;
    for (let j = k; j < places.length && places[j]!.at < at + PASSAGE_CHARS * 0.8; j++) {
      const { i, end } = places[j]!;
      if (seen.has(i)) continue;
      seen.add(i);
      weight += weights[i]!;
      if (weight > best.weight + 1e-9) best = { weight, from: at, to: end };
    }
  }
  return best;
}

const RARE = 0.02;
const MORE_PLACES = 5;
const PLACE_CHARS = 300;

const MOST_OTHERS = 16;

export interface Wanted {
  readonly most: number;
  readonly each?: number;
  readonly also?: ReadonlySet<string>;
  readonly until?: number;
}

export function passagesIn(question: string | readonly string[], texts: Iterable<StoredText>, { most, each = 1, also = new Set(), until = Infinity }: Wanted): readonly Passage[] {
  const questions = typeof question === "string" ? [question] : question, words = questions.map(stemsOf);
  const stems = [...new Map(words.flat().map((s) => [s.begins, s])).values()].slice(0, MOST_STEMS), its = words.map((some) => some.map(({ begins }) => stems.findIndex((s) => s.begins === begins)));
  const askedBy = questions.map((q) => { const its = [...daysAsked(q)].sort((a, b) => a.at - b.at); return its.length <= MOST_DAYS ? its : [...its.slice(0, MOST_DAYS / 2), ...its.slice(-MOST_DAYS / 2)]; }), asked = askedBy.flat();
  if ((stems.length === 0 && asked.length === 0) || !(most > 0)) return [];
  const all: { readonly of: StoredText; readonly low: string; readonly first: readonly (number | undefined)[] }[] = [], holds = stems.map(() => 0), marks = stems.map(markOf);
  const end = Math.min(performance.now() + LONGEST_MS, until);
  let count = 0, unseen = 0;
  const held = askedBy.filter(asksHeld).flat(), onAny: [StoredText, Entry][] = [], seen: StoredText[] = [];
  for (const of of texts) {
    count++;
    if ((unseen += of.text.length) > AT_ONCE) {
      if (performance.now() > end) break;
      unseen = 0;
    }
    const low = of.low ?? lowerCase(of.text), first = stems.map((s, i) => (mayHold(of.marks, marks[i]) ? wordAt(low, s, of.start ?? 0)?.at : undefined));
    for (const [i, at] of first.entries()) if (at !== undefined) holds[i]!++;
    if (first.some((at) => at !== undefined)) all.push({ of, low, first });
    if (asked.length > 0) seen.push(of);
  }
  const written = count > READ_AT_ONCE ? writtenAs(asked) : undefined, holding = new Set(written === undefined ? [] : seen.filter((of) => !entriesRead.has(of) && written.test(of.text)));
  for (const of of holding.size === 0 ? seen : [...holding, ...seen.filter((of) => !holding.has(of))]) {
    if ((unseen += of.text.length) > AT_ONCE) {
      if (performance.now() > end) break;
      unseen = 0;
    }
    if (held.length > 0) for (const e of monthsOf(of)) if (held.some((q) => isDay(q, e))) onAny.push([of, e]);
    for (const e of entriesOf(of)) if (asked.some((q) => isDay(q, e))) onAny.push([of, e]);
  }
  const meant = meantBy(asked, onAny.map(([, e]) => likelyDay(e))), closest = nearest(asked), onDay = new Map<StoredText, Entry[]>();
  const on = new Map<StoredText, number>(), from = closest[0]?.spans.find((s) => s.year)?.from ?? 0;
  for (const [of, e] of onAny) {
    const day = likelyDay(e).spans.find((s) => s.year)?.from;
    if (day !== undefined && !(Math.abs((on.get(of) ?? Infinity) - from) <= Math.abs(day - from))) on.set(of, day);
  }
  for (const [of, e] of onAny) if (meant.some((q) => isDay(q, e))) {
    const on = onDay.get(of);
    if (on === undefined) onDay.set(of, [e]);
    else on.push(e);
  }
  const having = count < TO_TELL ? undefined : [...holds], rare = holds.map((n) => Math.log(1 + (count - n + 0.5) / (n + 0.5)));
  const near = all.map((x) => ({ ...x, weight: x.first.reduce<number>((sum, at, i) => (at === undefined ? sum : sum + rare[i]!), 0) })).sort((a, b) => b.weight - a.weight).filter((x, i) => i < Math.max(CLOSELY, most) || also.has(x.of.cellId));
  const plainly = questions.map((q, i) => askedBy[i]!.length > 0 && onlyDays(q));
  const found: { readonly passage: Passage; readonly weight: number; readonly of: StoredText; readonly at: number }[] = [], exact = stems.map((s, i) => EXACT.test(s.begins) && daysIn(s.begins).length === 0 && holds[i]! <= FEW);
  let yearly: ReadonlySet<string> | undefined;
  const rivals = new Set(rather([...onDay.values()].flat(), meant)), apart = (e: Entry): number => Math.min(...meant.flatMap((q) => q.spans.flatMap((s) => (s.year ? likelyDay(e).spans.map((l) => (l.year ? Math.abs(l.from - s.from) : 0)) : [0]))));
  for (const [of, all] of onDay) {
    const likely = new Set(rather(all, meant));
    const said: { readonly e: Entry; readonly text: string; readonly weight: number; readonly asked: number; readonly points: number; readonly likely: number; readonly under: number; readonly called: number; readonly below: string | undefined; readonly years: number; readonly turn: number; readonly unsure: boolean }[] = [];
    for (const [n, e] of all.entries()) {
      if (n % 1_000 === 999 && performance.now() > end) break;
      const its = askedBy.findIndex((days) => days.some((d) => isDay(d, e))), open = !plainly[its]! && askedBy[its]!.some((d) => isDay(d, e) && d.spans.some((s) => !s.year));
      if (!open && !likely.has(e) && isTold(e)) continue;
      const text = entryText(of, e), low = lowerCase(text), above = lowerCase(e.under ?? ""), list = lowerCase(e.matter ?? ""), maybe = lowerCase(e.maybe ?? ""), heads = (stem: Stem, said = above): boolean => !SMALL.has(stem.begins) && wordAt(said, stem, 0) !== undefined, weightOf = (has: (stem: Stem) => boolean): number => stems.reduce((sum, stem, i) => (has(stem) ? sum + rare[i]! : sum), 0);
      said.push({ e, text, weight: weightOf((stem) => wordAt(low, stem, 0) !== undefined), under: e.maybe === undefined ? weightOf((stem) => heads(stem)) : weightOf((stem) => heads(stem, maybe)) || weightOf((stem) => heads(stem)) / 2, called: e.called === undefined ? 0 : weightOf((stem) => wordAt(lowerCase(e.called!), stem, 0) !== undefined), below: e.maybe !== undefined ? (stems.some((stem) => wordAt(low, stem, 0) === undefined && heads(stem, maybe)) ? e.maybe : undefined) : stems.some((stem) => wordAt(low, stem, 0) === undefined && (heads(stem, list) || (e.called !== undefined && wordAt(lowerCase(e.called), stem, 0) !== undefined))) ? e.matter : undefined, asked: its, points: dayPoints(meant, [e]), likely: likely.has(e) ? likeliness(e, closest) : 0, years: Math.round(apart(e) / 365), turn: e.turn ?? 0, unsure: askedBy[its]!.some((d) => d.unsure === true && isDay(d, e)) });
    }
    said.sort((a, b) => (plainly[a.asked]! && plainly[b.asked]! ? b.points - a.points : 0) || b.weight - a.weight || (a.unsure && b.unsure ? +(b.likely > 0) - +(a.likely > 0) || b.under - a.under || b.called - a.called : b.likely - a.likely || b.under - a.under || b.called - a.called || a.years - b.years || b.turn - a.turn));
    const best = said.slice(0, each), meantOne = best.some((x) => x.likely > 0) ? undefined : said.find((x) => x.likely > 0);
    const othersOf = (x: (typeof said)[number]): readonly (typeof said)[number][] => {
      if (!askedBy[x.asked]!.some((d) => d.spans.every((s) => s.from === s.to) && isDay(d, x.e) && !beginsWith(questions[x.asked]!, d))) return [];
      const apart = (y: (typeof said)[number]): number => daysApart(y.e, x.e), rank = (y: (typeof said)[number]): number => (y.e.under !== x.e.under ? (apart(y) > 0 ? 2 : 3) : apart(y) === 0 ? 0 : 1);
      const others = said.filter((y) => y !== x && y.asked === x.asked && (apart(y) > 0 ? y.likely >= Math.min(x.likely, 2) : y.likely >= x.likely || y.under > x.under || y.called > x.called || (!isTold(x.e) && !isTold(y.e))));
      return others.sort((a, b) => b.under - a.under || b.called - a.called || rank(a) - rank(b) || b.likely - a.likely || apart(a) - apart(b)).slice(0, MOST_OTHERS);
    };
    const alone = best.length === 1 && meantOne === undefined ? othersOf(best[0]!).find((y) => y.e.under !== best[0]!.e.under || daysApart(y.e, best[0]!.e) > 0) : undefined;
    for (const x of [...best, ...[meantOne, alone].filter((x) => x !== undefined)]) {
      const { e, text, weight, asked: its, points, likely, under, called, below, unsure } = x;
      const by = questions[its]!, far = !closest.some((q) => isDay(q, e)), rival = rivals.has(e) || (!plainly[its]! && askedBy[its]!.some((d) => isDay(d, e) && d.spans.some((s) => !s.year))) || !namesYear(of.cellId) || !(yearly ??= yearlyOf(seen.map(({ cellId }) => cellId), meant, questions.join(" "))).has(of.cellId) ? 0 : 1 + apart(e);
      const others = othersOf(x), full = lengthOf(of, e), year = yearOf(e);
      const beside: Around = { ...(others.length === 0 ? {} : { also: others.map((y) => ({ ...besideOf(of, y.e), ...(isAgain(y.e, e) ? { again: true as const } : {}) })) }), ...(full > text.length ? { length: full } : {}), ...(year === undefined ? {} : { year }), ...linesOf(of, e) };
      found.push({ weight: ON_DAY / (1 + rival) + weight, of, at: e.at, passage: { cellId: of.cellId, text, ...(x === alone ? { beside: true as const } : {}), ...(Object.keys(beside).length === 0 ? {} : { around: beside }), ...(of.name !== undefined ? { name: of.name } : {}), ...(below === undefined ? {} : { below }), ...(typeof question === "string" ? {} : { asks: by }), more: Math.max(0, points - (far ? OTHER_YEAR : 0)), ...(on.has(of) ? { on: on.get(of)! } : {}), ...((onDay.size <= FEW || plainly[its]!) && !far ? { named: true as const } : {}), ...(unsure ? {} : rival > 0 || (plainly[its]! && likely < said[0]!.likely) ? { behind: true as const } : likely < said[0]!.likely || (likely === said[0]!.likely && (under < said[0]!.under || called < said[0]!.called)) ? { second: true as const } : {}) } });
    }
  }
  const named = questions.map(namesIn), few = Math.max(FEW, Math.floor(count * RARE)), isCalled = stems.map((s, i) => count >= TO_TELL && holds[i]! > 0 && holds[i]! <= few && !EXACT.test(s.begins));
  const callsIt = (i: number, text: string, { at, end }: { readonly at: number; readonly end: number }): boolean => {
    if (!isCalled[i]!) return false;
    const word = text.slice(at, end), said = word.toLowerCase(), one = said.replace(/s$/, "");
    return named.some(({ words, plain }, q) => words.has(said) || words.has(one) || (plain && /^\p{Lu}/u.test(word) && its[q]!.includes(i) && !isOfCalendar(said) && (lowerCase(questions[q]!).match(TOLD_WORD) ?? []).some((w) => w === said || w === one)));
  };
  const calledAt = (of: StoredText, places: readonly Place[], from: number, to: number, [begin, end]: readonly [number, number]): { readonly called?: true; readonly around?: Around } => {
    const on = new Set(places.filter((p) => p.at >= from && p.end <= to && callsIt(p.i, of.text, p)).map((p) => p.i));
    if (on.size === 0) return {};
    const others = new Map<number, string>();
    for (const p of places) if (on.has(p.i) && (p.end <= begin || p.at >= end) && callsIt(p.i, of.text, p)) {
      const line = of.text.lastIndexOf("\n", p.at) + 1, next = of.text.indexOf("\n", p.at), to = next < 0 ? of.text.length : next, [a, b] = to - line <= PLACE_CHARS ? [line, to] : around(of.text, line, p.at, p.end);
      if (b <= begin || a >= end) others.set(a, of.text.slice(a, b).trim());
    }
    return { called: true, ...(others.size === 0 || others.size > MORE_PLACES ? {} : { around: { also: [...others].sort(([a], [b]) => b - a).map(([, passage]) => ({ passage })) } }) };
  };
  let looked = 0;
  for (const { of, low, first } of near) {
    if (looked > CLOSELY_CHARS && !also.has(of.cellId)) continue;
    looked += low.length;
    let places: Place[] = [];
    for (const [i, from] of first.entries()) for (let n = 0, w = from === undefined ? undefined : wordAt(low, stems[i]!, from); w !== undefined && n < PLACES; w = wordAt(low, stems[i]!, w.end), n++) places.push({ ...w, i });
    places.sort((a, b) => a.at - b.at);
    if (onDay.has(of)) places = outside(held.length > 0 ? outside(places, monthsOf(of)) : places, entriesOf(of));
    for (let n = 0; n < each && places.length > 0; n++) {
      const { weight, from, to } = heaviest(places, rare);
      if (!(weight > 0)) break;
      const held = new Set(places.filter(({ at, end }) => at >= from && end <= to).map(({ i }) => i)), holds = its.map((some) => some.reduce((sum, i) => (held.has(i) ? sum + rare[i]! : sum), 0));
      const by = questions[holds.indexOf(Math.max(...holds))]!, [begin, end] = around(of.text, of.start ?? 0, from, to), less = lessOf(of.text, begin, end, by);
      found.push({ weight, of, at: begin, passage: { cellId: of.cellId, text: of.text.slice(begin, end).trim(), ...(of.name !== undefined ? { name: of.name } : {}), ...(typeof question === "string" ? {} : { asks: by }), ...(less > 0 ? { less } : {}), ...([...held].some((i) => exact[i]) ? { named: true as const } : {}), ...calledAt(of, places, from, to, [begin, end]), ...(having !== undefined ? { having: Math.min(...[...held].map((i) => having[i]!)) } : {}), ...(on.has(of) ? { on: on.get(of)! } : {}) } });
      places = places.filter(({ at, end }) => end <= from || at >= to);
    }
  }
  const firsts = found.filter(({ passage }) => passage.beside !== true).sort((a, b) => b.weight - a.weight).filter(({ passage }, i) => i < most || also.has(passage.cellId)), theirs = new Set(firsts.filter(({ passage }) => passage.around?.also !== undefined).map(({ of }) => of));
  let read = 0;
  return [...firsts, ...found.filter(({ passage, of }) => passage.beside === true && theirs.has(of))].map(({ passage: its, of, at }) => {
    const from = of.text.indexOf(its.text, at), passage: Passage = its.around !== undefined ? its : { ...its, ...((read += of.text.length) > AT_ONCE ? { around: { lines: [] } } : standsIn(of, from)) }, one = onlyThere(of.text, from, passage.text), { around } = passage;
    return one === passage.text ? passage : { ...passage, found: one, ...(around?.length === undefined ? {} : { around: { ...around, length: one.indexOf(passage.text) + around.length } }) };
  });
}

function eachWord(low: string, start: number, word: (hash: number, from: number, to: number) => void, end = low.length): void {
  for (let i = start, hash = 0, from = -1; i <= end; i++) {
    const code = i < end ? low.charCodeAt(i) : 0;
    if (inWord(code)) {
      if (from < 0) from = i;
      hash = mark(hash, code);
    } else if (from >= 0) {
      word(hash, from, i);
      hash = 0;
      from = -1;
    }
  }
}

const RUN = 4, TELLING = 3;
const PART = /(?:[^\s:;,()"'`|<>–—.=[\]{}]|\s(?!-+\s)|\.(?!\s|$)|(?<=\p{L})'(?=\p{L}))+/gu, SAID = /^[\p{L}\p{M}\p{N}\s_.'’-]+$/u, PART_WORDS = 3, PART_TELLING = 2;
const TROUBLE = new Set("broken busy conflict corrupt corrupted dead deadlock deadlocked exhausted expired fault full illegal kill killed leak locked mismatch missing overflow revoked stale stuck unavailable unsupported violation".split(" "));
const MADE = /[\p{L}\p{N}]+(?:_[\p{L}\p{N}]+)+|\p{L}?\p{Ll}+(?:\p{Lu}+\p{Ll}+)+/gu, MADE_CHARS = 12, KIND = /(?:error|exception|failure|warning|rejection)$/i;
const CODE = /(?<![\p{L}\p{N}_-])(?!(?:SHA|ES|UTF|ISO|RFC|AES|HTTP|MD|BASE|WIN|UTC|GMT|IPV|MP|VT|CP)-?\d)[A-Z]{1,5}-?\d{3,6}(?![\p{L}\p{N}_])/gu;
const ANY = new Set("due error errors failed failure fatal exception warning cannot could code exit status line file files directory command module package json js ts mjs cjs jsx tsx py md yaml yml lock src lib dist index node modules npm true false null undefined info debug".split(" "));
const USUAL = new Set("permission denied connection refused reset peer access internal server bad gateway request timed timeout operation permitted invalid unexpected unknown build test tests job task step process completed run running script service network host user users".split(" "));
const COMMON = new RegExp("\\b(?:" + ["traceback most recent call last", "the above exception was the direct cause of the following exception", "during handling of the above exception another exception occurred", "(?:list |string |array |tuple )?index (?:was )?(?:out of|outside the) (?:range|bounds)(?: of the array)?",
  "cannot (?:read|set) propert(?:y|ies)(?: \\w+)? of (?:undefined|null)", "invalid memory address or nil pointer dereference", "object reference not set to an instance of an object", "null ?pointer ?exception", "segmentation fault(?: core dumped)?", "signal sig(?:segv|abrt|bus)(?: segmentation violation)?(?: code.0x\\w+)?(?: addr(?:.0x\\w+)?)?(?: pc)?", "bus error", "stack ?overflow(?: ?error)?", "maximum (?:call stack size|recursion depth) exceeded", "java heap space",
  "invalid literal for int with base 10", "division by zero", "unexpected (?:token|identifier|end of (?:json )?(?:input|file))", "is not valid json", "failed to fetch", "network error", "failed to load resource", "the server responded with a status of(?: \\d+)?(?: not found)?", "(?:internal server error|bad gateway|service unavailable)",
  "not a git repository or any of the parent directories(?: git)?", "(?:liveness|readiness|startup) probe failed", "http probe failed with statuscode", "back.off restarting failed container", "(?:crashloop|imagepull).?back.?off", "panic(?: runtime error)?", "(?:command|process|job|build|script)? ?(?:failed|completed|exited)? ?with (?:exit )?code",
  "hydration failed because the server rendered html didn t match the client", "an unhandled exception occurred", "one or more errors occurred", "androidruntime.fatal exception", "sqlstate (?:hy000|42000|23000)", "something went wrong", "no such file or directory", "the system cannot find the (?:file|path) specified", "access (?:token|denied)", "error message"].join("|").replace(/ (?!\?)/g, "[ .]") + ")\\b", "g");
const ALIKE = 10;
const OFTEN = 8, MOST_RUNS = 2_000;
const SAME = 50;
const tells = (word: string): boolean => word.length > 1 && !STOP.has(word) && !SMALL.has(word) && !ANY.has(word) && !KIND.test(word) && !/^\p{N}+$/u.test(word);
interface Stand {
  readonly line: string;
  readonly from: number;
  readonly to: number;
}
const asOne = (words: readonly Stand[]): string => words.reduce((said, { line, from, to }, i) => said + (i === 0 ? "" : /\s/.test(line.slice(words[i - 1]!.to, from)) ? " " : ".") + line.slice(from, to), "");
const telling = (words: readonly Stand[], also: (word: string) => boolean = () => true): number => new Set(asOne(words).replace(COMMON, " ").split(" ").filter((thing) => thing.split(".").some((w) => tells(w) && also(w)))).size;
const word = ({ line, from, to }: Stand): string => line.slice(from, to);
const REPEATS_MS = 50;

interface Run {
  readonly from: number;
  to: number;
  readonly first: number;
  last: number;
  whole: boolean;
}
const wordsOfRun = ({ first, last }: Run): number => last - first + 1;
const NEXT = 40, LEVEL = /^(?:err|error|warn|warning|info|fatal|debug|critical|panic)$/, ANNOUNCED = /^[\p{L}\p{M}\p{N}]*(?:error|exception|failure|warning|fatal|panic):/u;
const JOINT = /[^\p{L}\p{M}\p{N}]*/uy, NEXT_WORD = /[\p{L}\p{M}\p{N}]+/uy, BACK = /([\p{L}\p{M}\p{N}]*)([^\p{L}\p{M}\p{N}]*)$/u;
const QUOTES = /["'`*\u2018-\u201f\u00ab\u00bb]+/g, OPENS = /["'`\u2018-\u201f\u00ab\u00bb]$/, CLOSES = /^["'`\u2018-\u201f\u00ab\u00bb]/;
const QUOTED = /\s+["'`\u201c\u2018\u00ab]([^\p{L}\p{M}\p{N}\s]{1,20})["'`\u201d\u2019\u00bb](?!["'`])/uy;
function goes(text: string, at: number, way: 1 | -1): { readonly joint: string; readonly ends: boolean; readonly word: string; readonly at: number } | undefined {
  let joint: string, word: string;
  if (way === 1) {
    QUOTED.lastIndex = JOINT.lastIndex = at;
    const quoted = QUOTED.exec(text);
    if (quoted !== null) return { joint: " ", ends: false, word: quoted[1]!, at: at + quoted[0].length };
    joint = JOINT.exec(text)![0];
    NEXT_WORD.lastIndex = at + joint.length;
    word = NEXT_WORD.exec(text)?.[0] ?? "";
  } else [, word, joint] = BACK.exec(text.slice(Math.max(0, at - 200), at)) as unknown as [string, string, string];
  return word === "" || joint.includes("\n") ? undefined : { joint: joint.replace(QUOTES, "").replace(/\s+/g, " "), ends: (way === 1 ? CLOSES : OPENS).test(joint), word, at: at + way * (joint.length + word.length) };
}
function goesOnOtherwise(a: string, atA: number, b: string, atB: number, way: 1 | -1): boolean {
  const same = (x: string, y: string): boolean => x === y || [/\p{N}/u, LEVEL].some((any) => any.test(x) && any.test(y));
  for (let n = 0; n < NEXT; n++) {
    const x = goes(a, atA, way), y = goes(b, atB, way);
    if (x === undefined || y === undefined || x.joint !== y.joint || x.ends !== y.ends) return false;
    if (!same(x.word, y.word)) return way === 1 || !x.joint.includes(":");
    [atA, atB] = [x.at, y.at];
  }
  return false;
}
function repeatsIn(lines: readonly string[], texts: Iterable<StoredText>, most: number, until = Infinity): readonly Passage[] {
  const words: string[] = [], places = new Map<number, number[]>();
  const stand: Stand[] = [];
  const enough = new Map<number, number>();
  const needs: { readonly marks: readonly number[]; readonly least: number }[] = [];
  for (const line of lines) {
    const begins: number[] = [], first = words.length;
    eachWord(lowerCase(line), 0, (hash, from, to) => {
      const at = places.get(hash);
      if (at === undefined) places.set(hash, [words.length]);
      else if (at.length < SAME) at.push(words.length);
      words.push(lowerCase(line).slice(from, to));
      stand.push({ line: lowerCase(line), from, to });
      begins.push(from);
    });
    const need = (some: readonly string[], least: number): void => {
      const its = [...new Set(some)];
      if (its.length >= least) needs.push({ marks: its.map((w) => markOf({ begins: w, most: 0 })!), least });
    };
    need(words.slice(first).filter(tells), TELLING);
    const alone = (from: number, to: number, is: (its: readonly Stand[]) => boolean = () => true): void => {
      const at = begins.findIndex((b) => b >= from), after = begins.findIndex((b) => b >= to), its = at < 0 ? [] : stand.slice(first + at, after < 0 ? undefined : first + after);
      if (its.length === 0 || !is(its)) return;
      const last = first + at + its.length - 1;
      enough.set(last, Math.min(its.length, enough.get(last) ?? Infinity));
      const all = its.map(word);
      need(all, new Set(all).size);
    };
    let before = -1;
    for (const { 0: part, index } of line.matchAll(PART)) {
      const says = SAID.test(part);
      for (const from of says ? [index, before] : []) if (from >= 0) alone(from, index + part.length, (its) => (its.length >= PART_WORDS || its.some((w) => TROUBLE.has(word(w)))) && telling(its, (w) => !USUAL.has(w)) >= PART_TELLING);
      if (part.trim() !== "") before = says ? index : -1;
    }
    for (const { 0: name, index } of line.matchAll(MADE)) if (name.length >= MADE_CHARS && !KIND.test(name)) alone(index, index + name.length);
    for (const { 0: code, index } of line.matchAll(CODE)) alone(index, index + code.length);
    words.push("");
    stand.push({ line: "", from: 0, to: 0 });
  }
  if (needs.length === 0) return [];
  interface Found {
    readonly of: StoredText;
    readonly passage: Passage;
    readonly run: string;
    readonly tells: number;
    readonly length: number;
  }
  const found: Found[] = [], began = performance.now(), end = Math.min(began + LONGEST_MS, Math.max(began + REPEATS_MS, until));
  const some = new Uint8Array(1 << 16);
  for (const hash of places.keys()) some[hash & 0xffff] = 1;
  const nth = new Int32Array(words.length).fill(-1), length = new Uint16Array(words.length), begin = new Int32Array(words.length);
  let count = 0, unseen = 0;
  for (const of of texts) {
    const { cellId, text, name, marks, low = lowerCase(text), start = 0 } = of;
    if (!needs.some(({ marks: its, least }) => its.filter((m) => mayHold(marks, m)).length >= least)) continue;
    const runs = new Map<number, Run[]>(), open: Run[] = [];
    const keep = (run: Run): void => {
      const its = runs.get(run.first);
      if (its === undefined) return void runs.set(run.first, [run]);
      if (its.length < OFTEN) return void its.push(run);
      const least = its.reduce((min, r, i) => (wordsOfRun(r) < wordsOfRun(its[min]!) ? i : min), 0);
      if (wordsOfRun(its[least]!) < wordsOfRun(run)) its[least] = run;
    };
    count++;
    const look = (hash: number, from: number, to: number): void => {
      count++;
      const at = some[hash & 0xffff] === 1 ? places.get(hash) : undefined;
      if (at !== undefined) for (let k = at.length - 1; k >= 0; k--) {
        const last = at[k]!, goes = last > 0 && nth[last - 1] === count - 1, n = goes ? length[last - 1]! + 1 : 1, whole = n >= (enough.get(last) ?? Infinity);
        nth[last] = count;
        length[last] = n;
        begin[last] = goes ? begin[last - 1]! : from;
        if (!whole && n !== RUN) continue;
        const first = last - n + 1, now = open.find((r) => r.first === first && r.from === begin[last]);
        if (now === undefined) open.push({ from: begin[last]!, to, first, last, whole });
        else now.whole ||= whole;
      }
      for (let i = open.length - 1; i >= 0; i--) {
        const run = open[i]!, next = run.last + 1;
        if (run.to === to) continue;
        if (nth[next] === count && begin[next] === run.from) [run.last, run.to] = [next, to];
        else keep(open.splice(i, 1)[0]!);
      }
    };
    let late = false;
    for (let at = start, to = start; at < low.length && !late; at = to) {
      to = Math.min(low.length, at + AT_ONCE - unseen);
      while (to < low.length && inWord(low.charCodeAt(to))) to++;
      eachWord(low, at, look, to);
      if ((unseen += to - at) < AT_ONCE) continue;
      unseen = 0;
      late = performance.now() > end;
    }
    for (const run of open) keep(run);
    let same: Found | undefined, alike: Found | undefined;
    for (const { from, to, first, last, whole } of [...runs.values()].flat().sort((a, b) => wordsOfRun(b) - wordsOfRun(a)).slice(0, MOST_RUNS)) {
      const tell = telling(stand.slice(first, last + 1));
      if (tell < (whole ? 1 : TELLING)) continue;
      const begins = ANNOUNCED.test(stand[first]!.line.slice(stand[first]!.from)), another = goesOnOtherwise(low, to, stand[last]!.line, stand[last]!.to, 1) || (!begins && goesOnOtherwise(low, from, stand[first]!.line, stand[first]!.from, -1));
      if (another && alike !== undefined) continue;
      const run = words.slice(first, last + 1).join(" "), it: Found = { of, run, tells: tell, length: last - first + 1, passage: { cellId, text: text.slice(...around(text, start, from, to)).trim(), ...(name !== undefined ? { name } : {}), repeats: run, ...(another ? { another } : {}) } };
      if (another) alike = it;
      else {
        same = it;
        break;
      }
    }
    if (same !== undefined || alike !== undefined) found.push((same ?? alike)!);
    if (late) break;
  }
  const many = new Map<string, number>();
  for (const { run } of found) many.set(run, (many.get(run) ?? 0) + 1);
  return found.filter(({ run }) => many.get(run)! <= ALIKE).sort((a, b) => Number(a.passage.another ?? false) - Number(b.passage.another ?? false) || b.tells - a.tells || b.length - a.length).slice(0, most).map(({ of, passage }) => ({ ...passage, ...standsIn(of, of.text.indexOf(passage.text)) }));
}

export const saidBy = (label: string, repeats: string): boolean => {
  const words: string[] = [], low = lowerCase(label);
  eachWord(low, 0, (_, from, to) => void words.push(low.slice(from, to)));
  return ` ${words.join(" ")} `.includes(` ${repeats} `);
};
const MOST_REPEATS = 2;
const FOLDERS = /(?:[^\s/\\]*[/\\]){2,}(?=[^\s/\\]*)/g;
export function passagesOn(question: string, texts: () => Iterable<StoredText>, { told = [], toldToo = false, ...wanted }: Wanted & { readonly told?: readonly string[]; readonly toldToo?: boolean }): readonly Passage[] {
  const lines = told.map((l) => l.replace(FOLDERS, "")), questions = [question, ...(toldToo ? lines : [])].filter((q) => q !== "");
  return [...(lines.length > 0 ? repeatsIn(lines, texts(), MOST_REPEATS, wanted.until) : []), ...passagesIn(questions, texts(), wanted)];
}

export const UNSAID = 0, ANSWERS = 1;
export function asksInside(question: string, labels: readonly { readonly cellId: string; readonly ofDay: boolean; readonly on?: number | undefined; readonly within?: boolean }[]): boolean {
  const asked = daysAsked(question), isNow = labels.map(({ ofDay, on }) => ofDay && !isOlder(asked, on));
  return asksHeld(asked) || (onlyDays(question) && !labels.slice(0, OWN).some(({ cellId }, i) => isNow[i] && isPageOf(asked, cellId))) || (!isNow.includes(true) && labels.slice(0, OWN).some(({ ofDay, within }) => ofDay || within === true));
}
const NEARLY = 0.8;
export function sentenceOn(question: string, text: string): string | undefined {
  const stems = stemsOf(question), its = text.split("\n").flatMap((line) => line.split(SENTENCES)).map((s) => s.trim());
  const holds = its.map(lowerCase).map((low) => stems.filter((stem) => wordAt(low, stem, 0) !== undefined).length), most = Math.max(0, ...holds), one = its[holds.indexOf(most)];
  return most === 0 || one === undefined || one.length > NEARLY * text.length ? undefined : one;
}
export const REPEATS = 8;
export const REPEATS_BESIDE = 6;
export const SAID_LESS = 2;
const AT_ALL = -2;
export const SURE = 3, OWN = 2;
const UNSURE = 3.5;
export const LONE = -2, LONE_OWN = -4.5;

export const firstOf = (order: readonly string[]): ReadonlySet<string> => new Set(order.slice(0, OWN));

export function answering(hits: readonly InsideHit[]): Passages {
  const best = new Map<string, InsideHit | undefined>(), around = new Map<string, Around>();
  for (const h of hits) {
    const first = best.get(h.cellId), answers = h.score >= ANSWERS;
    if (!best.has(h.cellId)) {
      best.set(h.cellId, answers ? h : undefined);
      if (answers && h.around !== undefined) around.set(h.cellId, h.around);
    } else if (answers && h.ofDay === true && first !== undefined && first.ofDay !== true && around.get(h.cellId)?.also === undefined) {
      const { also = [], ...its } = h.around ?? {};
      around.set(h.cellId, { ...first.around, also: [{ passage: h.passage, ...its }, ...also] });
    }
  }
  return Object.assign(new Map([...best].flatMap(([id, h]) => (h === undefined ? [] : [[id, h.passage] as const]))), around.size === 0 ? {} : { around });
}

export function placed<H extends { readonly cellId: string; readonly score: number; readonly said?: true; readonly behind?: true; readonly ofDay?: true }>(order: readonly string[], fits: (id: string) => number, hits: readonly H[], floor = ANSWERS, lone = -Infinity, elsewhen: ReadonlySet<string> = new Set()): { readonly order: string[]; readonly came: readonly H[] } {
  const out = [...order], came: H[] = [], first = firstOf(order), its = new Map(out.map((id) => [id, fits(id)])), rivals = new Set(hits.flatMap((h) => (h.behind === true ? [h.cellId] : []))), ofIt = new Set(hits.flatMap((h) => (h.ofDay === true ? [h.cellId] : [])));
  for (const { cellId, score, said } of hits) if (first.has(cellId)) its.set(cellId, Math.max(said === true ? Math.min(score, AT_ALL) : score, its.get(cellId)!));
  for (const hit of hits) {
    const { cellId } = hit, sure = hit.score >= Math.max(floor, ANSWERS), score = sure ? Math.min(hit.score - SURE, hit.said === true ? AT_ALL : Infinity) : hit.score - UNSURE;
    if (!sure && (hit.said === true || !(score > floor) || (out.length === 0 && hit.score < lone))) continue;
    const was = out.indexOf(cellId), before = out.findIndex((id) => id !== cellId && (its.get(id)! < score || (sure && hit.behind !== true && (rivals.has(id) || (hit.ofDay === true && elsewhen.has(id) && !ofIt.has(id)))))), at = before < 0 ? out.length : before;
    if (!sure && before < 0 && out.length > 0) continue;
    if (was >= 0 && was < at) continue;
    if (was >= 0) out.splice(was, 1);
    out.splice(at, 0, cellId);
    if (!first.has(cellId)) its.set(cellId, score);
    came.push(hit);
  }
  return { order: out, came };
}

export function placedByYear<H extends Parameters<typeof placed>[2][number] & { readonly on?: number }>(question: string, order: readonly string[], fits: (id: string) => number, hits: readonly H[], on: Map<string, number>, ...more: [floor?: number, lone?: number, elsewhen?: ReadonlySet<string>]): { readonly order: string[]; readonly came: readonly H[] } {
  const { order: all, came } = placed(order, fits, hits, ...more), others = new Map<string, H>();
  for (const h of hits) if (h.on !== undefined) {
    on.set(h.cellId, h.on);
    if (!all.includes(h.cellId) && (!others.has(h.cellId) || (h.ofDay === true && others.get(h.cellId)!.ofDay !== true))) others.set(h.cellId, h);
  }
  const its = nearestPlace(question, [...all, ...others.keys()], on), hit = its === undefined ? undefined : others.get(its.near);
  if (hit !== undefined) return { order: [...all.slice(0, its!.to), hit.cellId, ...all.slice(its!.to)], came: [...came, hit] };
  const isEntry = (h: H): boolean => h.ofDay === true && h.behind !== true, asked = onlyDays(question) ? daysAsked(question) : [];
  const entry = asked.length === 0 || all.slice(0, OWN).some((id) => isPageOf(asked, id) || hits.some((h) => h.cellId === id && isEntry(h))) ? undefined : hits.find(isEntry);
  return entry === undefined || all.length === 0 ? { order: all, came } : { order: [all[0]!, entry.cellId, ...all.slice(1).filter((id) => id !== entry.cellId)], came: came.includes(entry) ? came : [...came, entry] };
}
