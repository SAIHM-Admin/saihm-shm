import type { Word } from "./words.js";

const SAME = 0.6;
const NAME = 4;
const MOST = 6, ALIKE = 40, WORDS = 60;

export interface Told {
  readonly cellId: string;
  readonly words: readonly Word[];
}
export type Things = (word: string, but?: string) => ReadonlySet<string> | undefined;

function inOrder(a: readonly string[], b: readonly string[]): (readonly [number, number])[] {
  const n = b.length + 1, best = new Uint8Array((a.length + 1) * n), both: (readonly [number, number])[] = [];
  for (let i = a.length - 1; i >= 0; i--) for (let k = b.length - 1; k >= 0; k--) best[i * n + k] = a[i] === b[k] ? best[(i + 1) * n + k + 1]! + 1 : Math.max(best[(i + 1) * n + k]!, best[i * n + k + 1]!);
  for (let i = 0, k = 0; i < a.length && k < b.length; ) {
    if (a[i] === b[k]) both.push([i++, k++]);
    else if (best[(i + 1) * n + k]! >= best[i * n + k + 1]!) i++;
    else k++;
  }
  return both;
}

export function thingsIn(memories: readonly Told[], words: Iterable<string>): Things {
  const having = new Map<string, number[]>([...words].map((w) => [w, []])), at = new Map<string, number[]>();
  const put = (list: number[] | undefined, i: number, most: number): void => {
    if (list !== undefined && list.length < most && list.at(-1) !== i) list.push(i);
  };
  const has = new Uint8Array(memories.length);
  for (const [i, m] of memories.entries()) for (const x of m.words.slice(0, WORDS)) {
    const list = x.tells ? having.get(x.w) : undefined;
    if (list !== undefined) has[i] = 1;
    put(list, i, MOST + 1);
  }
  for (const list of having.values()) for (const i of list) for (const x of memories[i]!.words.slice(0, WORDS)) if (!at.has(x.w)) at.set(x.w, []);
  for (const [i, m] of memories.entries()) for (const x of m.words.slice(0, WORDS)) put(at.get(x.w), i, Infinity);
  const common = new Uint8Array(memories.length), told = new Map<number, readonly string[]>();
  const wordsOf = (i: number): readonly string[] => {
    let words = told.get(i);
    if (words === undefined) told.set(i, (words = memories[i]!.words.slice(0, WORDS).map((x) => x.w)));
    return words;
  };
  type Alike = readonly [memory: number, words: readonly string[], both: readonly (readonly [number, number])[]];
  const read = new Map<number, readonly Alike[]>(), said = new Map<string, ReadonlySet<string> | undefined>();
  const alike = (p: number): readonly Alike[] => {
    let found = read.get(p);
    if (found !== undefined) return found;
    const a = wordsOf(p), own = new Set(a), near: number[] = [], rest: number[] = [];
    common.fill(0);
    for (const w of own) for (const i of at.get(w)!) common[i]!++;
    const least = (SAME * (a.length - 2 * NAME)) / 2 - (a.length - own.size);
    for (let i = 0; i < common.length && near.length < ALIKE; i++) {
      if (common[i] === 0 || i === p || (has[i] === 0 && rest.length === ALIKE) || common[i]! < least + (SAME * Math.min(memories[i]!.words.length, WORDS)) / 2) continue;
      (has[i] === 1 && memories[i]!.words.some((x) => having.has(x.w) && !own.has(x.w)) ? near : rest).push(i);
    }
    found = [...near, ...rest].slice(0, ALIKE).map((i) => {
      const b = wordsOf(i);
      return [i, b, inOrder(a, b)] as const;
    });
    read.set(p, found);
    return found;
  };
  const othersOf = (x: string, but: string | undefined): ReadonlySet<string> | undefined => {
    const pairs = new Map<string, (readonly [number, number])[]>(), sure = new Set<string>();
    for (const p of having.get(x) ?? []) {
      if (memories[p]!.cellId === but) continue;
      const a = wordsOf(p), own = new Set(a), place = a.indexOf(x);
      for (const [q, b, both] of alike(p)) {
        if (memories[q]!.cellId === but || b.includes(x)) continue;
        let from: readonly [number, number] = [-1, -1], to: readonly [number, number] = [a.length, b.length];
        for (const pair of both) {
          if (pair[0] < place) from = pair;
          else {
            to = pair;
            break;
          }
        }
        const mine = to[0] - from[0] - 1, its = to[1] - from[1] - 1;
        if (its > NAME || mine > NAME || both.length < (SAME * (a.length + b.length - mine - its)) / 2) continue;
        for (let k = from[1] + 1; k < to[1]; k++) {
          const y = b[k]!, had = pairs.get(y);
          if (own.has(y) || !memories[q]!.words[k]!.tells) continue;
          if (had === undefined) pairs.set(y, [[p, q]]);
          else {
            if (had.some(([r, s]) => r !== p && s !== q)) sure.add(y);
            had.push([p, q]);
          }
        }
      }
    }
    return sure.size === 0 ? undefined : sure;
  };
  return (word, but) => {
    const key = `${word} ${but ?? ""}`;
    if (!said.has(key)) said.set(key, othersOf(word, but));
    return said.get(key);
  };
}
