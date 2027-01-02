import { nameKey } from "../retrieval/replaced.js";

export const OR = "\n", EACH = "\t", OF = "\v", PART = "\f";
const asPart = (keys: readonly string[]): readonly string[] => keys.map((key) => (key === "" ? key : PART + key));
export function keyName(name: string): string {
  const key = nameKey(name.replace(/[\u00AD\u200B-\u200F\u2060\uFE0E\uFE0F\uFEFF]/g, "").replace(/\s+/g, " ").replace(/[\u2010-\u2015\u2212]/g, "-")).replace(/[\u2018\u2019\u02BC]/g, "'");
  return key.replace(/^-+|-+$/g, "");
}
export const keyCalled = (name: string): string => keyName(name.replace(/\//g, "\u2215"));

const MOST_SIGNS = 255;
const MOST_PIECES = 10, A_LIST = 40;
const SOME_WORDS = 12, SOME_PIECES = 3, MOST_WORDS = 200;

const WEB = /(?<![\p{L}\p{N}])(?:(?!file:|obsidian:|vscode(?:-[a-z]+)?:)[a-z][a-z0-9+.-]{0,30}:\/\/|www\.)[^\s<>"]*/giu;
const A_LINK = /\[\[([^[\]|]+)(?:\|[^[\]]*)?\]\]|\[([^[\]]+)\](?:\(\s*\)|\[[^[\]]*\])|\[[^[\]]*\]\((<[^<>]*>[^()]*|(?:[^()]|\([^()]*\)){0,2000})\)/gi;
const IN_OBSIDIAN = /\bobsidian:\/\/[^\s<>"?]*\?(?:[^\s<>"]*?&)?file(?:path)?=((?:[^&\s<>"()]|\([^&\s<>"()]*\))+)[^\s<>")]*/gi;
const ENDING = /\.(?:md|markdown|mdx)(?![a-z0-9]|[_-][a-z0-9])(?:#[^\s;|]*)?/giu;
const BETWEEN = / (?:and|&|\+) |[;،؛､、，；\n]/giu, MAYBE = / (?:or|und|oder|et|ou|y|e|en|og|och|plus|as well as|[/|·•→–—]|-+>?) | \(|（|: (?=[^;\s])/giu, EITHER = new RegExp(`${BETWEEN.source}|${MAYBE.source}`, "giu");
const REMARK = /^(?: \(|（|: )/;
const A_FOLDER = /(?<!\s)\/|\/(?!\s)/;
const BEGINS = /[^\p{L}\p{N}\p{M}_.'’-]|(?<![\p{L}\p{N}\p{M}])['’.]|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/gu;

const plainly = (item: string): string =>
  decoded((/\\[\p{L}\p{N}]/u.test(item) ? item : item.replace(/\\(?=[\p{P}\p{S}])/gu, "")).replace(/[^\S\n]+/g, " ").replace(/\\/g, "/")).replace(/\s*\n\s*/g, " \n ");
const decoded = (written: string): string => written.replace(/(?:%[0-9a-f]{2})+/gi, (signs) => {
  try {
    return decodeURIComponent(signs);
  } catch {
    return signs;
  }
});
function keysOf(written: string): readonly string[] {
  const name = decoded(written.trim().replace(/^<(.*)>$/, "$1"));
  return [...(name.includes("/") ? [keyCalled(name)] : []), ...(/\s\/\s/.test(name) ? [] : [keyName(name)])];
}
const keysOfPath = (written: string): readonly string[] => [...keysOf(written), ...(written.includes("#") ? [...keysOf(written.replace(/#[^#]*$/, "")), ...keysOf(written.replace(/#.*$/, ""))] : [])];
function targetsOf(path: string): readonly string[] {
  const to = path.replace(/^\s*<([^<>]*)>.*$/, "$1").replace(/\s+(?:"[^"]*"|'[^']*')\s*$|(?<=\.(?:md|markdown|mdx)>?)\s+\([^()]*\)\s*$/i, "").replace(/\/+$/, "");
  return [to, to.replace(/\?[^/#]*(?=#|$)/, "")];
}

function namedSo(part: string, bare = true): readonly string[] {
  const all = part.trim(), itself = all.length > MOST_SIGNS ? all.slice(all.lastIndexOf("/") + 1) : all;
  if (itself.length > MOST_SIGNS) return [];
  const unquoted = itself.replace(/^(?:["'`*~=<{\s“”„«»‘’「『【《]|[-–•] )+/, "").replace(/["'`*~=>}\],;:.…\s“”„«»‘’」』】》]+$/, "");
  const open = unquoted.replace(/^[("'`\s]+/, "").replace(/^\(/.test(unquoted) || !unquoted.includes("(") ? /[()（）"'`\s]+$/ : /[("'`\s]+$/, "");
  const lettered = (name: string): string => name.replace(/^(?:\p{N}+[.)]\s+|[^\p{L}\p{N}\p{M}]+)+/u, "").replace(/[^\p{L}\p{N}\p{M})]+$/u, "");
  const names = [open, ...(/^[\w-]+:(?!\/\/)/.test(open) ? [open.replace(/^[\w-]+:\s*["'`]*/, "")] : [])];
  return [...new Set([itself, itself.replace(/^["'`]+|["'`]+$/g, ""), unquoted, ...names, ...(bare ? names.map(lettered) : [])])];
}
const keysOfPart = (part: string): readonly string[] => [...new Set(namedSo(part).flatMap((name) => [name, name.replace(/ \([^()]*\)$/, "")]))].flatMap(keysOfPath);
function runsOf(said: string): readonly string[] {
  const from = Math.max(0, said.length - MOST_SIGNS), its = said.slice(from), starts = piecesOf(its, EITHER).map(({ at }) => at + its.slice(at).search(/[\p{L}\p{N}]/u));
  return [...(from === 0 ? [0] : []), ...Array.from(its.matchAll(BEGINS), ({ index, 0: sign }) => index + sign.length)].flatMap((at) => {
    const keys = keysOf(its.slice(at)), first = at + Math.max(0, its.slice(at).search(/[\p{L}\p{N}]/u));
    return starts.includes(first) ? keys : asPart(keys);
  });
}

interface Piece {
  readonly at: number;
  readonly end: number;
}
function piecesOf(said: string, between: RegExp, isOne: (sign: string, at: number) => boolean = () => true): readonly Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  for (const { index, 0: sign } of said.matchAll(between)) if (isOne(sign, index)) pieces.push({ at, end: index }), (at = index + sign.length);
  return [...pieces, { at, end: said.length }].filter((piece) => /[\p{L}\p{N}]/u.test(said.slice(piece.at, piece.end)) && !/^\s*[\w-]+:\s*$/.test(said.slice(piece.at, piece.end)));
}
const A_WORD = /[^\s,;،؛､、，；]+/g;
interface Word extends Piece {
  readonly first: number;
  readonly last: number;
}

class Row {
  readonly pieces: readonly Piece[];
  private readonly words: readonly Word[];
  readonly long: boolean;
  private readonly hasFolder: boolean;
  private readonly read = new Map<string, readonly string[]>();

  constructor(private readonly said: string) {
    this.pieces = piecesOf(said, EITHER);
    this.long = this.pieces.length > A_LIST;
    this.hasFolder = A_FOLDER.test(said);
    const words: Word[] = [];
    let first = 0;
    for (const { index, 0: word } of this.pieces.length === 0 ? [] : said.matchAll(A_WORD)) {
      if (word.length > MOST_SIGNS) continue;
      const at = index + word.search(/[\p{L}\p{N}\p{M}(]|$/u), end = index + word.replace(/[^\p{L}\p{N}\p{M})]+$/u, "").length;
      if (end <= at) continue;
      while (first < this.pieces.length - 1 && this.pieces[first]!.end <= at) first++;
      let last = first;
      while (last < this.pieces.length - 1 && this.pieces[last + 1]!.at < end) last++;
      words.push({ at, end, first, last });
    }
    this.words = words;
  }
  text({ at, end }: Piece): string {
    return this.said.slice(at, end);
  }
  private wordsFrom(a: number): number {
    let low = 0, high = this.words.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.words[middle]!.last >= a) high = middle;
      else low = middle + 1;
    }
    return low;
  }
  private isOne(first: Piece, end: number): boolean {
    return end - first.at <= MOST_SIGNS && !(this.hasFolder && A_FOLDER.test(this.said.slice(first.end, end)));
  }
  names(a: number, b: number, among = true): readonly string[] {
    const runs: { readonly at: number; readonly end: number; readonly whole: boolean }[] = [];
    for (let i = this.long ? a : Math.max(0, b - MOST_PIECES + 1); i <= a; i++) {
      const first = this.pieces[i]!;
      for (let j = b; j < (this.long ? b + 1 : Math.min(this.pieces.length, i + MOST_PIECES)); j++) if (this.isOne(first, this.pieces[j]!.end)) runs.push({ at: first.at, end: this.pieces[j]!.end, whole: true });
    }
    if (among) {
      const from = this.wordsFrom(a);
      for (let x = this.long ? from : Math.max(0, from - SOME_WORDS); x < Math.min(this.words.length, from + MOST_WORDS) && this.words[x]!.first <= b; x++) {
        const first = this.words[x]!;
        for (let y = Math.max(x + 1, from); y < Math.min(this.words.length, x + SOME_WORDS); y++) {
          const last = this.words[y]!;
          if (last.last - first.first >= (this.long ? 1 : SOME_PIECES) || !this.isOne(first, last.end)) break;
          runs.push({ at: first.at, end: last.end, whole: false });
        }
      }
    }
    return runs.sort((x, y) => y.end - y.at - (x.end - x.at)).flatMap((run) => this.keys(run.at, run.end, run.whole));
  }
  private keys(at: number, end: number, whole: boolean): readonly string[] {
    const where = `${at} ${end} ${whole}`, known = this.read.get(where);
    if (known !== undefined) return known;
    const text = this.said.slice(at, end), its = whole ? namedSo(text).flatMap(keysOf) : asPart(keysOf(text));
    this.read.set(where, its);
    return its;
  }
  written(piece: Piece): readonly string[] {
    return this.text(piece).split(/\s+/).filter((word) => word.length <= MOST_SIGNS).map((word) => word.replace(/^[^\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}]+$/gu, "")).filter((word) => /\p{L}/u.test(word) && /[\p{L}\p{N}][-_][\p{L}\p{N}]|\p{N}/u.test(word)).flatMap(keysOf);
  }
}
function inRow(said: string, file: boolean): readonly (readonly string[])[] {
  const all: (readonly string[])[] = [], row = new Row(said), { pieces } = row;
  const itsOwn = file ? / \([^()]*\)\s*$/.exec(said)?.index : undefined;
  const parts = (file ? piecesOf(said, EITHER, (sign, at) => sign !== " (" || !said.slice(at).includes(")")).slice(0, -1) : piecesOf(said, BETWEEN)).map((part) => ({ part, its: row.long ? [] : pieces.filter((piece) => piece.at >= part.at && piece.end <= part.end) }));
  const alone = new Set(parts.flatMap(({ its }) => (its.length === 1 ? its : [])));
  for (const [i, piece] of (file && !row.long ? pieces.slice(0, -1) : pieces).entries()) {
    const names = row.names(i, i), one = /\S\s+\S/.test(row.text(piece).trim()) ? [] : namedSo(row.text(piece)).flatMap(keysOf);
    if (row.long || (REMARK.test(said.slice(piece.end, piece.end + 2)) && piece.end !== itsOwn)) all.push([...names, ...keysOfPart(row.text(piece))]);
    if (!alone.has(piece)) all.push(names.filter((name) => !one.includes(name)));
    for (const word of row.written(piece)) all.push([...names.filter((name) => name.includes(word)), word]);
  }
  for (const { part, its } of parts) {
    if (its.length === 0) {
      all.push(keysOfPart(row.text(part)));
      continue;
    }
    const a = pieces.indexOf(its[0]!), names = row.names(a, a + its.length - 1);
    all.push([...names, ...keysOfPart(row.text(part))]);
    if (row.text(part).search(MAYBE) >= 0) all.push([...row.names(a, a + its.length - 1, false), its.map((_, k) => row.names(a + k, a + k).filter((key) => key !== "").join(OF)).join(EACH)]);
  }
  return all;
}

function wholeOf(text: string): readonly string[] {
  const at = text.lastIndexOf("/"), folder = at < 0 ? "" : text.slice(0, at + 2);
  return at >= 0 && (text.search(WEB) >= 0 || [EITHER, ENDING, A_LINK, /,/].some((sign) => folder.search(sign) >= 0)) ? [] : namedSo(text, false).flatMap(keysOf);
}
const A_PART = /(?:\[\[[^[\]]*\]\]|\[[^[\]]*\]\([^()]*\)|[^,])+/g;
const SOME_COMMAS = 5, AN_END = /\.(?:md|markdown|mdx)["'`)\]]*\s*$/i;

export function namesIn(item: string, ids: RegExp): readonly string[] {
  const parts = item.match(A_PART) ?? [], itself = parts.length > 1 ? wholeOf(plainly(item)) : [], ends = parts.map((part) => AN_END.test(part) || part.search(ids) >= 0), wide: { readonly from: number; readonly to: number; readonly keys: readonly string[] }[] = [];
  if (parts.length <= A_LIST) for (let n = SOME_COMMAS; n > 0; n--) for (let from = 0; from + n < parts.length; from++) if (!ends.slice(from, from + n).includes(true)) wide.push({ from, to: from + n, keys: wholeOf(plainly(parts.slice(from, from + n + 1).join(","))) });
  const all = new Set(parts.flatMap((part, i) => inPart(part, ids, [...itself, ...wide.filter(({ from, to }) => from <= i && i <= to).flatMap(({ keys }) => keys)])));
  for (let from = 0, to = 0; from < parts.length; from = ++to) {
    while (to < parts.length - 1 && !ends[to]) to++;
    if (to > from && to - from < A_LIST) for (const ways of inPart(parts.slice(from, to + 1).join(","), ids, [])) {
      const its = ways.split(OR).filter((way) => way.includes(",")).join(OR);
      if (its !== "") all.add(its);
    }
  }
  return [...all];
}
function inPart(written: string, ids: RegExp, wide: readonly string[]): readonly string[] {
  const all: (readonly string[])[] = [], item = plainly(written.replace(IN_OBSIDIAN, (_, file: string) => (all.push(keysOfPath(decoded(file))), ";"))), whole = [...wide, ...wholeOf(item)];
  const rest = ` ${item}`.replace(A_LINK, (_, name?: string, text?: string, path?: string) => {
    const to = name !== undefined || text !== undefined ? [name ?? text!] : targetsOf(path!);
    if (to[0]!.replace(WEB, "") !== "") all.push(to.flatMap(keysOfPath));
    return ";";
  }).replace(WEB, ";").replace(ids, (id, at: number, all: string) => (/^\.(?:md|markdown|mdx)\b/i.test(all.slice(at + id.length, at + id.length + 12)) ? id : ";"));
  let from = 0;
  for (const { index, 0: ending } of rest.matchAll(ENDING)) {
    const said = rest.slice(from, index);
    all.push(...[...inRow(said, true), runsOf(said)].map((ways) => [...whole, ...ways]));
    from = index + ending.length;
  }
  all.push(whole, ...inRow(rest.slice(from), false).map((ways) => [...whole, ...ways]));
  return all.map((ways) => [...new Set(ways)].filter((key) => key !== "").join(OR)).filter((ways) => ways !== "");
}
