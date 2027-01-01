import { MOST_OTHERS, ON_TOP } from "./part_limits.js";
export { MOST_OTHERS, ON_TOP } from "./part_limits.js";
import type { Around, Beside } from "../answer/answer_layer.js";
import { A_LABEL, codeIn, isMatter, saysOtherYear, UNDERLINE } from "../retrieval/days.js";

export interface Measure {
  readonly size: (text: string) => number;
  readonly head: (text: string, n: number) => string;
}

interface Part {
  readonly from: number;
  readonly to: number;
  readonly where?: string;
}
export interface Parts extends Partial<Part> {
  readonly kept: number;
  readonly also?: readonly (Part & { readonly cut?: true })[];
  readonly own?: Partial<Part> & { readonly kept: number };
  readonly more?: number;
}

const gapOf = (where?: string): string => (where === undefined ? "[…]\n" : `[… ${where}]\n`);
const WHERE = 0.15;
const QUOTED = 60;
const HEADINGS = 2;
const MOST_HEADINGS = 5_000, HEADING_STARTS = ["\n#", "\n ##", "\n  ##", "\n   ##"];
const quoted = (line: string): string => `"${line.length > QUOTED ? `${line.slice(0, QUOTED).replace(/[\ud800-\udbff]$/, "").trimEnd()}…` : line}"`;
const HAS_ITS_OWN = /^(?:(?: {1,3}(?=##))?#{1,6}[ \t]|(?:\*\*|__)[^\r\n]{1,80}?(?:\*\*|__)|(?:19|20)\d\d:?[ \t]*(?:\r?\n|$)|[^\r\n]{1,120}\r?\n(?:={3,}|-{3,})[ \t]*(?:\r?\n|$))/u;
const RULE = /^(?:(?:-[ \t]*){3,}|={3,}[ \t]*|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/gm;
interface Above {
  readonly at: number;
  readonly line: string;
}
const HEADER = /^(?:---[ \t]*\r?\n(?:[^\r\n]*\r?\n)*?---[ \t]*(?:\r?\n|$))?\s*/;
function headingsAbove(text: string, at: number, inCode: (i: number) => boolean): readonly Above[] {
  const out: Above[] = [];
  const begin = HEADER.exec(text)![0].length, own = /^(?: {1,3}(?=##))?(#{1,6})(?=[ \t])/.exec(text.slice(at, at + 10))?.[1]!.length, found = HEADING_STARTS.map((start) => (at === 0 ? -1 : text.lastIndexOf(start, at - 1)));
  let rank = own ?? 7;
  for (let n = 0; rank > 1 && n < MOST_HEADINGS; n++) {
    const before = Math.max(...found), k = found.indexOf(before);
    if (before < begin) break;
    const its = /^(?: {1,3}(?=##))?(#{1,6}(?=[ \t])[^\r\n]*)/.exec(text.slice(before + 1, before + 200))?.[1], of = its === undefined ? 7 : its.indexOf(its.replace(/^#+/, ""));
    if (its !== undefined && before + 1 < at && of < rank && /[\p{L}\p{N}]/u.test(its) && !inCode(before + 1)) {
      rank = of;
      out.push({ at: before + 1, line: its.trimEnd() });
    }
    found[k] = before === 0 ? -1 : text.lastIndexOf(HEADING_STARTS[k]!, before - 1);
  }
  const rule = [...text.slice(begin, at).matchAll(RULE)].reverse().find((m) => !inCode(begin + m.index)), holds = (h: { readonly at: number; readonly line: string }): boolean => rule === undefined || begin + rule.index <= h.at + h.line.length + 2 || !isMatter(h.line.replace(/^#+/, ""));
  return out.filter(holds);
}
const A_NAME = new RegExp(A_LABEL.source, "muy");
function nameAbove(text: string, at: number, inCode: (i: number) => boolean): Above | undefined {
  if (at === 0 || HAS_ITS_OWN.test(text.slice(at, at + 140))) return undefined;
  for (let end = text.lastIndexOf("\n", at - 1), empty = false; end > 0; ) {
    const begin = text.lastIndexOf("\n", end - 1) + 1, line = text.slice(begin, end).trim();
    A_NAME.lastIndex = begin;
    const its = A_NAME.exec(text)?.[0].trimEnd();
    if (its !== undefined) return inCode(begin) || begin <= HEADER.exec(text)![0].length ? undefined : { at: begin, line: its };
    if (line === "") empty = true;
    else if (empty && !UNDERLINE.test(line)) return undefined;
    end = begin - 1;
  }
  return undefined;
}
function lineAbove(text: string, at: number, line: string, top: number): Above | undefined {
  const begins = line.endsWith("…") ? line.slice(0, -1) : undefined, said = begins ?? line;
  for (let from = text.lastIndexOf(said, at); from > top; ) {
    const end = text.indexOf("\n", from), begin = text.lastIndexOf("\n", from) + 1, whole = text.slice(begin, end < 0 ? text.length : end).trim();
    if (whole === line || (begins !== undefined && whole.startsWith(begins))) return { at: from, line };
    from = begin === 0 ? -1 : text.lastIndexOf(said, begin - 1);
  }
  return undefined;
}
function allAbove(text: string, at: number, lines: readonly string[] | undefined): readonly Above[] {
  const inCode = codeIn(text), all = headingsAbove(text, at, inCode), top = all[0]?.at ?? -1, out: Above[] = [], near = lines === undefined ? nameAbove(text, at, inCode) : undefined;
  if (near !== undefined && near.at > top) out.push(near);
  for (const line of [...(lines ?? [])].reverse()) {
    const its = lineAbove(text, (out.at(-1)?.at ?? at) - 1, line, top);
    if (its !== undefined) out.push(its);
  }
  return [...out, ...all.slice(0, HEADINGS)];
}
export interface Place {
  readonly passage: string;
  readonly at: number;
  readonly length: number;
  readonly above: () => readonly Above[];
  readonly again?: true;
  readonly also: readonly Place[];
}
export function placeOf(text: string, passage: string, { also = [], year, length = 0, again, lines }: Around & Pick<Beside, "again"> = {}): Place {
  const at = text.indexOf(passage);
  let its: readonly Above[] | undefined;
  const isIts = ({ line }: Above): boolean => year === undefined || !saysOtherYear(line, year);
  return { passage, at, length: Math.max(passage.length, length), ...(again === true ? { again } : {}), above: () => (its ??= at < 0 ? [] : allAbove(text, at, lines).filter(isIts)), also: also.map(({ passage: other, ...its }) => placeOf(text, other, its)) };
}
const MAY_NAME = /(?:^|\n)(?:[ \t]{0,12}[-*•+][ \t]+)?(?:(?:\*\*|__)[^\r\n]{1,80}(?:\*\*|__):?|(?=[^\r\n]{0,40}\p{L})[^\r\n]{1,60}:|(?<=\n[ \t]{0,12}\r?\n(?:[ \t]{0,12}[-*•+][ \t]+)?)(?=\p{Lu})[^\r\n.!?;,:]{1,60})[ \t]*(?=\r?\n|$)/u;
const NAMED_WITHIN = 100_000;
const mayBeNamed = (text: string, above: readonly Above[], kept: number, from: number): boolean => !above.some(({ at }) => at >= kept) && !above.some(({ line }) => !line.startsWith("#")) && !HAS_ITS_OWN.test(text.slice(from, from + 140)) && MAY_NAME.test(text.slice(Math.max(kept, from - NAMED_WITHIN), from));
function whereOf(text: string, its: Place, from: number, kept: number, before?: Place, again = false): string | undefined {
  const all = its.above().filter((h) => h.at < from), above = [...all].reverse().map(({ line }) => quoted(line)), below = above.length === 0 ? [] : [`below ${above.join(" and ")}`];
  const isTold = (again && before?.above()[0]?.at === its.above()[0]?.at) || (!((its.above()[0]?.at ?? -1) >= from) && mayBeNamed(text, all, kept, from)), said = [...(isTold ? [before !== undefined && its.at < before.at ? "further up" : "further down"] : []), ...below];
  return said.length === 0 ? undefined : said.join(", ");
}
const BEGINNING = 0.4;
const LEADING = 0.4;

export function utf8Head(text: string, n: number): string {
  const units = Math.max(0, n) + 1;
  const part = text.length > units ? text.slice(0, units) : text;
  const buf = Buffer.from(part, "utf8");
  if (buf.length <= n) return text;
  let end = Math.max(0, n);
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString("utf8");
}

function leading(text: string, at: number, most: number): number {
  const start = Math.max(0, at - most), lines = start === 0 ? 0 : text.indexOf("\n", start - 1) + 1;
  if ((lines === 0 && start > 0) || lines > at) return at;
  const before = text.slice(lines, at), heading = [...before.matchAll(/^(?: {1,3}(?=##))?#{1,6} /gm)].at(-1)?.index, empty = before.lastIndexOf("\n\n");
  return lines + (heading ?? (empty < 0 ? 0 : empty + 2));
}

export const BYTES: Measure = { size: (text) => Buffer.byteLength(text, "utf8"), head: utf8Head };
export const CHARACTERS: Measure = { size: (text) => Array.from(text).length, head: (text, n) => Array.from(text.slice(0, 2 * n)).slice(0, n).join("") };

const LEAST = 80;

export function partsOf(text: string, room: number, passage?: string | Place, seen = false, measure: Measure = BYTES, more = 0, onTop: Measure = measure): Parts {
  const { size, head } = measure, first = head(text, room).length, its = typeof passage === "string" ? placeOf(text, passage) : passage;
  if (its === undefined || its.at < 0) return { kept: first };
  const { at } = its, end = at + its.passage.length;
  if (end <= first) return withOthers(text, { kept: first }, its, more, onTop);
  const kept = seen ? 0 : head(text, Math.floor(room * BEGINNING)).length, left = room - size(text.slice(0, kept)) - size(`\n${gapOf()}`);
  const lead = leading(text, at, Math.floor(left * LEADING)), from = Math.max(kept, size(text.slice(lead, end)) <= left ? lead : at), upTo = (n: number): number => from + head(text.slice(from), Math.max(0, n)).length;
  const where = whereOf(text, its, from, kept), costs = where === undefined ? 0 : onTop.size(where) + 1, free = Math.min(costs, more), to = upTo(left - (costs - free));
  return withOthers(text, where === undefined || costs - free > room * WHERE || to < Math.min(upTo(left), end) ? { kept, from, to: upTo(left) } : { kept, from, to, where, ...(free === 0 ? {} : { more: free }) }, its, more, onTop);
}
function withOthers(text: string, { kept, from, to, where, more: taken = 0 }: Parts, its: Place, more: number, { size, head }: Measure): Parts {
  const parts: Part[] = [{ from: 0, to: kept }, ...(from === undefined || to === undefined ? [] : [{ from, to, ...(where === undefined ? {} : { where }) }])], own = parts.length;
  let left = more - taken, before = its;
  const put = (i: number, part: Part, costs: number): void => { parts[i] = part; left -= costs; }, next = (n: number): number => Math.min(text.length, ...parts.flatMap((p) => (p.from >= n ? [p.from] : [])));
  for (const other of [...its.also, its]) {
    const end = other.at + other.length;
    if (other.at < 0 || left <= 0) continue;
    const shown = (): number => { let n = other.at; for (let p; (p = parts.find((x) => x.from <= n && x.to > n)) !== undefined; ) n = p.to; return n; };
    let at = shown();
    const right = at > other.at ? undefined : parts.find((p) => p.to > p.from && p.to <= at && p.to >= at - 4 && text.slice(p.to, at).trim() === "");
    if (right !== undefined) at = right.to;
    for (; at !== other.at && at < end && left > 0; at = shown()) {
      const i = parts.findIndex((p) => p.to === at), on = head(text.slice(at, Math.min(end, next(at))), left);
      if (i < 0 || on.trim() === "") break;
      put(i, { ...parts[i]!, to: at + on.length }, size(on));
    }
    if (at !== other.at || other === its) continue;
    const below = next(at), i = parts.findIndex((p) => p.from === below), joins = i > 0 && text.slice(end, below).trim() === "";
    if (!joins && parts.length - own === MOST_OTHERS) continue;
    const told = whereOf(text, other, at, parts.reduce((n, p) => (p.to <= at ? Math.max(n, p.to) : n), 0), joins ? undefined : before, other.again === true), said = told === undefined ? {} : { where: told };
    if (joins) {
      const costs = size(text.slice(at, parts[i]!.from)) + size(gapOf(told)) - size(gapOf(parts[i]!.where));
      if (costs <= left) { put(i, { from: at, to: parts[i]!.to, ...said }, costs); continue; }
      if (parts.length - own === MOST_OTHERS) continue;
    }
    const gap = size(`\n${gapOf(told)}`), body = head(text.slice(at, Math.min(end, below)), Math.max(0, left - gap));
    if (body.length < Math.min(LEAST, other.length)) continue;
    put(parts.length, { from: at, to: at + body.length, ...said }, gap + size(body));
    before = other;
  }
  const [begun, part] = parts, used = more - left, also = parts.slice(own).map((p) => (its.also.some((o) => p.from <= o.at && o.at < p.to && p.to < o.at + o.length) ? { ...p, cut: true as const } : p));
  const further = begun!.to > kept || (own > 1 && (part!.from !== from || part!.to !== to)), place = { kept, ...(from === undefined || to === undefined ? {} : { from, to }) };
  return { kept: begun!.to, ...(own === 1 ? {} : part), ...(also.length === 0 ? {} : { also }), ...(further ? { own: place } : {}), ...(used === 0 ? {} : { more: used }) };
}

export function shownParts(text: string, { kept, from, to, where, also = [] }: Parts): string {
  let shown = text.slice(0, kept), end = kept;
  for (const p of [...(from === undefined || to === undefined ? [] : [{ from, to, where }]), ...also]) {
    const goesOn = end > 0 && p.from >= end && p.from <= end + 4 && text.slice(end, p.from).trim() === "";
    shown += goesOn ? text.slice(end, p.to) : `${shown === "" || shown.endsWith("\n") ? "" : "\n"}${gapOf(p.where)}${text.slice(p.from, p.to)}`;
    end = p.to;
  }
  return shown;
}
