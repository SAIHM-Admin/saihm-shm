import { isOfCalendar } from "./days.js";
import { saysLittle } from "./words.js";

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’]\p{L}+)?/gu, BIG = /^\p{Lu}/u;
const TITLES = new Set("mr mrs ms miss dr prof sir madam frau herr herrn familie firma mme mlle madame monsieur señor señora sr sra sig signor signora dott senhor senhora meneer mevrouw dhr mevr".split(" "));
const GERMAN = /(?<!\p{L})(?:der|dem|ein|einen|einem|ist|wann|und|mit|im|wir|ich|haben|hast|zum|zur|für|nicht|noch|schon|wurde|gibt|wer|wie)(?!\p{L})/u;
const COUNTS = /^(?:d(?:er|ie|as|en|em|es)|[kmds]?eine?[nmrs]?|ihre?[nmrs]?|unsere?[nmrs]?|unser|eure?[nmrs]?|euer|diese?[nmrs]?|jede[nmrs]?|welche[nmrs]?|alle[nmrs]?|viele[nmrs]?|im|am|zum|zur|vom|beim|ins|ans|\p{N}+)$/iu;

const NEAR = 40;

export interface Names {
  readonly words: ReadonlySet<string>;
  readonly plain: boolean;
}

export function namesIn(question: string): Names {
  const all = [...question.matchAll(WORD)].map((m) => ({ w: m[0].replace(/['’]\p{L}+$/u, ""), at: m.index, end: m.index + m[0].length }));
  const begins = (i: number): boolean => i === 0 || !(all[i - 1]!.w.length < 3 && question.slice(all[i - 1]!.end, all[i]!.at) === ". ") && (all[i]!.at <= NEAR ? /(?:^|[.!?:;…\n])["“”„«»'‘’([]*\s*(?:[-*+•]\s+)?$/u : /[.!?:;…\n]["“”„«»'‘’([]*\s*(?:[-*+•]\s+)?$/u).test(question.slice(Math.max(0, all[i]!.at - NEAR), all[i]!.at));
  const shouted = all.length > 1 && !/\p{Ll}/u.test(question), isBig = (i: number): boolean => i >= 0 && i < all.length && BIG.test(all[i]!.w), isName = (i: number): boolean => { const low = all[i]!.w.toLowerCase(); return low.length > 1 && !TITLES.has(low) && !saysLittle(low) && !isOfCalendar(low); };
  const words = new Set<string>();
  if (!shouted) for (const [i, { w }] of all.entries()) {
    if (!isBig(i) || !isName(i)) continue;
    const beside = (j: number): boolean => isBig(j) && /^\.?[\s-]+$/.test(question.slice(Math.min(all[i]!.end, all[j]!.end), Math.max(all[i]!.at, all[j]!.at)).replace(/^\./, TITLES.has(all[Math.min(i, j)]!.w.toLowerCase()) ? "" : ";"));
    const inRow = beside(i + 1) && isName(i + 1), behind = beside(i - 1) && (!begins(i - 1) || isName(i - 1) || TITLES.has(all[i - 1]!.w.toLowerCase()));
    if (/^\p{Lu}{2,}\p{N}*$/u.test(w) || all.length === 1 || inRow || behind || (!begins(i) && !(GERMAN.test(question) && [i - 1, i - 2].some((j) => j >= 0 && COUNTS.test(all[j]!.w))))) words.add(w.toLowerCase());
  }
  return { words, plain: shouted || !all.some((_, i) => isBig(i) && !begins(i)) };
}
