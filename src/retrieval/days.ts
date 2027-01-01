import { asksAtAll, asksOfIt, saysLittle, SMALL, wordsOf } from "./words.js";

interface Span {
  readonly from: number;
  readonly to: number;
  readonly year: boolean;
}

export interface Day {
  readonly at: number;
  readonly end: number;
  readonly spans: readonly Span[];
  readonly passing?: true;
  readonly held?: true;
  readonly past?: true;
  readonly was?: true;
  readonly mid?: number;
  readonly aside?: true;
  readonly unsure?: true;
  readonly other?: true;
  readonly back?: true;
  readonly whole?: true;
  readonly each?: true;
}

const MONTHS = ["january|jan|januar|janvier|janv|enero|ene|gennaio|janeiro|januari", "february|feb|februar|février|févr|fév|febrero|febbraio|fevereiro|fev|februari", "march|mar|märz|mär|mrz|mars|marzo|março|maart|mrt",
  "april|apr|avril|avr|abril|abr|aprile", "may|mai|mayo|maggio|maio|mei", "june|jun|juni|juin|junio|giugno|giu|junho", "july|jul|juli|juillet|juil|julio|luglio|lug|julho", "august|aug|août|agosto|ago|augustus",
  "september|sept|sep|septembre|septiembre|settembre|setembro", "october|oct|oktober|okt|octobre|octubre|ottobre|ott|outubro", "november|nov|novembre|noviembre|novembro", "december|dec|dezember|dez|décembre|déc|diciembre|dic|dicembre|dezembro"];
const MONTH_OF = new Map(MONTHS.flatMap((names, i) => names.split("|").map((name) => [name, i + 1] as const)));
const MONTH = [...MONTH_OF.keys()].sort((a, b) => b.length - a.length).join("|"), END = "(?![\\p{L}\\p{N}])";
const WEEKDAYS = "(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?|mo|di|mi|do|fr|sa|so|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|lunes|martes|miércoles|jueves|viernes|sábado|domingo|lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica|(?:segunda|terça|quarta|quinta|sexta)(?:-feira)?|maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag|ma|wo|vr|za|zo|lun|mer|jeu|ven|sam|dim|mié|jue|vie|sáb|dom|gio|sab|seg|ter|qua|qui|sex)\\.?,?\\s+";
const BEFORE = `(?:the |den |dem |zum |vom |le |el |il |al |on )?(?:${WEEKDAYS}|mar\\.?,?\\s+)?(?:the |den |dem |le |el |il )?`, TO = `\\s*(?:to|until|till|through|thru|bis(?: zum)?|jusqu['’]au|au|hasta|al|a|all['’]|até|t/m|tot en met|tot|til|[-\u2010-\u2015\u2212/]|[-=]?>|\u2192)\\s*${BEFORE}`, AND = `\\s*(?:and|or|und|oder|et|ou|y|e|o|en|&|,)\\s*${BEFORE}`;
const TO_NUMBERS = TO.replace("\u2212/]", "\u2212]");
const ON = (words: string): string => `(?<=(?<![\\p{L}\\p{N}])(?:${words}) (?:${WEEKDAYS})?)`;
const FORMS = new RegExp([
  "(?<i1>\\d{4}-\\d\\d-\\d\\d)(?:/|\\.{2,3})(?<i2>\\d{4}-\\d\\d-\\d\\d)(?!\\d)", `(?<p1>\\d{1,2})/(?<p2>\\d{1,2})${TO_NUMBERS}(?<p3>\\d{1,2})/(?<p4>\\d{1,2})(?![\\d/])`, `(?<q1>\\d{1,2})\\.(?<q2>\\d{1,2})\\.${TO_NUMBERS}(?<q3>\\d{1,2})\\.(?<q4>\\d{1,2})\\.(?!\\d)`,
  "(?<y1>\\d{4})(?<s1>[-/._])(?<m1>\\d{1,2})\\k<s1>(?<d1>\\d{1,2})(?!\\d)", `(?<y2>(?:19|20)\\d{2})(?<m2>[01]\\d)(?<d2>[0-3]\\d)${END}`,
  "(?<d3>\\d{1,2})\\.(?<m3>\\d{1,2})\\.(?<y3>\\d{4}|[2-4]\\d)(?!\\.?\\d)", "(?<a4>\\d{1,2})(?<s4>[/-])(?<b4>\\d{1,2})\\k<s4>(?<y4>\\d{4}|\\d{2})(?!\\d)",
  `(?<d5>\\d{1,2})(?:st|nd|rd|th|er|\\.|°|º)?[ ]+(?:of |de )?(?<n5>${MONTH})${END}\\.?(?:,? (?:de |del )?(?<y5>\\d{4})(?!\\d))?`, `(?<n6>${MONTH})\\.? (?<d6>\\d{1,2})(?:st|nd|rd|th|°|º)?(?![\\p{L}\\p{N}]|[.:]\\d|[-/]\\d{1,2}[-/]\\d| (?:de |di |of )?(?:${MONTH})${END})(?:,? (?<y6>\\d{4})(?!\\d))?`,
  `(?<l1>(?:\\d{1,2}\\.\\d{1,2}\\.${AND})+\\d{1,2}\\.\\d{1,2}\\.)(?!\\d)`, `(?<l2>(?:\\d{1,2}/\\d{1,2}${AND})+\\d{1,2}/\\d{1,2})(?![\\d/])`, `${ON("am|ab|vom|zum|bis|seit|den|dem")}(?<d7>\\d{1,2})\\.(?<m7>\\d{1,2})(?:\\.(?!\\d)|(?<=(?<!\\p{L})am \\d{1,2}\\.\\d{1,2})(?![.\\d]))`, `${ON("on|since|until|till|am|vom|le|du|au|el|del|al|il|dal|op|tot|vanaf|sinds|em|dia|día|até|desde")}(?<a8>\\d{1,2})(?:/|(?<=(?<!\\p{L})(?:op|tot|vanaf|sinds) \\d{1,2})-)(?<b8>\\d{1,2})(?![\\d/]|[.,-]\\d| of )`,
].map((form) => `(?:${form})`).join("|"), "iuy"), ALONE = /[\p{L}\p{N}]$|\d[.,/:-]$/u;
const SURELY = /(?<!\p{L})(?:on|by|of|from|since|until|till) (?:the )?$/iu;
const WORD_BEFORE = /(\p{L}+)\.? $/u, WORD_CHARS = 14;
const TUESDAY = /^ (?:au|al|a) |^\/\d/i;

const today = (): number => Math.floor((Date.now() - new Date().getTimezoneOffset() * 60_000) / 86_400_000);
function dayOf(year: number | undefined, month: number, date: number): Span | undefined {
  const at = Date.UTC(year ?? 2024, month - 1, date), day = new Date(at);
  if (day.getUTCMonth() !== month - 1 || day.getUTCDate() !== date) return undefined;
  const n = year === undefined ? (at - Date.UTC(2024, 0, 1)) / 86_400_000 : at / 86_400_000;
  return { from: n, to: n, year: year !== undefined };
}
const RING = 366;
const inYear = ({ from, to, year }: Span): Span => (!year ? { from, to, year } : to - from >= RING - 1 ? { from: 0, to: RING - 1, year: false } : { from: ofYear(from), to: ofYear(to), year: false });
const ofYear = (n: number): number => { const d = new Date(n * 86_400_000); return (Date.UTC(2024, d.getUTCMonth(), d.getUTCDate()) - Date.UTC(2024, 0, 1)) / 86_400_000; };
const holds = ({ from, to }: Span, n: number): boolean => (from <= to ? from <= n && n <= to : n >= from || n <= to);
export const dayInYear = (e: Entry): number => { const [s] = likelyDay(e).spans; return s === undefined ? -1 : onYear(s); };
const onYear = ({ from, year }: Span): number => (year ? ofYear(from) : from);
export const daysApart = (a: Entry, b: Entry): number => { const n = Math.abs(dayInYear(a) - dayInYear(b)); return Math.min(n, RING - n); };
function meet(a: Span, b: Span): boolean {
  if (a.year && b.year) return a.from <= b.to && b.from <= a.to;
  const x = inYear(a), y = inYear(b);
  return holds(x, y.from) || holds(y, x.from);
}
const longOf = ({ from, to, year }: Span): number => (year ? to - from : (to - from + RING) % RING) + 1;

const NUMBER = "(?<![\\p{L}\\p{N}.,:/-])(\\d{1,2})(?:st|nd|rd|th|er|\\.|°|º)?";
const BEHIND_IT = `(?:,? ?\\(mar\\.?\\)|,? ?\\(?(?:${WEEKDAYS.slice(0, -"\\s+".length)}\\s*)\\)?|,? (?:at |um |à |alle |a las |às )?\\d{1,2}(?:[:.h]\\d{2})?(?: ?(?:uhr|h|am|pm))?(?![\\p{L}\\p{N}.]))?`;
const BETWEEN = new RegExp(`^${BEHIND_IT}${TO}$`, "iu"), BEGINS = new RegExp(`${NUMBER}${TO}$`, "iu"), LISTED = new RegExp(`(?<![\\p{L}\\p{N}.,:/-])(?:\\d{1,2}(?:st|nd|rd|th|er|\\.|°|º)?${AND})+$`, "iu"), LISTS = new RegExp(`^(?:${AND}\\d{1,2}(?:st|nd|rd|th)?(?![\\p{L}\\p{N}]|[.:/]\\d))+(?!\\s*\\p{L})`, "iu"), HALF = new RegExp(`(?<![\\p{L}\\p{N}.,:/-])(\\d{1,2})(?:\\.(?=\\d{1,2}\\.)|/)(\\d{1,2})\\.?${TO}$`, "iu"), AMONG = new RegExp(`(?<!\\p{L})(?:between|zwischen|entre|tra|fra|tussen)\\s+${BEFORE}${NUMBER}${AND}$`, "iu"), ENDS = new RegExp(`^${TO}(\\d{1,2})(?:st|nd|rd|th)?(?![\\p{L}\\p{N}]|[.:]\\d)`, "iu");
interface One extends Day {
  readonly y: number | undefined;
  readonly m: number;
  readonly d: number;
  readonly first: boolean;
  readonly last: boolean;
  readonly ways?: readonly Pick<One, "y" | "m" | "d">[];
}

export function daysIn(text: string): readonly Day[] {
  const out: (Day | One)[] = [];
  for (const one of singlesIn(text)) {
    const before = out.at(-1), left = text.slice(Math.max(before?.end ?? 0, one.at - 40), one.at);
    if (before !== undefined && "m" in before && one.at - before.end < 40 && BETWEEN.test(left)) {
      const spans = periods(before, one);
      if (spans.length > 0) {
        out.splice(-1, 1, { at: before.at, end: one.end, spans });
        continue;
      }
    }
    const half = one.first ? HALF.exec(left) : null, start = half === null ? undefined : +text.slice(one.at, one.at + 2).replace(/\D/, "") === one.d ? { y: undefined, m: +half[2]!, d: +half[1]! } : { y: undefined, m: +half[1]!, d: +half[2]! }, span = start === undefined || dayOf(2024, start.m, start.d) === undefined ? undefined : through(start, one);
    if (span !== undefined) {
      out.push({ at: one.at - half![0].length, end: one.end, spans: [span] });
      continue;
    }
    const from = one.first || (one.m > 0 && one.last) ? (BEGINS.exec(left) ?? AMONG.exec(left)) : null, right = text.slice(one.end, one.end + 60), to = one.last ? ENDS.exec(right) : null;
    const also = one.first && from === null ? LISTED.exec(left) : one.last && to === null ? LISTS.exec(right) : null, others = also === null ? [] : [...also[0].matchAll(/\d{1,2}/g)].map(([n]) => dayOf(one.y, one.m, +n));
    const since = from !== null && +from[1]! < one.d ? through({ ...one, d: +from[1]! }, one) : undefined, until = to !== null && +to[1]! > one.d ? through(one, { ...one, d: +to[1]! }) : undefined;
    if (since !== undefined) out.push({ at: one.at - from![0].length, end: one.end, spans: [since] });
    else if (others.length > 0 && others.every((s) => s !== undefined)) out.push(one.first ? { at: one.at - also![0].length, end: one.end, spans: [...others, ...one.spans], each: true } : { at: one.at, end: one.end + also![0].length, spans: [...one.spans, ...others], each: true });
    else if (until !== undefined) out.push({ at: one.at, end: one.end + to![0].length, spans: [until] });
    else out.push(one);
  }
  return out;
}

function periods(a: One, b: One): readonly Span[] {
  if (a.m > 0 && b.m > 0) return [through(a, b)].filter((s) => s !== undefined);
  const ways = ({ y, m, d, ways }: One): readonly Pick<One, "y" | "m" | "d">[] => (m > 0 ? [{ y, m, d }] : (ways ?? []));
  const all = ways(a).flatMap((x, i) => ways(b).flatMap((z, k) => (a.m === 0 && b.m === 0 && i !== k ? [] : (through(x, z) ?? []))));
  return likely(all);
}
const likely = (all: readonly Span[]): readonly Span[] => all.filter((s) => longOf(s) <= 2 * Math.min(...all.map(longOf)));

function through(a: Pick<One, "y" | "m" | "d">, b: Pick<One, "y" | "m" | "d">): Span | undefined {
  const later = b.m > a.m || (b.m === a.m && b.d > a.d);
  if (a.y === undefined && b.y === undefined) return between([a.m, a.d], [b.m, b.d]);
  const from = dayOf(a.y ?? (later ? b.y! : b.y! - 1), a.m, a.d), to = dayOf(b.y ?? (later ? a.y! : a.y! + 1), b.m, b.d);
  return from === undefined || to === undefined || to.from <= from.from ? undefined : { from: from.from, to: to.from, year: true };
}

function between([m1, d1]: readonly [number, number], [m2, d2]: readonly [number, number]): Span | undefined {
  const a = dayOf(undefined, m1, d1), b = dayOf(undefined, m2, d2);
  return a === undefined || b === undefined ? undefined : { from: a.from, to: b.from, year: false };
}

function* singlesIn(text: string): Generator<One> {
  let read = 0;
  for (const { index } of text.matchAll(/\d+/g)) {
    if (index < read) continue;
    const word = WORD_BEFORE.exec(text.slice(Math.max(0, index - WORD_CHARS), index));
    FORMS.lastIndex = word !== null && index - word[0].length >= read && MONTH_OF.has(word[1]!.toLowerCase()) ? index - word[0].length : index;
    const month = FORMS.exec(text), m = month !== null && !(/^mar\b/i.test(month[0]) && TUESDAY.test(text.slice(month.index + month[0].length))) ? month : ((FORMS.lastIndex = index), FORMS.exec(text));
    if (m === null) continue;
    const on = read > 0 && read === m.index - 1 && text[read] === "-";
    read = m.index + m[0].length;
    const g = m.groups!, two = text.slice(Math.max(0, m.index - 4), m.index);
    if (g["i1"] !== undefined) {
      const [a, b] = [g["i1"], g["i2"]!].map((iso) => dayOf(...(iso.split("-").map(Number) as [number, number, number])));
      if (!ALONE.test(two) && a !== undefined && b !== undefined && a.from <= b.from) yield { at: m.index, end: m.index + m[0].length, spans: [{ from: a.from, to: b.to, year: true }], y: undefined, m: 0, d: 0, first: false, last: false };
      continue;
    }
    const list = g["l1"] ?? g["l2"];
    if (list !== undefined) {
      const its = [...list.matchAll(/(\d{1,2})[./](\d{1,2})/g)].map(([, a, b]) => [+a!, +b!] as const), dayFirst = g["l1"] !== undefined || its.some(([a]) => a > 12);
      const spans = dayFirst || its.some(([, b]) => b > 12) ? its.map(([a, b]) => (dayFirst ? dayOf(undefined, b, a) : dayOf(undefined, a, b))) : [undefined];
      if (!ALONE.test(two) && spans.every((s) => s !== undefined)) yield { at: m.index, end: m.index + m[0].length, spans, each: true, y: undefined, m: 0, d: 0, first: false, last: false };
      continue;
    }
    if (g["p1"] !== undefined || g["q1"] !== undefined) {
      const [a, b, c, d] = ["1", "2", "3", "4"].map((n) => +(g[`p${n}`] ?? g[`q${n}`])!) as [number, number, number, number];
      const spans = likely([...(g["p1"] !== undefined ? [between([a, b], [c, d])] : []), between([b, a], [d, c])].filter((s) => s !== undefined));
      if (!ALONE.test(two) && spans.length > 0) yield { at: m.index, end: m.index + m[0].length, spans, y: undefined, m: 0, d: 0, first: false, last: false };
      continue;
    }
    if ((ALONE.test(two) && !(g["n5"] !== undefined && /(?<![\p{L}\p{N}.,:/-])\d{1,2}-$/u.test(two)) && !(on && g["n6"] !== undefined)) || ((g["n6"] === "may" || (g["n5"] === "may" && g["y5"] === undefined && !/ de /.test(m[0]))) && !SURELY.test(text.slice(Math.max(0, m.index - 12), m.index)))) continue;
    const year = g["y1"] ?? g["y2"] ?? g["y3"] ?? g["y4"] ?? g["y5"] ?? g["y6"], y = year === undefined ? undefined : year.length === 2 ? 2000 + +year : +year, a = g["a4"] ?? g["a8"], b = g["b4"] ?? g["b8"], name = g["n5"] ?? g["n6"];
    const d = +(g["d1"] ?? g["d2"] ?? g["d3"] ?? g["d5"] ?? g["d6"] ?? g["d7"] ?? 0), mo = name !== undefined ? MONTH_OF.get(name.toLowerCase())! : +(g["m1"] ?? g["m2"] ?? g["m3"] ?? g["m7"] ?? 0);
    const spans = (a !== undefined ? [dayOf(y, +a, +b!), ...(a === b ? [] : [dayOf(y, +b!, +a)])] : [dayOf(y, mo, d)]).filter((s) => s !== undefined);
    const [one] = a === undefined ? [[mo, d]] : dayOf(y, +a, +b!) === undefined ? [[+b!, +a]] : [[+a, +b!]];
    if (spans.length > 0) yield { at: m.index, end: m.index + m[0].length, spans, y, m: spans.length > 1 ? 0 : one![0]!, d: one![1]!, first: spans.length === 1 && /^\d{1,2}(?!\d)/.test(m[0]) && g["y1"] === undefined, last: name !== undefined && g["n6"] !== undefined && g["y6"] === undefined, ...(spans.length > 1 ? { ways: [{ y, m: +a!, d: +b! }, { y, m: +b!, d: +a! }] } : {}) };
  }
}

export function undated(text: string, keep: (d: Day) => boolean = () => false): string {
  const out = daysIn(text).filter((d) => !keep(d) && !isPart(text, d)), first = leading(text);
  if (first !== undefined && !keep(first) && !isPart(text, first) && !out.some((d) => d.at < first.end)) out.unshift(first);
  return out.length === 0 ? text : [...out.map((d, i) => text.slice(out[i - 1]?.end ?? 0, d.at)), text.slice(out.at(-1)!.end)].join(" ").replace(/\(\s*\)|\[\s*\]/g, " ").replace(/\s+([,:;.?!])/g, "$1").replace(/^[\s,:;.\u2013\u2014-]+/u, "").replace(/\s+/g, " ").trim();
}

const WEEK = ["sunday|sonntag|dimanche|domenica|domingo|zondag", "monday|montag|lundi|luned[ìi]|lunes|segunda(?:-feira)?|maandag", "tuesday|dienstag|mardi|marted[ìi]|martes|ter[çc]a(?:-feira)?|dinsdag", "wednesday|mittwoch|mercredi|mercoled[ìi]|mi[ée]rcoles|quarta(?:-feira)?|woensdag",
  "thursday|donnerstag|jeudi|gioved[ìi]|jueves|quinta(?:-feira)?|donderdag", "friday|freitag|vendredi|venerd[ìi]|viernes|sexta(?:-feira)?|vrijdag", "saturday|samstag|sonnabend|samedi|sabato|s[áa]bado|zaterdag"].map((names) => new RegExp(`^(?:${names})$`, "iu"));
export const isOfCalendar = (word: string): boolean => MONTH_OF.has(word.toLowerCase()) || WEEK.some((names) => names.test(word));
const NO_MONTH = new RegExp(`(?<![\\p{L}\\p{N}])(?:(?<week>${WEEK.map((names) => names.source.slice(4, -2)).join("|")}),? (?:the |den |dem |der |le |el |il |de |o |dia |día )*(?<n1>\\d{1,2})(?:st|nd|rd|th|er|e|\\.|°|º)?|the (?<n2>\\d{1,2})(?:st|nd|rd|th)|(?:am|zum|vom|dem|der) (?<n3>\\d{1,2})\\.|(?:le|au|du) (?<n4>\\d{1,2})(?:er)?|(?:il|dal|al|del|el|dia|día) (?<n5>\\d{1,2})[°º]?|de (?<n6>\\d{1,2})e)(?![\\p{L}\\p{N}]|[.,:/-]\\d)`, "giu");
const NEXT_WORD = /^[\s.]*(\p{L}+)/u, FOLLOWS = new Set("and or at in to from with for till until is are was were am do does did can could will would shall should has have had if when please again we i you he she they it there then what who where why how morning afternoon evening night instead already still off free about regarding concerning because kommt kommen gibt geht arbeitet früh morgens abends matin soir midi vient viene vengono cosa c mattina sera pomeriggio hay mañana tarde noche viene trabaja vem trabalha manhã komt werkt ochtend middag avond".split(" "));
const MEASURED = /^\s*[%‰°€$£¥]/u;
const NEAR_DAYS = 45;
const ASKING = new RegExp(`[?？؟]|(?<!\\p{L})(?:who|whom|whose|what|which|when|where|how|wer|wen|wem|wann|welche\\p{L}?|qui|quoi|quand|où|combien|quel\\p{L}*|chi|cosa|quando|dove|quant\\p{L}+|quién\\p{L}*|qué|cuándo|dónde|cómo|cuánt\\p{L}+|cuál\\p{L}*|quem|onde|wat|wanneer|waar|hoeveel)(?!\\p{L})|^\\P{L}*(?:(?:and|so|und|et|e|y|en|also|alors|allora)\\P{L}+)?(?:is|are|was|were|do|does|did|can|could|has|have|had|show|tell|find|list|give|get|open|check|read|summarize|wie|wo|warum|hat|habe|haben|ist|sind|war|kann|gibt?|zeig|such|finde|comment|donne|cherche|trouve|qu|que|est|montre|che|come|c['’]è|ho|siamo|mostra|dammi|dimmi|cerca|trova|hay|dame|dime|busca|he|muestra|o que|há|tem|hoe|zijn|heb|hebben|heeft|kan|laat|geef|zoek|toon|recap|raconte|racontez|résume|résumez|résumé|montrez|erzähl|erzähle|zeige|fasse|racconta|raccontami|riassumi|riassunto|mostrami|cuéntame|muéstrame|resumen|resumo|conta|vertel|overzicht|samenvatting)(?!\\p{L})`, "iu");
const VERB_END = /^(?:ge|be|ver|ont|her|aan|af|op|uit|mee|er|ent|an|ab|auf|aus|ein|mit|vor)\p{L}+(?:d|t|en|an)$|iert$/u;
const NEVER = new Set("mal rue avenue boulevard place chemin allée impasse via viale piazza corso calle avenida plaza rua praça".split(" ")), COUNTED = /(?:tag|abend|morgen|nacht|advent|ende|termin|versuch|tisch|fenster|haus|loch|gate|stand|platz|gleis|stock|spiel)$/u;
const MONTH_BEGINS = "(?:[Jj]an|[Ff][eé][bv]|[Mm][aä]r|[Aa]pr|[Aa]vr|[Aa]br|[Mm]a[giy]|[Mm]ei|[Jj]u[inl]|[Gg]iu|[Ll]ug|[Aa]ug|[Aa]oû|[Aa]go|[Ss]ep|[Ss]et|[Oo][kc]t|[Oo]tt|[Oo]ut|[Nn]ov|[Dd][eé][csz]|[Dd]ic|[EeGg][nN]e|[Gg]en)";
const NO_END = `(?!(?<=(?<![\\p{L}\\p{N}.,:])(?:(?:0?[1-9]|[12]\\d|3[01])(?:\\.(?:0?[1-9]|1[0-2]))?|${MONTH_BEGINS}\\p{L}{0,2})\\.)\\s+(?:\\p{Ll}|\\d|${MONTH_BEGINS}))(?<!(?<!\\p{L})(?:am|vom|zum|den|dem|der|beim|bis|ab) (?:0?[1-9]|[12]\\d|3[01])\\.)(?<!(?<![\\p{L}\\p{N}])(?:MM?|Mrs?|Ms|Dr|Hr|Fr|Mme|Mlle|Sra?|Dott|St|Nr)\\.)`;
export const SENTENCES = new RegExp(`(?<=[.!?…؟।])(?<! \\?\\?)${NO_END}\\s+|(?<=[。！？])`, "u");
function asksThere(query: string): (at: number, end: number) => boolean {
  let cuts: readonly (readonly [at: number, end: number])[] | undefined;
  const asks = new Map<number, boolean>();
  return (at, end) => {
    cuts ??= [...query.matchAll(CUTS)].map((m) => [m.index, m.index + m[0].length] as const);
    let from = 0, to = query.length;
    for (const [begin, till] of cuts) {
      if (begin >= end) { to = begin; break; }
      if (till <= at) from = till;
    }
    if (!asks.has(from)) asks.set(from, ASKING.test(query.slice(from, to)));
    return asks.get(from)!;
  };
}
const CUTS = new RegExp(`${SENTENCES.source}|\\n`, "gu");
function monthless(query: string, now: number): readonly Day[] {
  const small = query === query.toLowerCase(), asks = asksThere(query);
  return [...query.matchAll(NO_MONTH)].flatMap((m) => {
    if (!asks(m.index, m.index + m[0].length) || MEASURED.test(query.slice(m.index + m[0].length, m.index + m[0].length + 4))) return [];
    const g = m.groups!, n = +(g["n1"] ?? g["n2"] ?? g["n3"] ?? g["n4"] ?? g["n5"] ?? g["n6"])!, end = m.index + m[0].length, word = NEXT_WORD.exec(query.slice(end, end + 30))?.[1], next = word?.toLowerCase();
    const noun = word !== undefined && word !== next, german = g["n3"] !== undefined || /tag$|woch$|abend$/iu.test(g["week"] ?? ""), begins = !/\p{L}/u.test(query.slice(0, m.index));
    const sure = g["week"] !== undefined ? /(?:st|nd|rd|th|\.)$|(?:the|den|dem|der|de|le|dia) \d{1,2}e?$/iu.test(m[0]) || (noun && !german) || VERB_END.test(next ?? "")
      : g["n3"] !== undefined ? (noun ? /^am /iu.test(m[0]) && !COUNTED.test(next!) : !small || begins || VERB_END.test(next ?? "")) : g["n6"] !== undefined ? VERB_END.test(next ?? "") : g["n2"] === undefined && begins;
    if (next !== undefined && (NEVER.has(next) || (!sure && next.length > 2 && !FOLLOWS.has(next) && !SMALL.has(next)))) return [];
    const today = new Date(now * 86_400_000), all = [-3, -2, -1, 0, 1, 2, 3].flatMap((k) => dayOf(today.getUTCFullYear() + Math.floor((today.getUTCMonth() + k) / 12), ((today.getUTCMonth() + k + 12) % 12) + 1, n) ?? []);
    const week = g["week"] === undefined ? -1 : WEEK.findIndex((names) => names.test(g["week"]!)), of = all.filter(({ from }) => new Date(from * 86_400_000).getUTCDay() === week).filter(({ from }) => Math.abs(from - now) <= NEAR_DAYS).slice(0, 1);
    const spans = of.length > 0 ? of : [all.filter(({ from }) => from <= now).at(-1), all.find(({ from }) => from > now)].filter((s) => s !== undefined);
    return spans.length === 0 ? [] : [{ at: m.index, end, spans }];
  });
}

const A_WEEKDAY = `(?:${WEEK.map((names) => names.source.slice(4, -2)).join("|")})`;
const word = (words: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}-])(?:${words})(?![\\p{L}\\p{N}]|-\\p{L})`, "giu");
const DISTANT: readonly (readonly [said: RegExp, from: number])[] = [
  [word("(?:the )?day before yesterday|vorgestern|avant[- ]hier|(?:l['’])?altro ?ieri|avantieri|ieri l['’]altro|anteayer|antes de ayer|anteontem|eergisteren"), -2],
  [word("(?:the )?day after tomorrow|übermorgen|après[- ]demain|dopodomani|pasado mañana|depois de amanhã|overmorgen"), 2],
  [word("yesterday|last night|gestern|ieri|ayer|anoche|ontem|gisteren|gisteravond"), -1],
  [word("today|tonight|this (?:morning|afternoon|evening)|heute|aujourd['’]hui|ce (?:matin|soir)|oggi|stamattina|stasera|hoy|esta (?:mañana|tarde|noche)|hoje|vandaag|vanmorgen|vanmiddag|vanavond"), 0],
  [word("tomorrow|demain|domani|amanhã|(?<!(?:la|una|cada|buena|toda|media) )mañana"), 1],
  [word("(?<!(?:am|jeden|heute|gestern|guten|diesen|einem|einen|dem|den|der|goede|de|elke|iedere) )morgen"), 1],
];
const HIER = word("(?:d['’])?hier"), FRENCH = /(?<!\p{L})(?:qu|que|quoi|qui|quand|où|est|était|ai|avons|avez|ont|fait|les|nous|vous|elle|soir|matin)(?!\p{L})/iu;
const LAST = `last|this past|past|letzte[nrs]?|vergangene[nrs]?|vorige[nrs]?|afgelopen|verleden|scors[oa]|último|última`, NEXT = `next|this coming|coming|this|nächste[nrs]?|kommende[nrs]?|diese[nrs]?|prossim[oa]|próxim[oa]|volgende|komende|aanstaande|deze`;
const LAST_ONE = word(`(?:${LAST}) (?<w>${A_WEEKDAY})|(?<v>${A_WEEKDAY}) (?:derni?er|passé|scors[oa]|pasado|passad[oa])`), NEXT_ONE = word(`(?:${NEXT}) (?<w>${A_WEEKDAY})|(?<v>${A_WEEKDAY}) (?:prochain|prossim[oa]|próxim[oa]|que viene|que vem)`);
const ANY_ONE = word(`(?<!(?:every|each|jede[nrs]?|chaque|ogni|cada|todos los|todos os|los|as|às|aos|elke|iedere|le|il|santo|san|good|black|cyber|easter|ash|palm|holy) )(?<w>${A_WEEKDAY})(?<!(?:segunda|ter[çc]a|quarta|quinta|sexta))|(?<=(?:na|nesta) )(?<v>segunda|ter[çc]a|quarta|quinta|sexta)(?=\\s*(?:[?,.!;]|$))`);
const TO_ANOTHER = new RegExp(`${A_WEEKDAY}\\s*(?:-|–|to|through|thru|bis|à|au|a|al|tot|tot en met|t/m)\\s*(?:le |il |el )?${A_WEEKDAY}`, "iu");
const A_WEEK: readonly (readonly [said: RegExp, from: number])[] = [
  [word("(?:last|past) week|(?:letzte[nr]?|vorige[nr]?|vergangene[nr]?) woche|semaine (?:dernière|passée)|settimana scorsa|scorsa settimana|semana pasada|semana passada|(?:vorige|afgelopen) week"), -7],
  [word("this week|diese[r]? woche|cette semaine|questa settimana|esta semana|deze week"), 0],
  [word("next week|(?:nächste[nr]?|kommende[nr]?) woche|semaine prochaine|settimana prossima|prossima settimana|próxima semana|semana (?:que viene|que vem)|(?:volgende|komende) week"), 7],
];
function aMonth(year: number | undefined, month: number): Span | undefined {
  const begins = dayOf(year, month, 1);
  return begins === undefined ? undefined : { ...begins, to: begins.from + new Date(Date.UTC(year ?? 2024, month, 0)).getUTCDate() - 1 };
}
const MONTHS_ON: readonly (readonly [said: RegExp, from: number])[] = [
  [word("(?:last|past) month|(?:letzte[nr]?|vorige[nr]?|vergangene[nr]?) monats?|mois (?:dernier|passé)|mese scorso|scorso mese|mes pasado|mês passado|(?:vorige|afgelopen) maand"), -1],
  [word("this month|diese[nr]? monat|ce mois(?:-ci)?|questo mese|este mes|este mês|deze maand"), 0],
  [word("next month|(?:nächste[nr]?|kommende[nr]?) monats?|mois prochain|prossimo mese|mese prossimo|próximo mes|mes que viene|próximo mês|mês que vem|(?:volgende|komende) maand"), 1],
];
const OF_A_YEAR = `(?:,? (?:de |del |di )?(?<y>(?:19|20)\\d{2})|,? (?:of |de |di |d['’])?(?<now>this year|este año|quest['’]anno|cette année|dieses jahr(?:es)?|dit jaar|deste ano|este ano)|,? (?:of |de |di )?(?<before>last year|(?:letztes|voriges|vergangenes) jahr|(?:letzten|vorigen|vergangenen) jahres|l['’]an(?:née)? derni(?:er|ère)|del año pasado|dell['’]anno scorso|do ano passado|vorig jaar)|(?<was> (?:scorso|pasado|passado|dernier))|(?<then> (?:prossimo|próximo|prochain)))?`;
const NAMED_MONTHS = [...MONTH_OF.keys()].filter((name) => name.length > 3 || /^(?:may|mai|mei)$/.test(name)).join("|"), IN_ITALIAN = "gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre";
const A_MONTH = word(`(?:(?:au|le|du) mois d['’]|(?:in|im|en|em|nel|during|der|den|dem|vom|zum|(?:early|late|mid)|(?:the )?(?:beginning|start|middle|end) of|anfang|mitte|ende|(?:au|le|du) mois de|(?:début|mi|fin)|(?:inizio|metà|fine)|(?:principios|primeros|comienzos|mediados|finales|últimos) de|(?:no )?mês de|(?:begin|half|eind)) |(?:a|ad) (?=(?:${IN_ITALIAN}))|(?<last>(?:last|this past|letzten|letzter|vergangenen|lo scorso|el pasado|(?:no|o) passado|afgelopen|vorige)) |(?<next>(?:next|this coming|nächsten|kommenden|il prossimo|el próximo|(?:no|o) próximo|volgende|komende)) |(?<=(?:recap|summary|review|overview)(?: of| for)? |(?:notes|diary|journal|log|entries|everything) from ))(?<n>${NAMED_MONTHS})${OF_A_YEAR}`);
const MENTIONS = 40;
const TOGETHER = /(?:[,&/+–-]|(?<!\p{L})(?:and|or|to|till|until|und|oder|bis|et|ou|e|o|y|en|of|tot))\s*$/iu;
const isJoined = (text: string, at: number, name: string): boolean => !/^(?:may|march)$/.test(name) && TOGETHER.test(text.slice(Math.max(0, at - 12), at));
const BY_ITSELF = word(`(?<n>${NAMED_MONTHS})${OF_A_YEAR}`);
const yearSaid = (g: Readonly<Record<string, string | undefined>>): string | undefined => g["y"] ?? g["now"] ?? g["before"] ?? g["was"] ?? g["then"];
const isMonth = (name: string, year: string | undefined): boolean => year !== undefined || (name === name.toLowerCase() ? !/^(?:may|march|mars)$/.test(name) : !PERSON.test(name));
const PERSON = /^(?:april|may|june|august|avril|abril|julio|maggio|agosto|mars)$/i;
const WHAT_WAS = new RegExp(word("did|happened|went|came|had|spent|(?:what|who|where|how)(?: \\p{L}+){0,3} (?:was|were)|(?:have|has) (?:i|we|you|they|he|she|it) (?:been|done|gone|seen|met|made)|(?:notes|diary|journal|log|entries|everything|anything) from|recap|review|summary|summari[sz]e|zusammenfass\\p{L}*|erzähle?|(?:résum\\p{L}*|raconte\\p{L}*)(?:-(?:moi|nous))?|riassum\\p{L}*|riassunto|racconta\\p{L}*|cuénta\\p{L}*|resum\\p{L}*|conta|samenvat\\p{L}*|vertel"
  + "|war|waren|warst|gab|gabs|hatte|hatten|ging|gingen|kam|kamen|lief|liefen|passiert|geschehen|gemacht|getan|gesehen|getroffen|gearbeitet|geschafft|erledigt|unternommen|notiert|aufgeschrieben|geschrieben|eingetragen|festgehalten|besucht|gewesen|gegangen|gekommen|gelaufen|erlebt|verbracht"
  + "|(?:a|ai|as|avons|avez|ont)(?:[ -]\\p{L}+){0,2} (?:fait|noté|vu|écrit|eu|été|rencontré|travaillé|visité)|passé|était|étais|étions|avait|avais|avions|allé\\p{L}*|venu\\p{L}*|arrivé|vécu|passait"
  + "|successo|accaduto|capitato|fatto|era|ero|eravamo|visto|andat[oaie]|venut[oaie]|stat[oaie]|incontrato|lavorato|scritto|segnato|annotato|facevo|facevamo|rivisto|passato|combinato|succedeva|accadeva|stavo|stavamo"
  + "|pasó|pasaba|hicimos|hice|hizo|hubo|fue|fui|fuimos|estuve|estuvimos|vi|vimos|trabajé|trabajamos|vino|vinieron|iba|tuve|tuvimos|tenía|anoté|apunté|escribí|conocí|andaba|andábamos|estado"
  + "|aconteceu|aconteceram|passou|fizemos|fiz|fez|foi|foram|fomos|houve|havia|estive|estivemos|estava|trabalhei|trabalhamos|veio|vieram|tive|tivemos|tinha|anotei|escrevi|encontrei|andava|andei|andámos"
  + "|(?:wat|wie|waar|hoe) (?:was|waren)|gebeurde|gebeurd|deden|deed|gedaan|gezien|gewerkt|ontmoet|gegaan|geweest|kwam|kwamen|gekomen|hadden|stond|stonden|schreef|geschreven|opgeschreven|genoteerd|beleefd|meegemaakt").source, "iu");
const PLANNED = new RegExp(word("planned|scheduled|geplant|prévue?s?|programmé\\p{L}*|previst[oaie]|programmat[oaie]|planeado|planificado|planejado|gepland").source, "iu");
const HOW_MANY: readonly (readonly [many: number, names: RegExp])[] = ([[1, "a|an|one|ein|eine|einem|einer|un|una|uno|une|um|uma|een|één"], [2, "two|zwei|deux|due|dos|dois|duas|twee|a couple of|ein paar|een paar|un par de"], [3, "three|drei|trois|tre|tres|três|drie|a few|quelques|qualche|unos|unas|alguns|algumas|einigen"], [4, "four|vier|quatre|quattro|cuatro|quatro"], [5, "five|fünf|cinq|cinque|cinco|vijf"], [6, "six|sechs|sei|seis|zes"], [7, "seven|sieben|sept|sette|siete|sete|zeven"], [8, "eight|acht|huit|otto|ocho|oito"], [9, "nine|neun|neuf|nove|nueve|negen"], [10, "ten|zehn|dix|dieci|diez|dez|tien"], [14, "fourteen|vierzehn|quatorze|quattordici|catorce|veertien"], [15, "fifteen|fünfzehn|quinze|quindici|quince|vijftien"]] as const).map(([many, names]) => [many, new RegExp(`^(?:${names})$`, "iu")]);
const MANY = `(?<n>\\d{1,3}|${HOW_MANY.map(([, names]) => names.source.slice(4, -2)).join("|")})`, UNITS = "(?<d>days?|tag(?:en)?|jours?|giorn[oi]|días?|dias?|dag(?:en)?)|(?<w>weeks?|wochen?|semaines?|settiman[ae]|semanas?|week|weken)|(?<f>fortnights?)|(?<m>months?|monat(?:en)?|mois|mes[ei]?|meses|mês|maand(?:en)?)|(?<j>years?|jahr(?:en)?|ans?|ann[oi]|años?|anos?|jaar)";
const AGO = word(`${MANY} (?:${UNITS}) (?:ago|fa|geleden|atrás)`), AGO_BEFORE = word(`(?:vor|il y a|hace|há) ${MANY} (?:${UNITS})(?: atrás)?`);
function distant(query: string, now: number): readonly Day[] {
  const out: Day[] = [], asks = asksThere(query), add = (m: RegExpMatchArray, ...spans: readonly (readonly [from: number, to: number])[]): void => {
    const at = m.index!, end = at + m[0].length;
    if (asks(at, end)) out.push({ at, end, spans: spans.map(([from, to]) => ({ from, to, year: true })), passing: true });
  };
  for (const [said, from] of DISTANT) for (const m of query.matchAll(said)) add(m, [now + from, now + from]);
  if (FRENCH.test(query)) for (const m of query.matchAll(HIER)) add(m, [now - 1, now - 1]);
  const weekday = new Date(now * 86_400_000).getUTCDay(), monday = now - ((weekday + 6) % 7);
  for (const [said, from] of A_WEEK) for (const m of query.matchAll(said)) add(m, [monday + from, monday + from + 6]);
  let alone: boolean | undefined, was: boolean | undefined, mentions = 0;
  const only = (): boolean => {
    if (alone !== undefined) return alone;
    const rest = [...MONTHS_ON.map(([said]) => said), A_MONTH, AGO, AGO_BEFORE].reduce((left, said) => left.replace(said, " "), query);
    return (alone = asksOfIt(rest.replace(BY_ITSELF, (all: string, ...its: unknown[]) => { const g = its.at(-1) as Record<string, string | undefined>; return (rest === query ? isMonth(g["n"]!, yearSaid(g)) : isJoined(rest, its.at(-3) as number, g["n"]!)) ? " " : all; })));
  };
  const hold = (m: RegExpMatchArray, span: Span, mid?: number): void => {
    const at = m.index!, end = at + m[0].length;
    if (mentions++ < MENTIONS && only() && asks(at, end)) out.push({ at, end, spans: [span], passing: true, held: true, ...(mid !== undefined ? { mid } : {}), ...((was ??= WHAT_WAS.test(query) && !PLANNED.test(query)) ? { past: true as const } : {}) });
  };
  const date = new Date(now * 86_400_000), first = (month: number): number => Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + month, 1) / 86_400_000;
  for (const [said, from] of MONTHS_ON) for (const m of query.matchAll(said)) hold(m, { from: first(from), to: first(from + 1) - 1, year: true });
  for (const said of [A_MONTH, BY_ITSELF]) for (const m of query.matchAll(said)) {
    const g = m.groups!, month = MONTH_OF.get(g["n"]!.toLowerCase())!, y = date.getUTCFullYear(), its = date.getUTCMonth() + 1;
    const year = g["y"] ?? (g["now"] !== undefined ? y : g["before"] !== undefined ? y - 1 : (g["last"] ?? g["was"]) !== undefined ? (month < its ? y : y - 1) : (g["next"] ?? g["then"]) !== undefined ? (month > its ? y : y + 1) : undefined);
    if (said === BY_ITSELF && (!(isMonth(g["n"]!, yearSaid(g)) || (out.length > 0 && isJoined(query, m.index, m.groups!["n"]!))) || out.some((d) => d.at <= m.index && m.index < d.end))) continue;
    const span = aMonth(year === undefined ? undefined : +year, month);
    if (span !== undefined) hold(m, span);
  }
  for (const said of [AGO, AGO_BEFORE]) for (const m of query.matchAll(said)) {
    const g = m.groups!, many = /^\d/.test(g["n"]!) ? +g["n"]! : HOW_MANY.find(([, names]) => names.test(g["n"]!))![0], [days, about] = g["d"] !== undefined ? [many, many > 2 ? 1 : 0] : g["w"] !== undefined ? [7 * many, 3] : g["f"] !== undefined ? [14 * many, 3] : g["m"] !== undefined ? [Math.round(30.44 * many), 10] : [Math.round(365.25 * many), 15];
    if (days < 40_000) hold(m, { from: now - days - about, to: now - days + about, year: true }, now - days);
  }
  if (TO_ANOTHER.test(query)) return out;
  const ahead = (m: RegExpMatchArray): number => (WEEK.findIndex((names) => names.test(m.groups!["w"] ?? m.groups!["v"]!)) - weekday + 7) % 7;
  for (const m of query.matchAll(LAST_ONE)) add(m, [now + ahead(m) - 7, now + ahead(m) - 7]);
  for (const m of query.matchAll(NEXT_ONE)) add(m, [now + ahead(m), now + ahead(m)]);
  for (const m of query.matchAll(ANY_ONE)) add(m, [now + ahead(m) - 7, now + ahead(m) - 7], [now + ahead(m), now + ahead(m)]);
  return out;
}
const isLiteral = (query: string, { at, end }: Day): boolean => /["'`“„«‹‘]$/u.test(query.slice(0, at).trimEnd()) && /^["'`”“»›’]/u.test(query.slice(end).trimStart());
export function daysAsked(query: string, now: number = today()): readonly Day[] {
  const first = leading(query, "query"), whole = daysIn(query), all = [...(first === undefined || whole.some((d) => d.at < first.end) ? whole : [first, ...whole])];
  for (const d of [...monthless(query, now), ...distant(query, now)]) if (!all.some((o) => d.at < o.end + 3 && o.at < d.end + NEXT_TO)) all.push(d);
  if (all.length > 0 && !asksAtAll(query, all.reduceRight((text, d) => `${text.slice(0, d.at)} ${text.slice(d.end)}`, query), all.map((d) => d.at))) return [];
  for (let i = all.length - 1; i >= 0; i--) if (isLiteral(query, all[i]!)) all.splice(i, 1);
  const record = all.length === 0 ? null : A_RECORD_OF.exec(query), written = record !== null ? +(record[1] ?? record[2] ?? record[3])! : all.length > 0 && LAST_RECORD.test(query) ? new Date(now * 86_400_000).getUTCFullYear() - 1 : undefined;
  const ofYears = all.length > 0 && OF_ANY_YEAR.test(query), short = !ofYears && all.length > 0 && SHORT_LAST.test(query);
  for (const [i, d] of all.entries()) {
    const its = inYearSaid(query, d, now, written, ofYears || short);
    all[i] = ofYears && its.spans.every((s) => !s.year) ? { ...its, unsure: true } : its;
  }
  return all.some((d) => d.held !== true) && WHAT_WAS.test(query) && !PLANNED.test(query) ? all.map((d) => (d.held === true ? d : { ...d, was: true as const })) : all;
}
const TO_A_YEAR = "(?:back )?(?:(?:in|of|from|the|im|dem|des|das|vom|aus|von|en|de|du|la|le|el|al|del|della|dello|di|nel|nello|il|lo|em|no|do|o|van|het|uit) |(?:d|l|dell|nell|quell)['’]){0,3}";
const YEARS = "(?:years?|jahr(?:en)?|ans?|ann[oi]|años?|anos?|jaar)", YEARS_AGO = `(?:${MANY} ${YEARS} (?:ago|back|fa|geleden|atrás|earlier|früher|zuvor|davor|vorher|plus tôt|auparavant|eerder|ervoor|daarvoor|(?:before|avant|antes|prima)(?= ?(?:[?!.,;)]|$)))|(?:vor|(?:il )?y a|hace|há) (?<m>[\\p{L}\\d]+) ${YEARS}(?: atrás)?)`, IN_YEARS = `(?:in|dans|dentro de|tra|fra|daqui a|over) (?<k>[\\p{L}\\d]+) ${YEARS}`;
const yearFromNow = (to: string): string => `${to}(?:(?<two>year before last|vorletzte[ns]? jahr(?:es)?|voorvorig(?:e)? jaar|año antepasado|ano retrasado)|(?<one>(?:last|previous|past) (?:year|yr)|year before|(?:letzte[ns]?|vorige[ns]?|vergangene[ns]?) jahr(?:e?s)?|vorjahr(?:e?s)?|jahr (?:davor|zuvor|vorher)|an(?:née)? (?:derni(?:er|ère)|passée?|précédente?)|année d['’]avant|año (?:pasado|anterior)|(?:scorso|passato|precedente) anno|anno (?:scorso|passato|prima|precedente)|ano (?:passado|anterior)|(?:vorige?|afgelopen|verleden) jaar|jaar (?:ervoor|daarvoor|tevoren))|(?<none>this year|diese[ms]? jahr(?:es)?|cette année|este año|quest['’]anno|(?:n?d?este) ano|dit jaar)|(?<after>year after next|übernächste[ns]? jahr(?:es)?)|(?<next>(?:next|coming|following) (?:year|yr)|(?:nächste[ns]?|kommende[ns]?) jahr(?:es)?|an(?:née)? prochaine?|(?:pr[óo]ximo año|año (?:que viene|pr[óo]ximo))|(?:prossimo anno|anno prossimo)|(?:pr[óo]ximo ano|ano que vem)|(?:volgend|komend) jaar)|${YEARS_AGO}|${IN_YEARS})(?!['’]s(?!\\p{L})|\\p{L})`;
const A_YEAR_FROM_NOW = yearFromNow(TO_A_YEAR), IN_A_YEAR = yearFromNow("(?:(?:in|im|en|em|no|nel|nello|the|el|il|lo|o|het|das|dem) |(?:nell|l)['’]){0,2}");
const A_YEAR_OF = `${TO_A_YEAR}(?:(?:year|jahre?|an(?:née)?|año|anno|ano(?: de)?|jaar) )?(?<y>(?:19|20)\\d\\d)(?!\\d|[/–-]\\d|['’]s(?!\\p{L}))`;
const YEAR_BEHIND = new RegExp(`^${OF_A_YEAR}(?!\\p{L}|['’]s(?!\\p{L}))`, "iu"), SAID_BEHIND = new RegExp(`^(?:(?<comma>,)? | ?[(\\[])(?:${A_YEAR_OF}|${A_YEAR_FROM_NOW}|(?:(?:of |de |del |di |van |in |im |en |nel |em )?['’](?<short>\\d\\d)|(?:(?:de|del|di) )?(?<last>\\d\\d)(?=\\s*(?:[?!.…]|$)))(?!\\d))`, "iu");
const SAID_BEFORE = new RegExp(`(?<!\\p{L})(?:(?:back )?(?:in|im|anno|en|em|no|nel(?:l['’]|(?= )))(?: ?(?:the |het |el |l['’]|dem )?(?:year|jahre?|an(?:née)?|año|anno|ano(?: de)?|jaar))? (?<y>(?:19|20)\\d\\d)(?!\\d|[/–-]\\d|['’]s(?!\\p{L})| (?:words|characters|tokens|steps|wort(?:en|e)?|wörtern?|zeichen|mots|parole|palabras|palavras|woorden)(?!\\p{L}))|${IN_A_YEAR})`, "giu"), OF_ITS_ENTRY = /(?<!\p{L})last year['’]s(?: \p{L}+){1,3} (?:of|from) (?:the )?$/iu;
const RECORDS = "notes|log|diary|journal|notizen|tagebuch|carnet|appunti|diario|notas|diário|dagboek|notities", BOOKS = `${RECORDS}|notebook|calendar|planner|agenda|kalender|notizbuch|cahier|quaderno|cuaderno|caderno|logboek`;
const A_RECORD_OF = new RegExp(`(?<!\\p{L})(?:(20\\d\\d)(?:['’]s|er)?[ -](?:${BOOKS}|entry|entries|eintrag|entrée|entrada|voce)|(?:${BOOKS})(?:[ -](?:of|for|from|von|de|du|del|di|do|van))?[ -](20\\d\\d))(?![\\p{L}\\d])|^\\s*(20\\d\\d)\\s*[:,]\\s`, "iu"), LAST_RECORD = new RegExp(`(?<!\\p{L})last year['’]s (?:${BOOKS})(?!\\p{L})`, "iu");
const OF_ANY_YEAR = /(?<!\d)(?:19|20)\d\d(?!\d)|(?<!\p{L})['’]\d\d(?!\d)|(?<!\p{L})(?:years?|yrs?|decades?|(?:vor)?jahr(?:e|en|es|er)?|ans|(?:l['’]|un |\d )an|ann[ée]es?|ann[oi]|años?|anos?|jaar|jaren)(?!\p{L})/iu;
const SHORT_LAST = /(?<!\d)\d\d(?=\s*(?:[?!.…]|$))/u;
const LIKE = /(?<!\p{L})(?:like|as|than|wie|als|comme|come|como|que|zoals)(?: (?:in|en|no|el))?\s*$/iu, ANOTHER_CLAUSE = /(?<!\p{L})(?:(?:and|but|so|und|aber|et|mais|donc|y|pero|e|ma|mas|maar|en(?= op))(?: (?:on|am|le|el|il|op|em|a|no dia)(?: the)?)?|(?:for|für|pour|para|per|voor|to|by|until|bis|auf|tot|naar)(?: (?:the|den|dem|le|el|il|o|de))?)\s*$/iu;
const OF_A_THING = /(?<!\p{L})(?:from|of|for|about|since|until|till|by|vom|von|aus|seit|für|über|zum|bis|de|du|del|della|dello|dal|dallo|(?<!(?<!\p{L})(?:i|we|you|they|people|to) )do|da|van|uit|sinds|voor|over|tot|pour|sur|para|sobre|por|per|su|depuis|desde|até|hasta|(?:dell|dall|d)['’])(?: (?:the|dem|das|el|il|la|le|o|het))?\s*$/iu;
const WHICH = /(?<=\p{L}\P{L}+)(?<!est-ce |(?<!\p{L})o )(?:that|which|who|whom|que|qu['’]|qui|dont|che|(?:die|dat)(?= (?:ik|we|wij|je|jij|hij|ze|zij|het|er|jullie) ))(?: ?\p{L}+){1,4}\s*$|(?<!\p{L})(?:the|an?|my|our|your|his|her|their) (?:\p{L}+ ){1,2}(?:i|we|you|he|she|they) \p{L}+\s*$/iu;
const NO_VERB = /^(?: (?:in|at|from|with|by|near|during|to|chez|avec|dans|à|au|aux|en|con|a|al|nel|nella|nello|da|dal|bij|met|van|aan|em|no|na|com|ao|à)(?: [\p{L}'’]+){1,3})?(?: (?:on|le|el|il|op|em|a|no dia|dia)(?: the)?)? *$/iu, IN_GERMAN = /jahr/iu;
const A_CLAUSE_ON = /^\P{L}*(?:\p{L}+\P{L}+){3,}(?<!est-ce |(?<!\p{L})o )(?:that|which|who|que|qui|dont|che|die|dat|when|because|before|after|since|until)(?!\p{L})/iu;
const TODAY_BEHIND = new RegExp(`${YEARS_AGO} $`, "iu"), TODAY_BEFORE = new RegExp(`^,? ${YEARS_AGO}(?!\\p{L})`, "iu");
const numberOf = (many: string): number | undefined => (/^\d/.test(many) ? +many : HOW_MANY.find(([, names]) => names.test(many))?.[0]);
const saidBehind = (its: RegExp, behind: string): RegExpExecArray | undefined => {
  const m = its.exec(behind);
  return m === null || m[0] === "" || (behind.startsWith(",") && m.groups?.["y"] === undefined && m.groups?.["short"] === undefined && !/^\s*(?:[?!.…]|$)/u.test(behind.slice(m[0].length))) ? undefined : m;
};
const CLAUSE = 120;
function yearMeant(g: Record<string, string | undefined>, y: number): number | undefined {
  const short = g["short"] ?? g["last"], many = g["n"] ?? g["m"], ago = many === undefined ? undefined : numberOf(many);
  if (short !== undefined) return 2000 + +short <= y + 2 && 2000 + +short > y - 30 ? 2000 + +short : undefined;
  const far = g["k"] === undefined ? undefined : numberOf(g["k"]);
  return g["y"] !== undefined ? +g["y"] : far !== undefined && far <= 100 ? y + far : g["after"] !== undefined ? y + 2 : g["two"] !== undefined ? y - 2 : g["one"] !== undefined || g["before"] !== undefined ? y - 1 : g["none"] !== undefined || g["now"] !== undefined ? y : g["next"] !== undefined ? y + 1 : ago !== undefined && ago <= 100 ? y - ago : undefined;
}
function inYearSaid(query: string, d: Day, now: number, written: number | undefined, ofYears: boolean): Day {
  const before = query.slice(Math.max(0, d.at - LABEL), d.at), behind = query.slice(d.end, d.end + LABEL), y = new Date(now * 86_400_000).getUTCFullYear();
  if (d.passing === true && d.spans.length === 1 && d.spans[0]!.from === now) {
    const g = TODAY_BEHIND.exec(before)?.groups ?? saidBehind(TODAY_BEFORE, behind)?.groups, many = g === undefined ? undefined : numberOf((g["n"] ?? g["m"])!);
    return many === undefined || many > 100 ? d : { ...d, spans: [inYearOf(y - many, { from: ofYear(now), to: ofYear(now), year: false })] };
  }
  if (d.spans.some((s) => s.year)) return d;
  const of = (year: number): Day => ({ ...d, spans: d.spans.map((s) => inYearOf(year, s)) });
  for (const its of ofYears ? [YEAR_BEHIND, SAID_BEHIND] : [YEAR_BEHIND]) {
    const m = saidBehind(its, behind), year = m === undefined ? undefined : yearMeant(m.groups!, y);
    if (m !== undefined && year !== undefined) return { ...of(year), end: d.end + m[0].length };
    if (m?.groups!["was"] !== undefined) return lastOf(d, now);
  }
  if (!ofYears) return d;
  if (OF_ITS_ENTRY.test(before)) return of(y - 1);
  const lead = query.slice(Math.max(0, d.at - CLAUSE), d.at), clause = lead.slice(lead.search(/[^.!?:;…\n]*$/u)), m = [...clause.matchAll(SAID_BEFORE)].at(-1);
  const plain = written === undefined ? d : of(written);
  if (m === undefined) return plain;
  const above = clause.slice(0, m.index).trim(), between = clause.slice(m.index + m[0].length), year = yearMeant(m.groups!, y);
  const apart = between.includes(",") && !(above === "" && between.lastIndexOf(",") === 0) && !(!above.includes(",") && /^[^,]*, (?:\p{L}{1,3} ){0,2}$/u.test(between) && /^\s*(?:[?!.…]|$)/u.test(behind));
  const ofThing = above === "" ? A_CLAUSE_ON.test(between) : OF_A_THING.test(above) || WHICH.test(above) || !(NO_VERB.test(between) || apart || IN_GERMAN.test(m[0]) || between.startsWith(","));
  return year === undefined || LIKE.test(above) || ANOTHER_CLAUSE.test(between) || apart || ofThing ? plain : of(year);
}
const NEXT_TO = 8;
export const dayless = (query: string): string => [...daysAsked(query)].sort((a, b) => b.at - a.at).reduce((out, d) => `${out.slice(0, d.at)} ${out.slice(d.end)}`, query);

export const asksHeld = (asked: readonly Day[]): boolean => asked.length > 0 && asked.every(({ held }) => held === true);

export const onlyDays = (query: string): boolean => daysAsked(query).length > 0 && asksOfIt(dayless(query));

const ON_IT = new RegExp(`(?<!\\p{L})(?:on|am|op|em|le|el|il|dia|día) (?:the )?(?:${WEEKDAYS}|mar\\.?,?\\s+)?(?:the |den |der |dem )?$`, "iu");
const A_LIMIT = /(?<!\p{L})(?:after|before|since|until|till|by|from|nach|vor|seit|ab|bis|après|avant|depuis|dès|ici|partir|semaine|después|antes|desde|hasta|semana|dopo|prima|entro|settimana|após|depois|até|na|voor|sinds|vanaf|tot|week|woche)(?!\p{L})\P{L}*(?:\p{L}+\P{L}+){0,3}$/iu;
export function asksFor(query: string, d: Day): boolean {
  const before = query.slice(Math.max(0, d.at - 40), d.at);
  return d.spans.every((s) => longOf(s) === 1 && (d.spans.length === 1 || !s.year)) && ON_IT.test(before) && !A_LIMIT.test(before);
}

const SINCE = /(?<!\p{L})(?:since|after|seit|ab|nach|depuis|dès|à partir du?|après|desde|a partir del?|después del?|dopo|dal|a partire dal?|depois d[ea]|sinds|vanaf)(?: (?:the|dem|den|le|el|il|o|last|letzte[nm]|vorige[nm]?))?\s*$/iu;
const NA = /(?<!\p{L})na (?:afgelopen |de )?(?:(?:maan|dins|woens|donder|vrij|zater|zon)dag|\d{1,2} (?:januari|februari|maart|april|mei|juni|juli|augustus|september|oktober|november|december))/iu;
const FROM = /(?<!\p{L})(?:from|von|vom|du|de|da|van)\s*$/iu, GOES_ON = /^\s*(?:on(?:wards?)?|to|till|until|through|bis|an|au|jusqu['’]\p{L}+|al?|hasta|fino|até|tot|af)(?!\p{L})/iu;
export function beginsWith(query: string, d: Day): boolean {
  const before = query.slice(Math.max(0, d.at - 40), d.at);
  return SINCE.test(before) || NA.test(query.slice(Math.max(0, d.at - 14), d.end)) || (FROM.test(before) && GOES_ON.test(query.slice(d.end, d.end + 12)));
}

const BESIDE = 3;
export const isBeside = (asked: Day, own: Day): boolean =>
  own.spans.some((s) => longOf(s) > 1 && longOf(s) < RING - 2 * BESIDE && asked.spans.some((x) => meet(x, { ...s, from: s.year ? s.from - BESIDE : (s.from - BESIDE + RING) % RING, to: s.year ? s.to + BESIDE : (s.to + BESIDE) % RING })));

export const isDay = (a: Day, b: Day): boolean => a.spans.some((x) => b.spans.some((y) => meet(x, y) && !isToCome(a, y)));
const isToCome = (asked: Day, s: Span): boolean => asked.past === true && s.year && s.from > today();

function nearestTo(s: Span, today: number, past = false): readonly Span[] {
  if (s.year) return [s];
  const now = new Date(today * 86_400_000).getUTCFullYear(), inThe = (y: number): readonly Span[] => [inYearOf(y, s)].filter(({ year }) => year);
  if (past) return [now, now - 1].flatMap(inThe).filter(({ from }) => from <= today).slice(0, 1);
  const far = (one: Span): number => Math.abs(one.from - today), [near = { from: s.from, to: s.from + longOf(s) - 1, year: true }, next] = [now - 1, now, now + 1].flatMap(inThe).sort((a, b) => far(a) - far(b));
  return next !== undefined && far(next) < 2 * far(near) ? [near, next] : [near];
}
const lastOf = (d: Day, now: number): Day => ({ ...d, spans: d.spans.flatMap((s) => nearestTo(s, now, true)) });
export const nearest = (asked: readonly Day[], now: number = today()): readonly Day[] => asked.map((d) => ({ ...d, spans: [...(d.was === true ? lastOf(d, now).spans : []), ...d.spans.flatMap((s) => nearestTo(s, now, d.past))] }));
export function meantBy(asked: readonly Day[], known: readonly Day[], now: number = today()): readonly Day[] {
  const near = asked.map((d) => ({ ...d, spans: d.spans.flatMap((s) => nearestTo(s, now, d.past)) }));
  return asked.map((d, i) => {
    const its = [...(d.was === true ? [lastOf(d, now)] : []), near[i]!].filter((its) => known.some((one) => isDay(its, { ...one, spans: one.spans.flatMap((s) => (s.year ? [s] : d.held === true ? nearestTo(s, now) : [])) })));
    return its.length === 0 ? inKnownYear(d, known, now) : { ...its[0]!, spans: its.flatMap(({ spans }) => spans) };
  });
}
function inKnownYear(d: Day, known: readonly Day[], now: number): Day {
  if (d.spans.some((s) => s.year)) return d;
  const [best] = known.flatMap(({ spans }) => spans.filter((s) => s.year && !isToCome(d, s) && d.spans.some((x) => meet(x, s)))).sort((a, b) => Math.abs(a.from - now) - Math.abs(b.from - now));
  return best === undefined ? d : { ...d, spans: d.spans.map((x) => inYearOf(new Date(best.from * 86_400_000).getUTCFullYear(), x)) };
}
function inYearOf(y: number, s: Span): Span {
  if (s.year) return s;
  const [first, last] = [s.from, s.to].map((n) => new Date(Date.UTC(2024, 0, 1) + n * 86_400_000)) as [Date, Date], its = dayOf(y, first.getUTCMonth() + 1, first.getUTCDate()), end = s.to < s.from ? y + 1 : y, month = last.getUTCMonth();
  return its === undefined ? s : { from: its.from, to: Math.min(Date.UTC(end, month, last.getUTCDate()), Date.UTC(end, month + 1, 0)) / 86_400_000, year: true };
}

export const isAhead = (text: string, now: number = today()): boolean => {
  const all = nearest(daysIn(text), now);
  return all.length > 0 && all.every(({ spans }) => spans.every((s) => s.from > now + 1));
};

const THE_DAY = 8;
export const OTHER_YEAR = 4;
export function dayPoints(asked: readonly Day[], own: readonly Day[], all: readonly Day[] = asked): number {
  const its = own.some((d) => d.other === true) ? own.filter((d) => d.other !== true) : own, near = shortest(asked, its), far = near !== undefined ? undefined : shortest(all, own);
  return near !== undefined ? Math.max(0, THE_DAY - Math.log2(near)) + (isWhole(asked, its) ? MORE : 0) + closeTo(asked, its) - (isAheadOf(asked, its) ? TO_COME : 0) : far !== undefined ? Math.max(0, THE_DAY - OTHER_YEAR - Math.log2(far)) + (isWhole(all, own) ? MORE : 0) : 0;
}
const TO_COME = 0.5;
const isAheadOf = (asked: readonly Day[], own: readonly Day[], now = today()): boolean => asked.some(({ was }) => was === true) && own.every(({ spans }) => spans.every((s) => s.year && s.from > now));
const A_MONTHS_DAYS = 28, MORE = 1;
const closeTo = (asked: readonly Day[], own: readonly Day[]): number => Math.max(0, ...asked.flatMap(({ mid, spans }) => (mid === undefined ? [] : spans.flatMap((x) => own.flatMap((d) => (d.aside === true ? [] : d.spans.filter((s) => meet(x, s)).map((s) => 1 - farFrom(mid, s) / ((x.to - x.from) / 2 + 1))))))));
function farFrom(n: number, s: Span): number {
  if (s.year) return Math.max(0, s.from - n, n - s.to);
  const day = ofYear(n), apart = (m: number): number => { const d = (((m - day) % RING) + RING) % RING; return Math.min(d, RING - d); };
  return holds(s, day) ? 0 : Math.min(apart(s.from), apart(s.to));
}
const isWhole = (asked: readonly Day[], own: readonly Day[]): boolean => asked.some((q) => q.held === true && q.spans.some((x) => longOf(x) >= A_MONTHS_DAYS && own.some((d) => d.whole === true && d.spans.some((s) => meet(x, s) && !isToCome(q, s)))));
const ASIDE = 6, ASIDE_WAS = 12;
function shortest(asked: readonly Day[], own: readonly Day[]): number | undefined {
  const long = own.flatMap(({ spans, aside }) => spans.flatMap((s) => asked.flatMap((q) => q.spans.filter((x) => meet(x, s) && !isToCome(q, s)).map((x) => (q.held === true ? Math.max(1, longOf(s) / longOf(x)) * (aside !== true ? 1 : q.past === true ? ASIDE_WAS : ASIDE) : longOf(s))))));
  return long.length > 0 ? Math.min(...long) : undefined;
}

const GOOD = 3, KEPT = 10;
export const withDay = (score: number, points: number, held = false): number => (points > 0 && held ? Math.max(score, Math.min(GOOD, points / 2) + Math.max(0, points - THE_DAY) + score / 100) : points > 0 ? Math.max(score, Math.min(score + points, Math.min(GOOD, points / 2) + score / 100), points - KEPT) : score);

const LEAD = new RegExp(`^[^\\p{L}\\p{N}]*(?:(?<=\\[)x\\][^\\p{L}\\p{N}]*)?(?:(?:on|am|le|el|il|op|den|the) )?(?:${WEEKDAYS})?(?:the |den |dem |le |el |il )?`, "iu");
function leading(text: string, of: "label" | "query" | "entry" = "label", order?: Order): Day | undefined {
  const lead = LEAD.exec(text)![0].length, day = beginning(text, lead, of, order);
  if (day !== undefined) return day;
  const more = NOT_A_DAY.exec(text.slice(lead, lead + 12))?.[0].length;
  return more === undefined ? undefined : beginning(text, lead + more + LEAD.exec(text.slice(lead + more))![0].length, of, order);
}
const NOT_A_DAY = /^(?:mar\.?,? |\d{1,3}[.)] +)/i, BEHIND = new RegExp(`^\\s*(?:[^\\s\\p{L}\\p{N}]|$|${WEEKDAYS})`, "iu");
type Order = "day first" | "month first" | "either";
const TWO_NUMBERS = new RegExp(`^[^\\p{L}\\p{N}\\n\\r\\u2028\\u2029]{0,20}(?:(?<=\\[)[xX]\\][^\\p{L}\\p{N}\\n\\r\\u2028\\u2029]{0,5})?(?:(?:${WEEKDAYS.slice(0, -"\\s+".length)}|mar\\.?,?)[ \\t]+)?(\\d{1,2})([/-])(\\d{1,2})(?![\\d/-])`, "gimu");
const isShare = (its: readonly RegExpMatchArray[]): boolean => !its.some((m) => m[1]!.startsWith("0") || m[3]!.startsWith("0")) && its.every((m) => +m[1]! <= +m[3]!) && (its.every((m) => +m[3]! <= 12) || its.every((m) => m[3] === its[0]![3]));
const LINES = 4, LONGEST_TOP = 2_000, ONLY_HEADINGS = /^(?:[ \t]*(?:#[^\r\n]*)?(?:\r?\n|$))*$/;
const isMark = (m: RegExpMatchArray): boolean => /^[1-9]/.test(m[1]!) && +m[1]! < +m[3]! && /^(?:[2-68]|10)$/.test(m[3]!);
const bothRise = (its: readonly (readonly [number, number])[]): boolean => [1, -1].some((sign) => its.every(([a, b], i) => i === 0 || ((a - its[i - 1]![0]) * sign > 0 && (b - its[i - 1]![1]) * sign > 0)));
function orderIn(text: string, start: number, name: string): Order | undefined {
  const pairs = [...text.matchAll(TWO_NUMBERS)], its = pairs.map((m) => [+m[1]!, +m[3]!] as const);
  if (its.length < LINES) {
    const before = text.slice(start, pairs[0]?.index), page = yearInName(nameOf(name)), about = page?.about;
    if (its.length === 0 || !pairs.every((m) => m[2] === "/") || before.length > LONGEST_TOP || !ONLY_HEADINGS.test(before) || daysIn(before).length > 0 || page === undefined || (daysIn(nameOf(name)).length > 0 && pairs.some(isMark))) return undefined;
    const onPage = (month: number, day: number): boolean => { const s = dayOf(undefined, month, day); return s !== undefined && about !== undefined && inLikely([s], page).likely!.some((l) => farFromPage(l, about) <= NEAR_A_PAGE); };
    const early = (month: number, day: number): boolean => { const s = dayOf(undefined, month, day); return s !== undefined && s.from < SOON; };
    if (about !== undefined ? !its.every(([a, b]) => onPage(a, b) || onPage(b, a)) : pairs.some(isMark) || !its.every(([a, b]) => early(a, b) || early(b, a))) return undefined;
    const [day, month] = [its.some(([a]) => a > 12), its.some(([, b]) => b > 12)];
    return day && month ? undefined : day ? "day first" : month ? "month first" : "either";
  }
  if (isShare(pairs) || (bothRise(its) && pairs.every((m) => m[2] === "-")) || (pairs.some((m) => m[2] === "-") && !its.some(([a, b]) => Math.max(a, b) > 12))) return undefined;
  let best: Order | undefined, nearest = Infinity, fewest = Infinity;
  const isTurn = (s: number): boolean => Math.abs(s) >= RING - 100, both = its.every(([a, b]) => Math.max(a, b) <= 12);
  for (const order of ["day first", "month first"] as const) {
    const days = its.flatMap(([a, b]) => (order === "day first" ? dayOf(undefined, b, a) : dayOf(undefined, a, b))?.from ?? []);
    if (days.length < LINES || its.length - days.length > (its.length < 2 * LINES ? 0 : Math.max(1, Math.floor(its.length / 10)))) continue;
    const steps = days.slice(1).map((d, i) => d - days[i]!), few = Math.floor(steps.length / 10), against = (sign: number): number => steps.filter((s) => (isTurn(s) ? both && s * sign > 0 : s * sign < 0)).length, all = steps.reduce((sum, s) => sum + (isTurn(s) ? 0 : Math.abs(s)), 0);
    if (days.some((d) => d !== days[0]) && Math.min(against(1), against(-1)) <= few && (its.length - days.length < fewest || (its.length - days.length === fewest && all < nearest))) [best, nearest, fewest] = [order, all, its.length - days.length];
  }
  return best;
}
function beginning(text: string, lead: number, of: "label" | "query" | "entry", order?: Order): Day | undefined {
  const rest = text.slice(lead, lead + 60);
  if (!/^(?:\d|\p{L}+\.? \d)/u.test(rest)) return undefined;
  const iso = /^(\d{4})-(\d\d)-(\d\d)(?=[T:]|\s+\d\d:|\s*$)/.exec(rest), day = iso === null ? undefined : dayOf(+iso[1]!, +iso[2]!, +iso[3]!);
  if (day !== undefined) return { at: lead, end: lead + 10, spans: [day] };
  const two = /^(\d{1,2})([/-])(\d{1,2})(?![\d/-])/.exec(rest);
  if (two !== null && order !== undefined && order !== "either") {
    const its = order === "day first" ? dayOf(undefined, +two[3]!, +two[1]!) : dayOf(undefined, +two[1]!, +two[3]!);
    return its === undefined ? undefined : { at: lead, end: lead + two[0].length, spans: [its] };
  }
  const word = two !== null ? (two[2] === "/" ? "on " : of === "entry" && +two[1]! > 12 ? "op " : "") : /^\d{1,2}\.\d{1,2}\.(?!\d)/.test(rest) ? "am " : "", [first] = daysIn(word + rest);
  if (first === undefined || first.at > word.length) return undefined;
  const end = first.end - word.length;
  return two !== null && end === two[0].length && !(of === "query" && Math.max(+two[1]!, +two[3]!) > 12 && two[0] !== "24/7") && order !== "either" && !BEHIND.test(rest.slice(end)) ? undefined : { at: lead, end: lead + end, spans: first.spans };
}
const JOINED = "\\s*(?:,|&|\\+|/|[-\u2013\u2014]|and|und|et|y|e|en|or|oder|ou|o|to|bis(?: zum)?|a|al|au|até|hasta|t/m|tot en met|tot|till|until|through)?\\s*";
const UNREAD_BEFORE = new RegExp(`(?<![\\p{L}\\p{N}.,:])\\d{1,2}(?:st|nd|rd|th|er|\\.|°|º)?${JOINED}$`, "iu"), UNREAD_AFTER = new RegExp(`^(?:${JOINED}\\d{1,2}(?:st|nd|rd|th|\\.(?!\\d))?(?![\\p{L}\\p{N}:.,])|\\s+(?:de |di |of )?(?:${MONTH})${END})`, "iu");
const isPart = (text: string, { at, end }: Day): boolean => UNREAD_BEFORE.test(text.slice(Math.max(0, at - 16), at)) || UNREAD_AFTER.test(text.slice(end, end + 24));
const OF_A_MONTH = new RegExp(`^[^\\p{L}\\p{N}]*(?:(?:month|monat|mois|mese|mes|mês|maand)[-_ ])?(?:(?<y1>20\\d\\d)[-_./ ]?(?<m1>0[1-9]|1[0-2])|(?<m2>0[1-9]|1[0-2])[-_./ ](?<y2>20\\d\\d)|(?<n>${NAMED_MONTHS})(?:,?[-_ ](?:de |del |di )?(?<y3>(?:19|20)\\d\\d)|(?=[^\\p{L}\\p{N}]*(?:$|[:|\\n]))))(?![\\p{L}\\p{N}]|[-_./]\\d)`, "iu");
function monthly(text: string, line = false): readonly Day[] {
  const m = OF_A_MONTH.exec(text.slice(0, LINE_HEAD)), g = m?.groups;
  if (m === null || g === undefined) return [];
  const year = g["y1"] ?? g["y2"] ?? g["y3"];
  if (year === undefined && !line && PERSON.test(g["n"]!)) return [];
  const its = aMonth(year === undefined ? undefined : +year, g["n"] !== undefined ? MONTH_OF.get(g["n"].toLowerCase())! : +(g["m1"] ?? g["m2"]!));
  return its === undefined ? [] : [{ at: 0, end: m[0].length, spans: [its], whole: true }];
}
const IN_FIGURES = /(?<![\p{L}\p{N}]|\d[-_./])(20\d\d)[-_./](0[1-9]|1[0-2])(?![\p{N}]|[-_./]\d)/gu;
const REVIEW = word("review|summary|recap|retro|retrospective|highlights|rückblick|monatsrückblick|zusammenfassung|bilan|résumé|récap|récapitulatif|riepilogo|riassunto|bilancio|resumen|balance|repaso|resumo|balanço|terugblik|overzicht|samenvatting"), RECORD = word(RECORDS);
const leadsTo = (text: string): boolean => saysLittle(text.replace(REVIEW, " ").replace(RECORD, " ").replace(A_MONTH, " ").replace(BY_ITSELF, " ").replace(IN_FIGURES, " "));
const monthIn = (m: RegExpMatchArray): Span | undefined => aMonth(m.groups!["y"] === undefined ? undefined : +m.groups!["y"]!, MONTH_OF.get(m.groups!["n"]!.toLowerCase())!);
function monthsNamed(text: string, of: "name" | "label" | "anywhere"): readonly Day[] {
  const said = [...[...text.matchAll(BY_ITSELF)], ...text.matchAll(A_MONTH)].map((m) => ({ m, month: monthIn(m), year: m.groups!["y"] !== undefined, n: m.groups!["n"]! as string | undefined }));
  const months = [...said, ...[...text.matchAll(IN_FIGURES)].map((m) => ({ m, month: aMonth(+m[1]!, +m[2]!), year: true, n: undefined }))].slice(0, MENTIONS).flatMap(({ m, month, year, n }): Day[] => {
    const at = m.index, end = at + m[0].length, next = /^[^\p{L}\p{N}]{0,3}\p{L}+/u.exec(text.slice(end, end + 24))?.[0] ?? "", head = of === "name" ? text : text.slice(0, end) + (leadsTo(next) ? next : ""), title = text.slice(0, at).indexOf(": ") + 1, alone = leadsTo(head), own = alone ? head : head.slice(title);
    const kept = own.replace(REVIEW, " "), whole = (of === "name" || at < LINE_HEAD) && leadsTo(own) && kept.replace(RECORD, " ") !== own, called = whole && kept !== own, little = whole || (alone && (of === "name" || at < LINE_HEAD));
    if (month === undefined || !(year || of === "anywhere" || (little && (called ? of === "name" || !/^(?:may|march)$/.test(n!) : isMonth(n!, undefined) && (of !== "name" || !PERSON.test(n!)))))) return [];
    return [{ at, end, spans: [month], ...(whole ? { whole: true as const } : {}), ...(called ? { back: true as const } : {}), ...(of === "label" && !little ? { aside: true as const } : {}) }];
  });
  const days = months.length > 0 ? daysIn(text) : [];
  return months.filter((m) => !days.some((d) => d.at < m.end && m.at < d.end));
}
export function monthsOf(cellId: string, label: string, all = false): readonly Day[] {
  const behind = label.indexOf(": "), name = cellId.slice(cellId.lastIndexOf(":") + 1), words = name.replace(/[-_]/g, (sign, at: number) => (/\d/.test(name[at - 1] ?? "") && /\d/.test(name[at + 1] ?? "") ? sign : " "));
  return [...monthly(name), ...monthly(label), ...(behind > 0 ? monthly(label.slice(behind + 2)) : []), ...monthsNamed(words, "name"), ...monthsNamed(label, all ? "anywhere" : "label")];
}
const SOON = 60;
export function timesOf(asked: readonly Day[], cellId: string, label: string, yearly?: ReadonlySet<string>): readonly Day[] {
  if (!asksHeld(asked)) return daysOf(cellId, label, yearly);
  const now = today(), past = asked.some((q) => q.past === true), first = leading(label), behind = label.indexOf(": ") + 1;
  const said = inYearOfName(cellId, label, daysIn(label), yearly).flatMap((d) => {
    const head = label.slice(0, d.at);
    if (d.at < LINE_HEAD && leadsTo(head)) return [d];
    if (past && nearest([d], now)[0]!.spans.every((s) => s.from > now && s.from <= now + SOON)) return [];
    return [d.at < LINE_HEAD && behind > 0 && d.at > behind && leadsTo(head.slice(behind)) ? d : { ...d, aside: true as const }];
  });
  const ahead = !past && nearest(asked, now).every(({ spans }) => spans.every((s) => s.from > now));
  return [...daysIn(cellId.slice(cellId.lastIndexOf(":") + 1)), ...said, ...(first === undefined ? [] : inYearOfName(cellId, label, [first], yearly)), ...monthsOf(cellId, label).filter((d) => !(ahead && d.back === true && d.spans.every((s) => !s.year)))];
}
export const speaksOf = (asked: readonly Day[], cellId: string, text: string): boolean => [...daysIn(text), ...monthsOf(cellId, text, true)].some((d) => asked.some((q) => isDay(q, d)));
const SHORT_MONTH = new RegExp(`^[^\\p{L}\\p{N}]*(?<n>${[...MONTH_OF.keys()].filter((name) => name.length <= 4).join("|")})(?:\\.?,?[-_ ](?<y>(?:19|20)\\d\\d)[^\\p{L}\\p{N}]*$|\\.?[^\\p{L}\\p{N}]*$)`, "iu"), SURE_SHORT = /^(?:feb|apr|jun|jul|aug|sept?|oct|okt|nov|dec|dez|déc|avr|févr|juil|janv)$/i;
function shortMonth(line: string, heading: boolean): readonly Day[] {
  const m = SHORT_MONTH.exec(line), y = m?.groups!["y"], its = m === null || (y === undefined && !(heading && SURE_SHORT.test(m.groups!["n"]!))) ? undefined : aMonth(y === undefined ? undefined : +y, MONTH_OF.get(m.groups!["n"]!.toLowerCase())!);
  return its === undefined ? [] : [{ at: 0, end: line.length, spans: [its], whole: true }];
}
const MOST_MONTHS = 2_400;
const bareOf = (text: string, from: number, to: number): boolean => !/[\p{L}\p{N}]/u.test(text.slice(from, Math.min(to, from + 200))) && to - from <= 200;
export function monthsIn(text: string, start = 0, name = "", now: number = today()): readonly Entry[] {
  const out: (Entry & { to: number })[] = [], tops: (Above | undefined)[] = [], yearAt = yearsAbove(name, yearOf({ from: now, to: now, year: true }));
  let rank = -1;
  for (let at = start; at < text.length && out.length < MOST_MONTHS; ) {
    const next = text.indexOf("\n", at), end = next < 0 ? text.length : next, line = end - at <= LINE_HEAD ? text.slice(at, end) : "", of = HEADING.exec(text.slice(at, Math.min(end, at + LINE_HEAD)))?.[1]!.length ?? 0, [its = shortMonth(line, of > 0)[0]] = line === "" ? [] : monthly(line, !(of === 1 && out.length === 0 && bareOf(text, start, at)));
    const alone = its !== undefined && !/[\p{L}\p{N}]/u.test(line.slice(its.end));
    if (rank >= 0 && (alone || (of > 0 && (rank === 0 || of <= rank)))) {
      out.at(-1)!.to = at;
      rank = -1;
    }
    const year = yearAt(line, of, its !== undefined, at);
    if (alone) {
      out.push({ at, end: at + its.end, spans: its.spans, ...inLikely(its.spans, year), whole: true, to: text.length });
      tops.push(year);
      rank = of;
    }
    at = end + 1;
  }
  noReading(out, tops, now);
  return afterTheTurn(out, tops).filter((e) => { const its = text.slice(e.end, Math.min(e.to, e.end + 1_000)); return TOLD.test(its) || OF_FIGURES.test(its); });
}
const nameOf = (cellId: string): string => cellId.slice(cellId.lastIndexOf(":") + 1);
export function daysOf(cellId: string, label: string, yearly?: ReadonlySet<string>): readonly Day[] {
  const first = leading(label);
  return [...daysIn(nameOf(cellId)), ...inYearOfName(cellId, label, [...daysIn(label), ...(first === undefined ? [] : [first])], yearly)];
}
const A_YEAR = /(?<!\d)(?:199\d|20\d\d)(?!\d)/g;
export const namesYear = (cellId: string): boolean => nameOf(cellId).search(A_YEAR) >= 0;
interface Volume {
  readonly of: string;
  readonly year?: number;
  readonly about?: number;
}
function volumeOf(cellId: string): Volume {
  const name = nameOf(cellId).toLowerCase(), years = new Set(name.match(A_YEAR)), year = years.size === 1 ? +[...years][0]! : undefined, about = year === undefined ? undefined : yearInName(name)?.about;
  const rest = name.replace(A_YEAR, " "), of = about === undefined ? rest : rest.replace(MONTH_NAMES, " ").replace(/(?<!\d)\d\d?(?!\d)/g, " ");
  return { of: of.replace(/[^\p{L}\p{N}]+/gu, " ").trim(), ...(year === undefined ? {} : { year }), ...(about === undefined ? {} : { about }) };
}
function canHold(v: Volume, all: readonly Volume[], at: number, now: number): boolean {
  if (v.year === undefined) return true;
  if (v.about !== undefined) return Math.abs(at - v.about) <= NEAR_A_PAGE;
  const y = new Date(at * 86_400_000).getUTCFullYear();
  return v.year === y || (v.year < y ? !all.some((o) => o.year === undefined || (o.about === undefined && o.year > v.year! && o.year <= y)) : v.year === y + 1 && at <= now + 1 && (v.year > new Date(now * 86_400_000).getUTCFullYear() || (now - at < SOON && ofYear(at) > RING - SOON)));
}
export function yearlyOf(cellIds: Iterable<string>, meant: readonly Day[], question = "", now: number = today()): ReadonlySet<string> {
  if (meant.some((q) => q.unsure === true)) return new Set();
  const by = new Map<string, Map<string, Volume>>(), out = new Set<string>(), named = new Set((question.match(A_YEAR) ?? []).map<number | undefined>(Number));
  for (const id of cellIds) {
    const v = volumeOf(id), all = by.get(v.of);
    if (all === undefined) by.set(v.of, new Map([[id, v]]));
    else all.set(id, v);
  }
  for (const its of by.values()) {
    const all = [...its.values()];
    if (its.size < 2 || !(all[0]!.of === "" || all[0]!.of.search(RECORD) >= 0 || A_DIARY.test(all[0]!.of))) continue;
    for (const [id, v] of its) if (!named.has(v.year) && !meant.some((q) => q.spans.some((s) => !s.year || canHold(v, all, s.from, now)))) out.add(id);
  }
  return out;
}
function ofOneDiary(a: string, b: string): boolean {
  const [x, y] = [a, b].map((id) => (daysIn(nameOf(id)).some((d) => d.spans.some((s) => s.year && s.from === s.to)) ? undefined : volumeOf(id).of)), isOne = (of: string | undefined): boolean => of === undefined || of === "" || of.search(RECORD) >= 0 || A_DIARY.test(of);
  return isOne(x) && isOne(y) && (x === y || !x || !y);
}
export const isPageOf = (asked: readonly Day[], cellId: string): boolean => daysIn(nameOf(cellId)).some((d) => asked.some((q) => isDay(q, d)));
export function onOf(asked: readonly Day[], cellId: string, days: readonly Day[]): number | undefined {
  const its = days.filter((d) => d.aside !== true && asked.some((q) => isDay(q, d))), year = yearInName(nameOf(cellId));
  return its.flatMap(({ spans }) => [...spans, ...(year === undefined || spans.some((s) => s.year) ? [] : inLikely(spans, year).likely ?? [])].filter((s) => s.year))[0]?.from;
}
export const isOlder = (asked: readonly Day[], on: number | undefined, now: number = today()): boolean => on !== undefined && Math.abs(on - now) > RING && asked.length > 0 && !asked.some((d) => d.spans.some((s) => s.year));
const A_YEAR_APART = 180;
export function nearestAmong(question: string, order: readonly string[], on: ReadonlyMap<string, number>, now: number = today()): string[] {
  const its = nearestPlace(question, order, on, now);
  if (its === undefined || order.indexOf(its.near) <= its.to) return [...order];
  const out = order.filter((id) => id !== its.near);
  out.splice(its.to, 0, its.near);
  return out;
}
export function nearestPlace(question: string, order: readonly string[], on: ReadonlyMap<string, number>, now: number = today()): { readonly near: string; readonly to: number } | undefined {
  const days = daysAsked(question, now), its = order.filter((id) => on.has(id));
  if (its.length < 2 || days.length === 0 || days.some((d) => d.spans.some((s) => s.year))) return undefined;
  const far = (id: string): number => Math.abs(on.get(id)! - now), near = its.reduce((best, id) => (far(id) < far(best) ? id : best));
  const older = order.findIndex((id) => on.has(id) && Math.abs(on.get(id)! - on.get(near)!) > A_YEAR_APART && ofOneDiary(id, near));
  return older < 0 || order.indexOf(near) < older ? undefined : { near, to: older };
}
function inYearOfName(cellId: string, label: string, days: readonly Day[], yearly?: ReadonlySet<string>): readonly Day[] {
  const of = days.length === 0 || yearly?.has(cellId) !== true ? undefined : yearInName(nameOf(cellId)) ?? yearAbove(label.slice(0, Math.max(0, label.slice(0, LINE_HEAD).indexOf(": "))));
  return of === undefined ? days : days.flatMap((d) => { const { likely } = inLikely(d.spans, of); return likely === undefined ? [d] : [{ ...d, spans: likely }, { ...d, other: true as const }]; });
}

export interface Entry extends Day {
  readonly to: number;
  readonly likely?: readonly Span[];
  readonly ordered?: true;
  readonly numbered?: true;
  readonly under?: string;
  readonly matter?: string;
  readonly called?: string;
  readonly label?: string;
  readonly lines?: readonly string[];
  readonly maybe?: string;
  readonly planned?: true;
  readonly turn?: number;
}
export function likeliness(e: Entry, asked: readonly Day[], now: number = today()): 1 | 2 | 3 {
  const day = likelyDay(e), bare = day.spans.every((s) => !s.year);
  if (asked.some((q) => isDay(q, day) && (q.held !== true ? !bare || q.spans.some((s) => s.from !== q.spans[0]!.from) : (!bare && (day.spans.some((s) => s.to >= now) || q.spans.every((s) => s.from <= now)))))) return 3;
  return bare ? 2 : 1;
}
export function rather<E extends Entry>(entries: readonly E[], meant: readonly Day[]): readonly E[] {
  if (entries.length < 2 || !entries.some(({ likely }) => likely !== undefined)) return entries;
  const told = meant.filter((q) => entries.some((e) => isDay(q, likelyDay(e))));
  return told.length === 0 ? entries : entries.filter((e) => e.likely === undefined || meant.some((q) => isDay(q, likelyDay(e))) || !told.some((q) => isDay(q, e)));
}
export const likelyDay = (e: Entry): Day => (e.likely === undefined ? e : { ...e, spans: e.likely });
interface Above {
  readonly year: number;
  readonly about?: number;
  readonly all?: true;
  readonly line?: {
    readonly at: number;
    readonly bare: boolean;
    readonly way: string;
    readonly free: boolean;
    readonly named: boolean;
    readonly first: boolean;
    readonly remark?: true;
    holds?: true;
    apart?: boolean;
    readonly section: number;
    readonly parent: Above | undefined;
  };
  readonly next?: true;
  readonly season?: true;
}
const NEAR_A_PAGE = 45;
const farFromPage = (s: Span, about: number): number => Math.abs((s.from + s.to) / 2 - about);
function inLikely(spans: readonly Span[], above: Above | undefined): { readonly likely?: readonly Span[] } {
  if (above === undefined || spans.every((s) => s.year)) return {};
  const { year, about } = above;
  return { likely: spans.map((s) => (about === undefined ? inYearOf(year, s) : [year, year - 1, year + 1].map((y) => inYearOf(y, s)).filter((own) => own.year).sort((a, b) => farFromPage(a, about) - farFromPage(b, about))[0] ?? s)) };
}
function inOrderOf(order: Order, spans: readonly Span[]): readonly Span[] {
  const [a, b] = spans.map((s) => new Date(s.from * 86_400_000)) as [Date, Date], swapped = a.getUTCDate() === b.getUTCMonth() + 1 && b.getUTCDate() === a.getUTCMonth() + 1;
  return swapped && spans.every((s) => s.year) ? [spans[order === "day first" ? 1 : 0]!] : spans;
}
function meantIn(above: Above | undefined, spans: readonly Span[]): readonly Span[] {
  const { likely } = inLikely(spans, above), about = above?.season === true ? undefined : above?.about;
  if (likely === undefined || about === undefined || spans.length < 2) return spans;
  const far = likely.map((s) => farFromPage(s, about)), least = Math.min(...far);
  return spans.filter((_, i) => far[i] === least);
}
const LINE_HEAD = 60, HEADING = /^(?: {1,3}(?=##))?(#{1,6})(?=\s)/, TOLD = /\p{L}{2,}/u, IN_NUMBERS = /^(?:[:)\s*_–—-]*\d|[|\s]*\d+[.,/:]\d)/u, OF_FIGURES = /^[^\p{L}\p{N}\n]{0,8}\d{1,2}[.:)|* \t]{1,6}\d+[.,/:]\d/mu, WEEKDAY = new RegExp(`(?<!\\p{L})${WEEKDAYS.slice(0, -"\\s+".length)}(?!\\p{L})`, "giu");
const OF_YEAR = /(?<![\p{L}\d.,:/-])((?:19|20)\d\d)(?![\p{L}\d/-]|[.,]\d)/gu, MONTH_NAMES = new RegExp(`(?<!\\p{L})(?:${[...MONTH_OF.keys()].join("|")})(?!\\p{L})`, "giu"), PLAN = word("plan|plans|planned|planning|ahead|geplant|planung|prévue?s?|previst[oaie]|previsto|planificado|gepland|planning");
const ARCHIVE = word("archived?|archives|archiv|archivado|archivo|archivio|arquivo|archief|old|older|former|past|alt|altes|ancien|vecchio|viejo|antigo|oud");
const THE_YEAR = /(?<![\p{L}\p{N}-])(?:jahr|ann[ée]e|anno|a[ñn]o|jaar)(?=\s+(?:19|20)\d\d(?!\d))/giu;
const A_DIARY = new RegExp(`^[^\\n]*(?<!\\p{L})(?:log|logbook|diary|journal|\\p{L}*(?:tagebuch|logbuch|dagboek|logboek)|carnet|diario|diário)(?!\\p{L})[^\\n]*$`, "iu"), DIARY_OF = " log ";
const A_SEASON = /(?<![\p{L}\d.,:/-])((?:19|20)\d\d) ?[/–-] ?((?:(?:19|20)\d\d|1[3-9]|[2-9]\d))(?![\p{L}\d/–-]|[.,]\d)/gu, SEASON = word("seasons?|saison|seizoen|temporada|stagione|época|school ?year|academic year|schuljahr|année scolaire|curso|anno scolastico|ano le[ct]ivo|schooljaar|fiscal year|financial year|geschäftsjahr|fy");
function seasonOf(heading: string): number | undefined {
  if (/^\W*\d{4} ?[–-] ?\d{4}\W*$/.test(heading)) return undefined;
  const all = [...heading.matchAll(A_SEASON)], from = +(all[0]?.[1] ?? NaN);
  return all.length === 1 && all[0]![2]!.padStart(4, String(from + 1).slice(0, 2)) === String(from + 1) ? from + 1 : undefined;
}
function yearAbove(heading: string, dated = heading): Above | undefined {
  const season = seasonOf(heading);
  if (season !== undefined) return saysLittle([A_SEASON, SEASON, REVIEW, RECORD, ARCHIVE, A_TIME, PLAN].reduce((left, said) => left.replace(said, " "), heading.replace(A_DIARY, DIARY_OF))) ? { year: season, about: Date.UTC(season, 0, 1) / 86_400_000, season: true } : undefined;
  const its = new Set(heading.match(OF_YEAR));
  if (its.size !== 1 || isName(heading) || !saysLittle([THE_YEAR, OF_YEAR, REVIEW, RECORD, ARCHIVE, MONTH_NAMES, PLAN].reduce((left, said) => left.replace(said, " "), heading.replace(A_DIARY, DIARY_OF)))) return undefined;
  const year = +[...its][0]!, months = new Set([...heading.matchAll(MONTH_NAMES)].map(([name]) => MONTH_OF.get(name.toLowerCase())!)), figures = [...dated.matchAll(IN_FIGURES)].map((m) => aMonth(+m[1]!, +m[2]!));
  const page = [...[...daysIn(dated), ...monthly(dated)].flatMap(({ spans }) => spans), ...figures, ...(months.size === 1 ? [aMonth(year, [...months][0]!)] : [])].find((s) => s !== undefined && s.year && longOf(s) <= 31);
  return { year, ...(page === undefined ? {} : { about: (page.from + page.to) / 2 }) };
}
const OF_TWO_YEARS = /(?<!\d)(?:19|20)\d\d[-_](?:(?:19|20)\d\d|1[3-9]|[2-9]\d)(?!\d)/;
const yearInName = (name: string): Above | undefined => (OF_TWO_YEARS.test(name) ? undefined : yearAbove(name.replace(/[-_]+/g, " "), name));
function endBy(above: { readonly rank: number }[], rank: number): void {
  while (above.length > 0 && rank <= above.at(-1)!.rank) above.pop();
}
const YEAR_WITH = /^\s*(?:[-*•+]\s+)?[-–—=~*_([]*\s?(?:19|20)\d\d[*_)\]]*(?:\s*[,;:]\s|\s+[(–—-]\s?)(?![^\n]*(?:19|20)\d\d)(?=[^\n]*\p{L}{2})(?=[^\n]{2,60}$)/u;
const YEAR_ALONE = /^\s*(?:[-*•+]\s+)?(?:(\*{1,3}|_{1,3})\s?(?:(?:year|jahr|ann[ée]e|anno|a[ñn]o|jaar) )?(?:19|20)\d\d:?\s?\1:?|(?:year|jahr|ann[ée]e|anno|a[ñn]o|jaar) (?:19|20)\d\d:?|[-–—=~*]+\s+(?:19|20)\d\d\s+[-–—=~*]+|\((?:19|20)\d\d\)|\[(?:19|20)\d\d\]|(?:19|20)\d\d:?)\s*$/i, BARE = /^\s*(?:[-*•+]\s+)?\d{4}\s*$/;
const isYearLine = (line: string, dated = false): boolean => YEAR_ALONE.test(line) || (!dated && YEAR_WITH.test(line));
const FEW_YEARS = 5;
const FROM_AUTUMN = 270;
const LOOK_BACK = 50;
const SAYS = { signs: -1, count: 2, midway: 2, number: 2, thing: 8, free: -4, turns: -5, goesOn: 1.2, ends: 0.5, remark: 1, other: 4, inOrder: -1, next: -2, alike: -3, outOfOrder: 2, gap: 1, farAhead: 6 } as const;
const CLOSES = 1;
interface YearLine {
  readonly of: Above;
  readonly i: number;
  readonly line: NonNullable<Above["line"]>;
}
function yearsAmong(lines: readonly YearLine[], goesAt: (i: number) => number, isThings: (x: YearLine) => boolean, endsAt: (x: YearLine) => number, many: number, here: number): readonly YearLine[] {
  const begins = (goes: number, anew: boolean): number => (anew && goes > 0 ? goes / 2 : goes);
  let best: YearLine[] = [], least = -0.5;
  const ways = new Map<string, YearLine[]>();
  for (const x of lines) if (ways.get(x.line.way)?.push(x) === undefined) ways.set(x.line.way, [x]);
  for (const all of ways.values()) {
    const again = new Set(all.filter(({ of, line }, k) => !line.free && k > 1 && [1, 2].every((n) => all[k - n]!.of.year === of.year)).map(({ of }) => of.year));
    const inRow = (up: number): boolean => all.length > 2 && (all[0]!.line.first || all[0]!.line.named) && all.every(({ of, line }, k) => k === 0 || line.named || (of.year - all[k - 1]!.of.year) * up > 0), ahead = all.filter(({ of }) => of.year > here + 1).length, newest = all.reduce((a, { of }) => (of.year <= here + 1 || ahead > 1 ? Math.max(a, of.year) : a), 0);
    const areCounts = [false, true].map((free) => {
      if (Math.abs(newest - here) <= 1 && (inRow(1) || inRow(-1))) return false;
      const some = all.filter(({ of, line }, k) => line.free === free && !line.first && all[k - 1]?.of.year !== of.year);
      return (!free || some.length > 2) && (!free && all[0]!.line.first ? 1.5 : 4) * some.length > many && some.reduce((sum, { i }) => sum + goesAt(i), 0) > (free ? SAYS.count * some.length : 0);
    });
    for (const up of [1, -1]) {
      let end = -1;
      const isRow = inRow(up) && !areCounts.includes(true);
      const ownOf = (x: YearLine): number => {
        const { of, line: { bare, free, holds, parent } } = x, isNumber = bare && holds !== true;
        return (isNumber ? SAYS.number : SAYS.signs) + (free || holds === true ? SAYS.free : 0) + ((isNumber && isThings(x)) || (!x.line.first && areCounts[+free]!) || (!free && again.has(of.year)) ? SAYS.thing : 0) + (x.line.remark === true ? SAYS.remark : 0) + (isNumber && parent !== undefined && parent.all !== true && parent.year !== of.year ? SAYS.other : 0);
      };
      const its = all.filter((x) => ownOf(x) + (x.line.first || isRow ? 0 : begins(goesAt(x.i), x.line.named)) + (x.line.free ? 0 : SAYS.alike) + SAYS.inOrder + SAYS.next < 0), own = its.map(ownOf), goes = its.map(({ i, line: { first } }) => (first ? 0 : goesAt(i)));
      const years = its.map(({ of }) => of.year), sums: number[] = [], before: number[] = [];
      for (const [k, { of, line: { bare, free, named, parent } }] of its.entries()) {
        const year = of.year, near = year <= here + 1 && here - year <= FEW_YEARS ? 1 : 0;
        sums.push(Infinity, Infinity), before.push(-1, -1);
        sums[2 * k + near] = own[k]! + (goes[k]! > 0 ? SAYS.midway : 0) + (parent === undefined || parent.year === year ? begins(goes[k]!, named) : goes[k]! + (parent.all === true ? SAYS.other : bare ? 0 : 3 * SAYS.other));
        for (let j = Math.max(0, k - LOOK_BACK); j < k; j++) {
          const step = (year - years[j]!) * up, size = Math.abs(step), gap = size <= FEW_YEARS || (isRow && year <= here + 1) ? 0 : year > here + 1 ? SAYS.farAhead : SAYS.gap, on = isRow && (step === 1 || all.length > 3) ? Math.min(goes[k]!, 0) : goes[k]!, alike = free || (its[j]!.line.free && !its[j]!.line.first) ? 0 : SAYS.alike;
          const costs = Math.min(step === 0 ? 0 : own[k]! + on + gap + alike + (step > 0 ? SAYS.inOrder : SAYS.outOfOrder) + (step === 1 ? SAYS.next : 0), named ? own[k]! + begins(goes[k]!, true) + gap : Infinity);
          for (let n = 0; n < 2; n++) {
            const at = 2 * k + (n | near), sum = sums[2 * j + n]! + costs;
            if (sum <= sums[at]! && sum < Infinity) (sums[at] = sum), (before[at] = 2 * j + n);
          }
        }
        if (sums[2 * k + 1]! + endsAt(its[k]!) < least) {
          least = sums[2 * k + 1]! + endsAt(its[k]!);
          end = 2 * k + 1;
        }
      }
      if (end < 0) continue;
      best = [];
      for (; end >= 0; end = before[end]!) best.push(its[end >> 1]!);
    }
  }
  return best;
}
function noReading<E extends Entry>(entries: E[], tops: (Above | undefined)[], now: number): ReadonlySet<number> {
  const first = new Map<Above, number>(), none = new Map<Above, { readonly its: Above | undefined; readonly passes: boolean }>(), open = new Set<number>();
  for (const [i, of] of tops.entries()) if (of?.line !== undefined && !first.has(of)) first.set(of, i);
  if (first.size === 0) return open;
  const here = new Date(now * 86_400_000).getUTCFullYear(), days = entries.map(({ spans }) => onYear(spans[0]!)), goes: number[] = [], dense = new Set<number>();
  const lines = [...first].map(([of, i]): YearLine => ({ of, i, line: of.line! })), sections = new Map<number, YearLine[]>();
  for (const x of lines) if (sections.get(x.line.section)?.push(x) === undefined) sections.set(x.line.section, [x]);
  const parts = [...sections.values()];
  for (const [k, its] of parts.entries()) {
    const from = k === 0 ? 0 : its[0]!.i, to = parts[k + 1]?.[0]!.i ?? days.length, own = days.slice(from, to), up = wayOf(own), steps = own.map((d, i) => (i === 0 ? 0 : (d - own[i - 1]!) * (up || 1)));
    const usual = steps.slice(1).filter((s) => s >= 0).sort((a, b) => a - b), step = usual[usual.length >> 1] ?? 0;
    for (const { i } of its) goes[i] = i === from || up === 0 || (steps[i - from]! < 0 && -steps[i - from]! <= step) ? 0 : steps[i - from]! < 0 ? SAYS.turns : SAYS.goesOn * Math.log(RING / (steps[i - from]! + 7));
    for (const { i } of its) if (usual.length > 3 && step <= JUST_NOW && goes[i]! > 0 && steps[i - from]! <= 3 * JUST_NOW) dense.add(i);
  }
  const goesAt = (i: number): number => goes[i]!;
  const inRows = new Set(lines.filter(({ line: { first, named, bare } }) => bare && !first && !named).map(({ line }) => `${line.section} ${line.way}`)), isThings = ({ of, line: { section, way, apart } }: YearLine): boolean => here - of.year > 1 && apart !== true && !inRows.has(`${section} ${way}`);
  const closed = new Set<YearLine>(), said = new Set(parts.flatMap((its, k) => {
    const to = parts[k + 1]?.[0]!.i ?? days.length, ends = endsOf(its[0]!, to), all = yearsAmong(its, goesAt, isThings, ends, to - (k === 0 ? 0 : its[0]!.i), here);
    if (all.length === 0 || all.some(({ line }) => line.first || line.remark !== true)) return all;
    const isEnd = all.every(({ line }) => !line.free && line.apart === false), up = all.length > 1 && all.every(({ of }, k) => k === 0 || of.year < all[k - 1]!.of.year) && all[0]!.of.year === here - 1;
    if (!isEnd && !(up && ends(all[0]!) >= CLOSES)) return all;
    for (const x of all) closed.add(x);
    return [];
  }));
  function endsOf(first: YearLine, to: number): (x: YearLine) => number {
    if (to < days.length || wayOf(days.slice(first.line.first ? first.i : 0, to)) <= 0) return () => 0;
    const last = SAYS.ends * Math.log(RING / ((((ofYear(now) - days[to - 1]!) % RING) + RING) % RING + 1));
    const turns = [...Array<number>(to + 1)].fill(0);
    for (let i = to - 1; i > 0; i--) turns[i] = turns[i + 1]! + (days[i - 1]! - days[i]! > TURN ? 1 : 0);
    return (x) => (x.of.year + turns[x.i + 1]! >= here ? 0 : last);
  }
  const wayOfAll = ({ line: { section, way, remark } }: YearLine): string => `${section} ${way}${remark === true ? " +" : ""}`, ofWay = new Map<string, number[]>();
  for (const x of lines) if (ofWay.get(wayOfAll(x))?.push(x.of.year) === undefined) ofWay.set(wayOfAll(x), [x.of.year]);
  const inOrder = (all: readonly number[]): boolean => all.length > 1 && all.every((y, k) => k === 0 || (y - all[k - 1]!) * (all[1]! - all[0]!) > 0);
  const heads = new Set(lines.filter((x) => said.has(x) || (x.line.first && (!x.line.bare || inOrder(ofWay.get(wayOfAll(x))!)))).map(wayOfAll));
  let last: YearLine | undefined;
  for (const x of lines) {
    const { of, i, line: { bare, free, named, section, parent } } = x, passes = closed.has(x) || (bare && !free) || (named && !bare ? false : !heads.has(wayOfAll(x)) || dense.has(i));
    if (said.has(x)) last = x;
    else if (last === undefined || last.of.year !== of.year || last.line.section !== section) none.set(of, { its: last?.line.section === section && passes && !named ? last.of : parent, passes });
  }
  if (none.size > 0) for (const [i, of] of tops.entries()) if (of !== undefined && none.has(of)) {
    const { likely: _, ...e } = entries[i]!, { its, passes } = none.get(of)!;
    tops[i] = its;
    entries[i] = { ...e, ...inLikely(e.spans, its) } as unknown as E;
    if (its === undefined && !passes) open.add(i);
  }
  return open;
}
function yearsOfLists<E extends Entry>(entries: readonly E[], lines: readonly Entry[], perhaps: readonly Perhaps[], tops: (Above | undefined)[], now: number): readonly E[] {
  const out = [...entries], here = new Date(now * 86_400_000).getUTCFullYear(), days = entries.map(({ spans }) => onYear(spans[0]!)), ups = new Map<Above, number[]>();
  for (const [i, top] of tops.entries()) if (top?.line !== undefined && ups.get(top)?.push(days[i]!) === undefined) ups.set(top, [days[i]!]);
  const byYears = perhaps.filter(({ years, close, list }, i) => years === true && close !== true && list !== perhaps[i - 1]?.list).length > 1, told = new Set<string>(), signOfName = (said: string): string => /^[^\p{L}\p{N}]*/u.exec(said.replace(/\s/g, ""))![0];
  let of: Above | undefined, name: string | undefined, ended = false, within = false, last: string | undefined;
  for (const [i, e] of entries.entries()) {
    const top = tops[i], line = top?.line, { form, close, list, years } = perhaps[i]!, label = form === undefined || form === A_YEARS || (close === true && e.label === undefined) ? undefined : lines[i]!.label;
    if (of === undefined && e.label !== undefined && line === undefined) told.add(signOfName(e.label));
    if (top !== of) (of = top), (name = label ?? last), (ended = false), (within = label !== undefined && years !== true);
    else if (line !== undefined && !within && !ended && label !== undefined && list !== perhaps[i - 1]!.list) ended = (top!.year > here || (line.way !== "" && signOfName(label) === line.way && told.has(line.way)) || (name !== undefined && kindOfLine(label) === kindOfLine(name) && (byYears || (days[i]! - days[i - 1]!) * (wayOf(ups.get(top!)!) || 1) < 0)));
    if (years === true || line === undefined) last = label ?? last;
    if (!ended) continue;
    const { likely: _, ...bare } = e;
    tops[i] = line!.parent;
    out[i] = { ...bare, ...inLikely(e.spans, line!.parent) } as unknown as E;
  }
  return out;
}
function aboveTheFirst<E extends Entry>(entries: readonly E[], tops: readonly (Above | undefined)[], now: number): readonly E[] {
  const out = [...entries], days = entries.map(({ spans }) => onYear(spans[0]!)), sections = new Map<number, { readonly i: number; readonly top: Above; next?: Above }>();
  for (const [i, top] of tops.entries()) if (top?.line !== undefined) {
    const its = sections.get(top.line.section);
    if (its === undefined) sections.set(top.line.section, { i, top });
    else if (its.next === undefined && its.top.year !== top.year) its.next = top;
  }
  for (const { i, top, next } of sections.values()) {
    if (i === 0 || top.line!.first || entries[i]!.spans[0]!.year) continue;
    const up = wayOf(days.slice(Math.max(0, i - LOOK_BACK), i)) || 1, first = days[i]!, last = days[i - 1]!;
    let from = i;
    while (from > 0 && tops[from - 1] === undefined && entries[from - 1]!.label === undefined && entries[from - 1]!.planned !== true && entries[from - 1]!.spans.length === 1 && !entries[from - 1]!.spans[0]!.year && (from === i || (days[from]! - days[from - 1]!) * up >= 0)) from--;
    const inThe = (year: number): readonly Span[] => entries.slice(from, i).map(({ spans }) => inYearOf(year, spans[0]!)), later = inThe(top.year + 1), isPast = later.every((s) => s.from <= now + 1);
    const over = (up > 0 ? first - last : last - first) + RING, isBefore = over <= (i - from > AHEAD || days.slice(from, i).some((d) => RING - sinceDay(d, now) > TURN) ? FROM_AUTUMN : SOON);
    const its = next !== undefined ? (next.year < top.year ? later : isBefore ? inThe(top.year - 1) : undefined) : up < 0 ? later : !isPast && isBefore ? inThe(top.year - 1) : undefined;
    if (its !== undefined) for (let k = from; k < i; k++) if (its[k - from]!.from <= now + 1) out[k] = likelyOn(entries[k]!, its[k - from]);
  }
  return out;
}
function yearsAbove(name: string, here: number): (heading: string, rank: number, dated: boolean, at: number) => Above | undefined {
  const ofAll = (its: Above | undefined): Above | undefined => (its === undefined ? undefined : { ...its, all: true }), named = ofAll(yearInName(nameOf(name)));
  const above: { readonly its: Above | undefined; readonly rank: number }[] = [];
  let begun = false, section = 0, line: number | undefined, below = 7, free = true, nameAbove = false, alone = false, first = true, inner = 0, sections = 0, own: { readonly indent: number; readonly blank: boolean; readonly line: NonNullable<Above["line"]> } | undefined, blank = true, other: string | undefined, days = 0, parted = false;
  return (heading, rank, dated, at) => {
    if (rank > 0) {
      endBy(above, rank);
      if (line !== undefined && (rank < line || (!dated && rank < below && below < 7))) (endBy(above, line), (line = undefined), (below = 7));
      if (line !== undefined) below = Math.min(below, rank);
      if (!dated) section = rank;
      if (!dated && (isMatter(heading) || heading.search(OF_YEAR) >= 0)) sections++, (first = true);
      const its = yearAbove(heading);
      if (its !== undefined || heading.search(OF_YEAR) >= 0) above.push({ its: begun ? its : ofAll(its), rank });
    } else if (isYearLine(heading, dated)) {
      line ??= section + 0.5;
      endBy(above, line);
      const bare = !/[^\d\s:]/.test(heading.replace(BULLET, "").replace(/(\d{4}).*/, "$1")) && !/^\D*\d{4}\s*:\s*$/.test(heading), isNamed = bare ? nameAbove && alone : nameAbove || (alone && free), its: Above = { year: +/\d{4}/.exec(heading)![0], line: { at, bare, ...(YEAR_ALONE.test(heading) ? {} : { remark: true as const }), way: heading.slice(0, heading.search(/\d{4}/)).replace(/\s/g, "").toLowerCase(), free: free || isNamed, named: isNamed, first, section: sections, parent: above.length === 0 ? named : above.at(-1)!.its } };
      above.push({ its: begun ? its : ofAll(its), rank: line }), (inner = indentOf(heading)), (own = { indent: indentOf(heading), blank: blank, line: its.line! });
      (days = 0), (parted = false);
    } else if (line !== undefined && rank === 0 && (above.at(-1)?.its?.year ?? 0) > here && above.at(-1)!.its!.line !== undefined && (ACROSS.test(heading.trim()) || (dated && blank && days > 1 && !parted))) (endBy(above, line), (line = undefined), (below = 7));
    else if (line !== undefined && dated && other !== undefined) {
      const isNext = +/\d{4}/.exec(other)![0] === here + 1 && above.at(-1)?.its?.year === here;
      endBy(above, line), above.push({ its: isNext ? { year: here, next: true } : yearAbove(other), rank: line });
    }
    if (heading.trim() !== "") other = line !== undefined && !dated && rank === 0 && free && HEADS(heading.trim()) && heading.match(/\d+/g)?.length === 1 && heading.search(OF_YEAR) >= 0 && +/\d{4}/.exec(heading)![0] !== above.at(-1)?.its?.year ? heading : undefined;
    if (dated) (parted ||= blank && days > 0), days++;
    begun ||= heading.trim() !== "";
    if (heading.trim() !== "") {
      if (line !== undefined && rank === 0 && indentOf(heading) < inner && above.at(-1)!.its?.line?.holds === true) endBy(above, line), (line = undefined), (below = 7);
      const isYear = isYearLine(heading, dated);
      if (own !== undefined && ((dated && indentOf(heading) > own.indent) || UNDERLINE.test(heading.trim()))) own.line.holds = true;
      if (!isYear) own = undefined;
      nameAbove = !dated && (rank > 0 || (!isYear && HEADS(heading.trim().replace(BULLET, ""))));
      alone = !dated && (rank > 0 || (free && !isYear && heading.length <= LABEL && !A_SENTENCE.test(heading.trim())));
    }
    blank = heading.trim() === "";
    if (blank && own !== undefined) own.line.apart ??= own.blank;
    free = rank > 0 || heading.trim() === "" || ACROSS.test(heading.trim());
    first &&= !dated;
    return above.length === 0 ? named : above.at(-1)!.its;
  };
}
const A_NUMBER = new RegExp(`^(?<heading>#{1,6}[ \\t]+)?(?<in>[ \\t]{0,20})(?:[-*•+][ \\t]{1,9})?(?<row>\\|[ \\t]{0,20})?(?<bold>\\*\\*|__)?(?<weekday>${WEEKDAYS}|mar\\.?,?[ \\t]+)?(?<n>0?[1-9]|[12]\\d|3[01])(?<sign>(?:st|nd|rd|th|er|[ºª°])?[.:,)]?(?:\\*\\*|__)?:?)(?=[ \\t]|$|\\|)(?<dash>[ \\t]+[-–—](?=[ \\t]))?(?<rest>.*)`, "iu"), NUMBERS = /^[#|*•+_ \t-]{0,20}(?:\p{L}{2,10}[.,]{0,2}[ \t]{1,2})?(?:0?[1-9]|[12]\d|3[01])(?![\d/]|[:.,]\d)/mu;
type Numbered = "heading" | "weekday" | "row" | "sign" | "bare";
const SOME_NUMBERS: Readonly<Record<Numbered, number>> = { heading: 1, weekday: 3, row: 3, sign: 3, bare: 5 };
const A_TUESDAY = /^[^\p{L}\p{N}]*mar\.?,?[ \t]+\d{1,2}(?![\d/.])/iu;
const A_UNIT = /^[ \t]*(?:[€$£¥%°×]|(?:kg|g|mg|lbs?|oz|km|m|cm|mm|miles?|l|ml|dl|cl|h|hrs?|hours?|min|minutes?|sec|x|times|mal|fois|veces|volte|vezes|keer|pcs|stk|stück|euro?s?|dollars?|usd|eur|chf|gbp|uhr|am|pm|o['’]clock)(?![\p{L}\p{N}]))/iu;
const A_DIARYS_DAYS = 15, MANY_DAYS = 7, THESE_DAYS = 7;
function numberedDays(text: string, start: number, name: string, now: number): ReadonlyMap<number, Day> {
  const out = new Map<number, Day>();
  if (text.slice(start).search(NUMBERS) < 0) return out;
  const named = monthly(nameOf(name), true)[0], all = monthsIn(text, start, name, now).map((e) => ({ from: e.end, to: e.to, of: e.spans[0]! })), months = all.length > 0 || named === undefined || /[\p{L}\p{N}]/u.test(nameOf(name).slice(named.end)) ? all : [{ from: start, to: text.length, of: named.spans[0]! }];
  const inCode = codeIn(text), found = new Map<Numbered, { readonly at: number; readonly end: number; readonly n: number; readonly of: Span; readonly colon: boolean }[][]>();
  for (const { from, to, of } of months) {
    const its = new Map<Numbered, { readonly at: number; readonly end: number; readonly n: number; readonly of: Span; readonly colon: boolean; readonly indent: number }[]>();
    let dated = false, others = 0;
    for (let at = from === start ? start : (text.indexOf("\n", from) + 1 || to); at < to && !dated; ) {
      const next = text.indexOf("\n", at), end = next < 0 ? text.length : next, head = text.slice(at, Math.min(end, at + LINE_HEAD)), m = inCode(at) ? null : A_NUMBER.exec(head), g = m?.groups;
      if (g === undefined) others += +(/^[^\s#|]/.test(head) && !inCode(at));
      else {
        const signed = g["sign"] !== "" || g["dash"] !== undefined || g["bold"] !== undefined, form: Numbered | undefined = g["heading"] !== undefined && g["rest"]!.trim() === "" ? "heading" : g["weekday"] !== undefined ? "weekday" : g["row"] !== undefined ? "row" : signed ? "sign" : g["heading"] !== undefined || A_UNIT.test(g["rest"]!) ? undefined : "bare";
        if (form === undefined) others++;
        else {
          if (!its.has(form)) its.set(form, []);
          its.get(form)!.push({ at, end: m![0].length - g["rest"]!.length, n: +g["n"]!, of, colon: g["sign"]!.includes(":"), indent: g["in"]!.length });
        }
      }
      dated = /\d/.test(head) && !inCode(at) && !A_TUESDAY.test(head) && leading(head, "entry") !== undefined;
      at = next < 0 ? to : next + 1;
    }
    if (!dated) for (const [form, lines] of its) {
      const least = lines.reduce((n, l) => Math.min(n, l.indent), Infinity), outer = lines.filter((l) => l.indent === least);
      if (form !== "bare" || outer.length >= others) {
        if (!found.has(form)) found.set(form, []);
        found.get(form)!.push(outer);
      }
    }
  }
  for (const form of ["heading", "weekday", "row", "sign", "bare"] as const) {
    const parts = found.get(form) ?? [], inOrder = (lines: typeof parts[number]): boolean => [1, -1].some((sign) => lines.every((l, i) => dayIn(l.of, l.n) !== undefined && (i === 0 || (l.n - lines[i - 1]!.n) * sign >= 0))), isNow = (of: Span, n: number): boolean => { const day = dayIn(of, n); return day !== undefined && nearest([{ at: 0, end: 0, spans: [day] }], now)[0]!.spans.some(({ from }) => from <= now && from >= now - THESE_DAYS); };
    const counts = (lines: typeof parts[number]): boolean => lines.length < A_DIARYS_DAYS && lines.every((l, i) => l.n === i + 1) && !lines.every((l) => l.colon) && !(lines.length >= MANY_DAYS && isNow(lines.at(-1)!.of, lines.at(-1)!.n));
    const good = parts.filter(inOrder), isSure = form === "heading" || form === "weekday", sure = good.filter((lines) => lines.length >= SOME_NUMBERS[form] && (isSure || !counts(lines))), lists = isSure ? [] : parts.filter((lines) => lines.length > 2 && counts(lines));
    if (sure.length === 0 || good.length < 0.9 * parts.length || lists.length > sure.length) continue;
    for (const { at, end, n, of } of good.flat()) out.set(at, { at: 0, end, spans: [dayIn(of, n)!] });
    break;
  }
  return out;
}
function dayIn(of: Span, n: number): Span | undefined {
  const at = new Date((of.year ? of.from : of.from + Date.UTC(2024, 0, 1) / 86_400_000) * 86_400_000);
  return dayOf(of.year ? at.getUTCFullYear() : undefined, at.getUTCMonth() + 1, n);
}
export function entriesIn(text: string, start = 0, name = "", now: number = today()): readonly Entry[] {
  const out: (Entry & { to: number })[] = [], tops: (Above | undefined)[] = [];
  const order = orderIn(text, start, name), numbered = numberedDays(text, start, name, now);
  const yearAt = yearsAbove(name, yearOf({ from: now, to: now, year: true })), standsUnder = headingsOver(), its: Perhaps[] = [], inCode = codeIn(text);
  const loose: Loose[] = [], parts: number[] = [];
  let open: { readonly rank: number; readonly says: boolean; readonly item: number } | undefined, part = 0, before: Loose | undefined, items: Loose | undefined, ruled = false, blank = true, isBare = false, title = 0, titles = false;
  const close = (at: number): void => {
    if (open === undefined) return;
    const last = out.at(-1)!;
    last.to = at;
    const says = text.slice(last.end, Math.min(at, last.end + 1_000));
    if (!TOLD.test(says) && !IN_NUMBERS.test(says)) {
      out.pop(), tops.pop(), its.pop(), parts.pop();
      for (let k = loose.length - 1; k >= 0 && loose[k]!.before > out.length; k--) loose[k]!.before = out.length;
    }
    open = undefined;
  };
  for (let at = start; at < text.length; ) {
    const next = text.indexOf("\n", at), end = next < 0 ? text.length : next, head = text.slice(at, Math.min(end, at + LINE_HEAD)), rank = inCode(at) ? 0 : (HEADING.exec(head)?.[1]!.length ?? 0);
    const first = /\d/.test(head) ? numbered.get(at) ?? leading(head, "entry", order) : undefined;
    if (title === 0 && head.trim() !== "") title = rank || 7;
    else if (rank > 0 && first === undefined && rank <= title) titles = title < 7;
    if (first !== undefined || (open !== undefined && ((rank > 0 && (open.rank === 0 || rank <= open.rank)) || (open.says && head.trim() === "")))) close(at);
    const of = yearAt(inCode(at) ? "" : head, rank, first !== undefined, at), lone = first !== undefined && isLone(text, at + first.end), under = standsUnder(rank > 0 || first !== undefined ? head : text.slice(at, Math.min(end, at + 2 * LABEL)), rank, first !== undefined, inCode(at), first && { said: head.slice(0, first.end), lone });
    if (first !== undefined) {
      const spans = order !== undefined && order !== "either" && first.spans.length === 2 ? inOrderOf(order, first.spans) : first.spans;
      out.push({ at, end: at + first.end, spans, ...inLikely(order === "either" ? meantIn(of, spans) : spans, of), ...under!.over, to: text.length });
      tops.push(of);
      its.push(under!.perhaps);
      parts.push(part);
      (before = items = undefined), (blank = false);
      open = { rank, says: rank === 0 && !lone, item: BULLET.test(head.trim()) ? indentOf(head) : 0 };
      isBare = lone;
    } else if (rank > 0) (part++, (before = items = undefined), (blank = true));
    else if (!inCode(at)) {
      const all = text.slice(at, Math.min(end, at + 2 * LABEL)), line = all.trim(), bare = line.replace(BULLET, ""), isRule = ACROSS.test(line), begins = blank;
      if (before !== undefined && (UNDERLINE.test(line) || (isRule && before.boxed === true))) (before.kind = "underlined"), (before = undefined);
      else if (isRule || A_TAG.test(line)) (part++, (before = undefined));
      else if (line === "") (items !== undefined && (items.closed = true)), (items = before = undefined);
      else {
        const isItem = BULLET.test(line), isProse = line.length > LABEL || A_SENTENCE.test(bare) || isText(bare) || !/[\p{L}\p{N}]/u.test(line);
        items = isItem ? items ?? before : undefined;
        if (A_ROW.test(line) ? open !== undefined : !isProse || before?.kind !== PROSE) {
          before = { at, said: line.length > LABEL ? `${line.slice(0, LABEL)}…` : line, before: out.length, part, kind: isProse || A_ROW.test(line) ? PROSE : kindOfLine(line) + (isItem ? ` ${indentOf(all)}` : ""), ...(open === undefined || (isItem && indentOf(all) < open.item) ? {} : { tight: true as const, ...(isBare ? { its: true as const } : {}) }), begins, ...(isItem ? { item: indentOf(all) } : {}), ...(ruled ? { boxed: true as const } : {}) };
          loose.push(before);
        } else if (!isProse) before = undefined;
        isBare = false;
      }
      blank = line === "";
      ruled = isRule;
    }
    at = end + 1;
  }
  close(text.length);
  for (let i = 0, j = 0; i < out.length; i = j) {
    for (j = i; j < out.length && tops[j] === tops[i]; ) j++;
    if (tops[i]?.next !== true) continue;
    const last = out.slice(i, j).reduce((a, { likely, spans }) => Math.max(a, (likely ?? spans)[0]!.from), 0);
    if (last > now + 1 || now - last > SOON) for (let k = i; k < j; k++) (tops[k] = undefined), (out[k] = likelyOn(out[k]!, undefined) as Entry & { to: number });
  }
  const left = noReading(out, tops, now), lines = peopleOf(out, its), all = afterTheTurn(goingOn(yearsOfLists(listsOf(lines, withoutSums(lines, its, loose, tops), now), lines, its, tops, now), tops), tops, loose), toCome = new Map<Above, boolean>();
  for (const [i, of] of tops.entries()) if (of !== undefined && !toCome.has(of)) toCome.set(of, all[i]!.planned === true);
  const said = (i: number, e: Entry): Above | undefined => (tops[i]?.line === undefined || yearOf(e.likely?.[0] ?? e.spans[0]!) !== tops[i]!.year ? undefined : tops[i]), isToCome = (i: number): boolean => tops[i]?.all === true || (tops[i]?.line !== undefined && toCome.get(tops[i]!) !== true);
  const read = aboveTheFirst(asHeaded(all, byOrder(all, now, false, all[0]?.matter === undefined && !titles), tops), tops, now).map((e, i) => (left.has(i) ? all[i]! : e)).map((e, i) => (e.planned === true && e.ordered !== true && isToCome(i) ? likelyOn(e, undefined) : e));
  const above = linesOver(text, read, loose, parts, (i) => said(i, read[i]!)?.line!.at);
  return read.map((e, i) => (above[i]!.length === 0 && said(i, e)?.line!.bare !== true ? e : { ...e, ...(above[i]!.length === 0 ? {} : { lines: above[i]! }), ...(said(i, e)?.line!.bare === true ? { numbered: true as const } : {}) }));
}
interface Loose {
  readonly at: number;
  readonly said: string;
  before: number;
  readonly part: number;
  kind: string;
  readonly tight?: true;
  readonly its?: true;
  readonly item?: number;
  readonly begins: boolean;
  readonly boxed?: true;
  closed?: true;
}
const isSmall = (line: string): boolean => /^\p{Ll}/u.test(line.replace(BULLET, ""));
const MOST_LINES = 6, MOST_ABOVE = 40, PROSE = "prose";
function linesOver(text: string, entries: readonly Entry[], loose: readonly Loose[], parts: readonly number[], of: (i: number) => number | undefined): readonly (readonly string[])[] {
  const days = entries.map(({ spans }) => onYear(spans[0]!)), dates = entries.map(({ likely, spans }) => (likely ?? spans)[0]!), title = text.lastIndexOf("\n", text.search(/\S/)) + 1;
  const goesBack = (i: number): boolean => {
    if (i === 0 || parts[i] !== parts[i - 1]) return false;
    const back = ((((days[i - 1]! - days[i]!) * up) % RING) + RING) % RING;
    return dates[i - 1]!.year && dates[i]!.year ? (dates[i]!.from - dates[i - 1]!.from) * up < -JUST_NOW : back > JUST_NOW && back < RING / 2;
  };
  const years = new Set(entries.flatMap((_, i) => of(i) ?? [])), isHead = (l: Loose): boolean => l.tight !== true || entries[l.before]?.label === l.said, its = (l: Loose): string => `${l.part}\n${l.kind}`, words = new Map<string, number>(), levels = new Set<string>();
  for (const l of loose) if (l.its !== true) words.set(`${its(l)}\n${l.said}`, (words.get(`${its(l)}\n${l.said}`) ?? 0) + 1);
  const comesAgain = (l: Loose): boolean => (words.get(`${its(l)}\n${l.said}`) ?? 0) > 1;
  for (const [n, l] of loose.entries()) if (n > 0 && l.before === loose[n - 1]!.before && its(l) === its(loose[n - 1]!) && isHead(l) && isHead(loose[n - 1]!) && !years.has(loose[n - 1]!.at) && comesAgain(l) && !comesAgain(loose[n - 1]!)) levels.add(its(l));
  const kindOf = (l: Loose): string => (years.has(l.at) ? A_YEARS : levels.has(its(l)) && comesAgain(l) ? `${l.kind} again` : l.kind), kinds = new Map<string, number>(), key = (l: Loose): string => `${l.part}\n${kindOf(l)}`, names = new Set<string>();
  const holds = new Set<string>();
  let recent: string[] = [], before = -1;
  for (const [k, l] of loose.entries()) if (isHead(l)) {
    kinds.set(key(l), (kinds.get(key(l)) ?? 0) + 1);
    if (l.closed !== true && loose[k + 1]?.before !== l.before) names.add(key(l));
    if (l.part !== before) (before = l.part), (recent = []);
    const kind = kindOf(l), last = recent.indexOf(kind);
    if (last >= 0) for (const other of recent.slice(last + 1)) holds.add(`${key(l)}\n${other}`);
    recent = [...recent.filter((x) => x !== kind), kind];
  }
  type Said = Loose & { title?: true; unsure?: true; direct?: true; inner?: true };
  const isLone = (l: Loose): boolean => l.kind !== PROSE && (kinds.get(key(l)) ?? 0) < 2;
  let k = 0, part = -1, up = 1, above: Said[] = [], order: string[] = [];
  const turns = new Map<string, number>();
  const isUpper = (a: Loose, b: Loose): boolean => kindOf(a) !== PROSE && (kindOf(b) === PROSE || order.indexOf(kindOf(a)) < order.indexOf(kindOf(b)));
  const known = new Map<string, readonly string[]>(), firsts = new Map<number, number>(), begin = (its: number): void => {
    const i = firsts.get(its)!;
    let to = i;
    while (parts[to] === its) to++;
    (part = its), (up = wayOf(days.slice(i, to)) || 1);
  };
  for (const [i, its] of parts.entries()) if (!firsts.has(its)) firsts.set(its, i);
  for (const [n, l] of loose.entries()) if (l.before < entries.length && parts[l.before] === l.part && loose[n + 1]?.before !== l.before && isHead(l)) {
    if (l.part !== part) begin(l.part);
    if (l.before > firsts.get(l.part)!) turns.set(key(l), (turns.get(key(l)) ?? 0) + (goesBack(l.before) ? 1 : -1));
  }
  part = -1;
  return entries.map((e, i) => {
    if (parts[i] !== part) {
      begin(parts[i]!), (above = above.filter((a) => a.at === of(i))), (order = []);
    }
    const from = k, indent = indentOf(text.slice(e.at, e.end));
    while (k < loose.length && loose[k]!.before <= i) k++;
    const own = loose.slice(from, k).filter((l) => l.part === part), isOwn = e.label !== undefined && own.some((l) => l.said === e.label), older = above.length > 0;
    above = above.filter((a) => a.inner !== true || indent > a.item!);
    if (own.length > MOST_ABOVE) above = [];
    const back = goesBack(i), isNext = (l: Loose): boolean => kindOf(l) !== PROSE && above.some((a) => kindOf(a) === kindOf(l) && isSmall(a.said) === isSmall(l.said)), after = new Set<Loose>();
    const its = own.slice(-MOST_ABOVE).filter((l, n, all) => {
      const isLast = n === all.length - 1;
      if (l.said === e.label || (l.its !== true && (l.tight !== true || years.has(l.at) || (isLast && (l.said === e.maybe || back)) || (isOwn && older && !isSmall(l.said))))) return true;
      if (l.its === true || !isNext(l)) return false;
      if (!back && /plain\b/.test(l.kind)) after.add(l);
      return true;
    }), heads = its.filter((l, n) => !after.has(l) && (l.said === e.label || l.item === undefined || (its[n + 1]?.item === undefined ? l.begins || indent > l.item : its[n + 1]!.item! > l.item))), ways = heads.filter((l) => kindOf(l) !== PROSE);
    if (order.length === 0) for (const l of [...ways].reverse()) order = order.includes(kindOf(l)) ? order : [kindOf(l), ...order];
    else for (const [n, l] of ways.entries()) if (!order.includes(kindOf(l))) order.splice(ways[n + 1]?.begins === false ? order.indexOf(kindOf(ways[n + 1]!)) >>> 0 : order.length, 0, kindOf(l));
    for (const l of its) {
      const kind = kindOf(l);
      if (!heads.includes(l)) {
        above = above.filter((a) => (after.has(l) ? isUpper(a, l) : a.item === undefined || a.item < l.item!));
        continue;
      }
      if (l.said === e.label && back) {
        const isOver = (a: Said): boolean => a.before !== l.before && a.direct === true && kindOf(a) !== A_YEARS && (isLone(l) || !holds.has(`${key(a)}\n${kind}`)), over = above.filter(isOver), last = above.map((a) => over.includes(a) && isLone(a)).lastIndexOf(true);
        above = above.filter((a, n) => kindOf(a) === A_YEARS || a.before === l.before || (n > last && over.every((o) => isUpper(a, o))));
      }
      const isOdd = !back && l === own.at(-1) && (turns.get(key(l)) ?? 0) > 0;
      above = above.filter((a) => a.title === true || isUpper(a, l) || (isOdd && kindOf(a) === kind) || (a.before === l.before && (a.kind === PROSE || !isUpper(l, a))) || (kind !== PROSE && kindOf(a) !== kind && isLone(a) && (a.unsure = true)));
      if (l.closed !== true || names.has(key(l))) above.push({ ...l, ...(kind !== A_YEARS && l.at === title && isLone(l) ? { title: true as const } : {}) });
    }
    if (above.length > MOST_ABOVE) above = above.slice(-MOST_ABOVE);
    const last = above.at(-1);
    if (last !== undefined) (last.direct = true), last.item !== undefined && indent > last.item && (last.inner = true);
    if (e.label === undefined && !above.some((a) => a.at === of(i))) return NO_LINES;
    const said = above.filter((a) => a.title !== true || last!.before === 0).slice(-MOST_LINES);
    while (said.length > 1 && (said[0]!.kind === PROSE || said[0]!.unsure === true) && said[0]!.at !== of(i) && said[0]!.said !== e.label) said.shift();
    const line = said.map((a) => a.said).join("\n");
    if (!known.has(line)) known.set(line, said.map((a) => a.said));
    return known.get(line)!;
  });
}
const NO_LINES: readonly string[] = [];
export const A_LABEL = /^(?:(?:\*\*|__)[^\r\n]{1,80}?(?<![!?])(?:\*\*|__):?|(?:19|20)\d\d:?|(?<=\n[ \t]*\r?\n)(?! )(?![^\r\n]*(?:[:;,]\s|[.;,!][ \t]*\r?\n))[^\r\n]{1,120}(?=\r?\n(?:={3,}|-{3,})[ \t]*(?:\r?\n|$)))[ \t]*$/gmu;
function asHeaded<E extends Entry>(said: readonly E[], its: readonly E[], tops: readonly (Above | undefined)[]): readonly E[] {
  const holds = new Map<Above, boolean>();
  for (const [i, of] of tops.entries()) if (of !== undefined && of.all !== true && of.about === undefined && !holds.has(of)) {
    const { spans, likely } = its[i]!;
    holds.set(of, spans[0]!.year || likely === undefined || yearOf(likely[0]!) === of.year);
  }
  return holds.size === 0 ? its : its.map((e, i) => (tops[i] !== undefined && (holds.get(tops[i]!) === false || (holds.has(tops[i]!) && e.likely === undefined)) ? said[i]! : e));
}
export const isLone = (text: string, end: number): boolean => { const to = text.indexOf("\n", end); return !TOLD.test(text.slice(end, to < 0 ? text.length : to).replace(WEEKDAY, " ")); };
const FENCED = /^(?:`{3,}[^`]*|~{3,}.*)$/, FENCE = /^[ \t]*(?:(?:[-*+]|\d{1,3}[.)])[ \t]+)?(`{3,}|~{3,})([^\r\n]*)/gm;
export function codeIn(text: string): (i: number) => boolean {
  const lines = text.includes("```") || text.includes("~~~") ? [...text.matchAll(FENCE)].flatMap(({ index, 1: sign, 2: rest }) => (sign!.startsWith("`") && rest!.includes("`") ? [] : [{ index, sign: sign!, ends: rest!.trim() === "" }])) : [], edges: number[] = [], endless = new Set<string>();
  for (let k = 0; k < lines.length; k++) {
    const { index, sign } = lines[k]!;
    let to = endless.has(sign) ? lines.length : k + 1;
    while (to < lines.length && !(lines[to]!.ends && lines[to]!.sign.startsWith(sign))) to++;
    if (to === lines.length) endless.add(sign);
    else edges.push(index, lines[(k = to)]!.index);
  }
  return (i) => {
    let from = 0, to = edges.length;
    while (from < to) {
      const mid = (from + to) >> 1;
      if (edges[mid]! < i) from = mid + 1;
      else to = mid;
    }
    return from % 2 === 1;
  };
}
function peopleOf<E extends Entry>(entries: readonly E[], perhaps: readonly Perhaps[]): readonly E[] {
  const its = new Map<string, E[]>(), pages = perhaps.map(({ page }) => page);
  for (const [i, e] of entries.entries()) if (pages[i] !== undefined) {
    const below = its.get(pages[i]!);
    if (below === undefined) its.set(pages[i]!, [e]);
    else below.push(e);
  }
  const names = new Set([...its].filter(([page, below]) => {
    const month = MONTH_OF.get(page.replace(/[^\p{L}]/gu, "").toLowerCase()), days = below.map(({ spans }) => spans[0]!.from);
    return month === undefined ? new Set(days).size > 1 : 2 * days.filter((d) => new Date(d * 86_400_000).getUTCMonth() + 1 !== month).length > days.length;
  }).map(([page]) => page));
  return names.size === 0 ? entries : entries.map((e, i) => (pages[i] !== undefined && names.has(pages[i]!) ? { ...e, matter: [e.matter, pages[i]].filter((x) => x !== undefined).join(" ") } : e));
}
const TURN = RING / 2;
const LABEL = 80, BOLD = /^(?:\*\*|__)[^\n]+?(?<![!?])(?:\*\*|__):?(?: ?(?:\([^()\n]*\)|[–—-] [^\n]*))?$/u;
const CAPITALS = /^(?=\P{Ll}*$)(?=.*\p{Lu}\p{Lu})[^\n]*(?<![.!?,;])$/u, WITH_COLON = /(?<!:[\w+-]*)[^\s:]:$/;
const HEADS = (line: string): boolean => BOLD.test(line) || WITH_COLON.test(line) || CAPITALS.test(line);
const PLAIN = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}'’.-]*(?: (?:& )?[\p{L}\p{N}(][\p{L}\p{M}\p{N}'’.)-]*){0,2}(?<![.!?,;])$/u;
const isPlain = (line: string): boolean => PLAIN.test(line.replace(/^[^\p{L}\p{N}]+/u, "").replace(/(?:\]\]|[*_~`]+|[ \t]*[–—-]+|[ \t]*\p{Extended_Pictographic}\ufe0f?)$/u, ""));
export const UNDERLINE = /^(?:={3,}|-{3,})$/;
const BULLET = /^(?:[-*+•–]|\d{1,3}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/, signOf = (line: string): string => (/^\d/.test(line) ? "1" : line.slice(0, 1));
export const indentOf = (line: string): number => /^[ \t]*/.exec(line)![0].replace(/\t/g, "    ").length;
const A_SENTENCE = /[.!,;…]["'”»]*$/u;
const isText = (line: string): boolean => /[:;]\s/.test(line) && !BOLD.test(line);
const A_TAG = /^<\/?[a-z][^<>]*>/i, A_ROW = /^\|/, ACROSS = /^(?:(?:- *){3,}|(?:\* *){3,}|(?:_ *){3,})$/;
const formOf = (line: string): string => (/^(?:\*\*|__)/.test(line) ? "bold" : WITH_COLON.test(line) ? "colon" : CAPITALS.test(line) ? "capitals" : "plain");
const kindOfLine = (line: string): string => `${BULLET.test(line) ? "-" : ""}${formOf(line.replace(BULLET, ""))}`, isPlainKind = (kind: string | undefined): boolean => kind?.endsWith("plain") === true;
interface Label {
  readonly said: string;
  readonly indent: number;
  readonly holds?: true;
  readonly stays?: true;
  readonly soft?: true;
  readonly years?: true;
  readonly alone?: true;
  readonly first?: true;
  readonly over?: true;
  readonly unsure?: true;
  readonly rival?: true;
  readonly outer?: string;
  readonly tight?: true;
  readonly odd?: true;
  readonly close?: true;
  readonly underlined?: true;
  readonly boxed?: true;
}
const SURE = "sure", A_YEARS = "year", NO_NAME = "none", ODD = "+", BELOW = "/";
type Over = Pick<Entry, "under" | "matter" | "called" | "label" | "planned">;
interface Perhaps {
  readonly list: number;
  readonly broken?: true;
  readonly bare: Over;
  readonly form?: string;
  readonly kind?: string;
  readonly first?: true;
  readonly fixed?: true;
  readonly soft?: true;
  readonly close?: true;
  readonly weak?: true;
  readonly unsure?: true;
  readonly rival?: true;
  readonly odd?: true;
  readonly years?: true;
  readonly page?: string;
  readonly part: number;
}
const A_TIME = word("weeks?|wochen?|kw|cw|wk|semaines?|semanas?|settiman[ae]|days?|tage?|jours?|giorn[oi]|días?|dias?|dag(?:en)?|months?|monate?|mois|mes[ei]?|mês|maand(?:en)?|spring|summer|autumn|fall|winter|frühling|frühjahr|sommer|herbst|printemps|été|automne|hiver|primavera|estate|autunno|inverno|verano|otoño|invierno|verão|outono|lente|zomer|herfst|quarter|quartal|trimestre|trimester|kwartaal");
const NEXT_UP = word("what['’]?s next|what comes|was kommt|ce qui vient|o que vem|lo que viene|cosa viene|wat komt|next|coming up|upcoming|planned|scheduled|nächste[ns]?|geplante?[nsr]?|prochaine?s?|prévue?s?|próxim[oa]s?|previst[oaie]s?|programad[oa]s?|prossim[aeio]|volgende|geplande?"), TO_COME_LAST = word("ahead|later|soon|to come|appointments?|plans?|deadlines?|reminders?|demnächst|bald|termine?|à venir|rendez-vous|rdv|citas?|appuntament[oi]|compromissos|consultas|straks|afspraken|binnenkort");
const saysToCome = (heading: string): boolean => {
  if (heading.search(NEXT_UP) < 0 && heading.search(TO_COME_LAST) < 0) return false;
  const said = [OF_YEAR, MONTH_NAMES].reduce((left, of) => left.replace(of, " "), heading);
  return [...said.matchAll(NEXT_UP)].some((m) => !/^[.:/]?\p{L}/u.test(said.slice(m.index + m[0].length))) || [...said.matchAll(TO_COME_LAST)].some((m) => !/[\p{L}\p{N}]/u.test(said.slice(m.index + m[0].length)));
};
export const saysOtherYear = (heading: string, year: number): boolean => { const its = yearAbove(heading); return its !== undefined && its.season === undefined && its.year !== year; };
export function writtenAs(asked: readonly Day[]): RegExp | undefined {
  const days = new Set(asked.flatMap(({ spans }) => spans.flatMap(({ from, to, year }) => (to - from > 6 ? [] : Array.from({ length: to - from + 1 }, (_, k) => { const d = new Date((year ? 0 : Date.UTC(2024, 0, 1)) + (from + k) * 86_400_000); return `${d.getUTCMonth() + 1} ${d.getUTCDate()}`; })))));
  if (days.size === 0 || days.size > 21) return undefined;
  const all = [...days].map((its) => { const [m, d] = its.split(" "), month = `(?:${[...MONTH_OF].flatMap(([name, k]) => (k === +m! ? [name] : [])).join("|")}|0?${m})`; return `(?<!\\d)0?${d}(?!\\d)[^\\d\\n]{0,8}?${month}(?!\\d)|${month}[^\\d\\n]{0,6}?0?${d}(?!\\d)`; });
  return new RegExp(all.join("|"), "iu");
}
export const isMatter = (heading: string): boolean => saysToCome(heading) || !saysLittle([THE_YEAR, OF_YEAR, A_SEASON, SEASON, REVIEW, RECORD, MONTH_NAMES, WEEKDAY, A_TIME].reduce((left, said) => left.replace(said, " "), heading)) || isName(heading);
const NAMES = new Set("mia ella una uma sem nel al ed don will van ma me you us him her".split(" "));
const isName = (heading: string): boolean => { const its = wordsOf(heading.replace(OF_YEAR, " ")); return its.length > 0 && its.every((w) => NAMES.has(w)); };
const isPage = (heading: string): boolean => /\p{L}/u.test(heading) && !/\p{N}/u.test(heading) && !/\p{L}/u.test(heading.replace(MONTH_NAMES, " ").replace(WEEKDAY, " "));
const once = <T,>(of: (text: string) => T): ((text: string) => T) => { const known = new Map<string, T>(); return (text) => { if (!known.has(text)) known.set(text, of(text)); return known.get(text)!; }; };
const FURTHER_IN = 6;
const wayOfDay = (said: string): string => said.replace(/\[[ xX]\]/, "[]").replace(WEEKDAY, "").replace(/(?:19|20)\d\d/, "").replace(/\p{L}[\p{L}\p{M}]*/gu, "a").replace(/\d+[aº]?(?: ?[-–—] ?\d+[aº]?)?/g, "0").replace(/[\s.,:]+/g, " ").trim();
export const isLikeName = (line: string, name: string): boolean => { const bare = line.trim().replace(BULLET, ""); return kindOfLine(line.trim()) === kindOfLine(name) && (HEADS(bare) || (isPlain(bare) && !/^\p{Ll}/u.test(bare))); };
function headingsOver(): (head: string, rank: number, dated: boolean, code: boolean, day?: { readonly said: string; readonly lone: boolean }) => { readonly over: Over; readonly perhaps: Perhaps } | undefined {
  const above: { readonly said: string; readonly rank: number; readonly matter: boolean }[] = [];
  let begun = false, blank = true, ruled = false, close = false, part = 0, list = 0, broken = false, entry: { readonly indent: number; readonly item: boolean; readonly day: { readonly said: string; readonly lone: boolean }; way?: string } | undefined, label: Label | undefined, last: Label | undefined, own: Label | undefined, entries = false, body: "next" | "items" | undefined, its: { readonly over: Over; readonly perhaps: Perhaps } | undefined;
  let within: { readonly outer: string; readonly form: string } | undefined;
  const isToCome = once(saysToCome), heading = once(isMatter);
  const said = (all: readonly { readonly said: string; readonly matter: boolean }[], line?: string): Over => {
    const under = all.map((h) => h.said).join(" "), matter = all.flatMap((h) => (h.matter ? [h.said] : [])).join(" "), last = all.at(-1)?.said;
    return { ...(under === "" ? {} : { under }), ...(line === undefined ? {} : { label: line }), ...(matter === "" ? {} : { matter }), ...(last !== undefined && isName(last) ? { called: last } : {}), ...(all.some((h) => isToCome(h.said)) ? { planned: true as const } : {}) };
  };
  const heads = (next: Label | undefined): void => { own = next; its = undefined; }, named = (of: Label): string => of.said.replace(BULLET, "");
  const weakly = (of: Label): Label => (of.underlined === true || HEADS(named(of)) ? of : { ...of, soft: true, ...(isPlain(named(of)) ? {} : { odd: true as const }) });
  const kindOf = (of: Label): string => (of.underlined === true ? "underlined" : kindOfLine(of.said)), isStrong = (of: Label | undefined): of is Label => of !== undefined && (of.underlined === true || HEADS(named(of)));
  const inner = (next: Label): Label => {
    const form = kindOf(next);
    if (isStrong(label)) within = kindOf(label) === form ? undefined : { outer: label.said, form };
    else if (within?.form !== form) within = undefined;
    return { ...next, ...(within?.form === form ? { outer: within.outer } : {}), ...(label?.close === true && !blank ? { unsure: true, ...(kindOf(label) === form ? { rival: true } : {}) } : {}) };
  };
  const saysOf = (of: Label | undefined): Label | undefined => of && { ...weakly(of), over: true };
  const besides = (of: Label, line: string, isLine = false): Label => {
    const alike = (isLine || kindOfLine(line) === kindOf(of)) && isPlain(line.replace(BULLET, "")) && !/^\p{Ll}/u.test(line);
    return { ...saysOf(of)!, ...(of.close === true || alike ? { unsure: true as const } : {}), ...(alike ? { rival: true as const } : {}) };
  };
  const text = (line: string): void => {
    if (label !== undefined) label = besides(label, line.replace(A_SENTENCE, ""));
    else if (entries) (broken = true), (within = undefined);
  };
  return (head, rank, dated, code, day) => {
    const line = head.trim(), title = !begun, indent = label !== undefined || last !== undefined || entry !== undefined || own?.holds === true ? indentOf(head) : 0;
    begun ||= line !== "";
    if (rank > 0) {
      endBy(above, rank);
      within = undefined;
      if (!title && !dated) above.push({ said: line.slice(rank).trim(), rank, matter: heading(line) });
      heads(undefined);
    } else if (line === "" ? own !== undefined && own.stays !== true : own?.holds === true && indent <= own.indent) heads(undefined);
    if (dated && rank === 0 && last !== undefined && BULLET.test(last.said) && indentOf(head) > last.indent && label?.said !== last.said) label = inner(last);
    if (dated && rank === 0 && label !== undefined) {
      if (indent > label.indent) heads({ said: label.said, indent: label.indent, holds: true, stays: true, ...(label.outer === undefined ? {} : { outer: label.outer }), ...(label.unsure === true ? { unsure: true, ...(label.rival === true ? { rival: true } : {}) } : {}) });
      else heads(label.alone === true ? label : weakly(label));
    }
    const bare = line.replace(BULLET, ""), before = last, isNext = own !== undefined && kindOfLine(line) === kindOf(own) && (HEADS(bare) || (isPlain(bare) && !/^\p{Ll}/u.test(bare))) && !(BULLET.test(line) && indent > own.indent + 1), isOf = line !== "" && entry !== undefined && !isNext && !(before !== undefined && UNDERLINE.test(line)) && ((indent > entry.indent + 1 && (BULLET.test(line) || (entry.item && indent <= entry.indent + FURTHER_IN && (close || !(HEADS(bare) || (isPlain(bare) && !/^\p{Ll}/u.test(bare))))))) || body === "next" || (body === "items" && BULLET.test(line)));
    last = undefined;
    const way = day !== undefined && own !== undefined ? wayOfDay(day.said) : undefined;
    if (way !== undefined && rank === 0 && entry !== undefined && (entry.day.lone !== day!.lone || (entry.way ??= wayOfDay(entry.day.said)) !== way)) broken = true;
    if (rank > 0 || dated) (label = undefined), (entry = day && { indent: indentOf(head), item: BULLET.test(line), day, ...(way === undefined ? {} : { way }) });
    else if (code || FENCED.test(line)) label = saysOf(label);
    else if (isOf && label === undefined) last = line.length > LABEL || !/[\p{L}\p{N}]/u.test(line) || A_SENTENCE.test(bare) || A_ROW.test(line) ? undefined : { said: line, indent };
    else if (line.length > LABEL) text(line);
    else if (before !== undefined && (UNDERLINE.test(line) || (before.boxed === true && ACROSS.test(line)))) (within = undefined), (label = { said: before.said, indent, stays: true, underlined: true, ...(before.alone === true ? { alone: true as const } : {}), ...(before.first === true ? { first: true as const } : {}), ...(before.close === true ? { close: true as const } : {}) });
    else if (line !== "" && !A_ROW.test(line) && (!/[\p{L}\p{N}]/u.test(line) || A_TAG.test(line))) {
      if (!ACROSS.test(line) && !A_TAG.test(line)) text(line);
      else (label = undefined), (heads(undefined), (within = undefined), (entry = undefined), (entries = false), part++);
    } else if (A_ROW.test(line) && entries && /[\p{L}\p{N}]/u.test(line)) broken = true;
    else if (line === "" || (label !== undefined && !isYearLine(label.said) && isYearLine(line))) label = label && { ...weakly(label), stays: true, ...(line === "" ? {} : { years: true as const, ...(label.close === true ? { unsure: true as const, rival: true as const } : {}) }) };
    else if (A_SENTENCE.test(bare) || (BARE.test(line) && !YEAR_ALONE.test(line))) text(line);
    else if (!A_ROW.test(line)) {
      last = { said: line, indent: indentOf(head), ...(ruled ? { boxed: true as const } : {}), ...(blank || (label?.alone === true && isStrong(label) && HEADS(bare)) ? { alone: true as const } : {}), ...(entries ? {} : { first: true as const }), ...(close && entries ? { close, ...(HEADS(bare) ? {} : { tight: true as const }) } : {}) };
      if (label === undefined || HEADS(bare) || !(last.indent > label.indent || (BULLET.test(line) && !BULLET.test(label.said)) || isText(line) || (label.tight !== true && (!blank || label.soft !== true) && !(BULLET.test(line) && signOf(line) === signOf(label.said))))) label = inner(last);
      else label = BULLET.test(line) || isText(line) ? saysOf(label) : besides(label, line, true);
    }
    if (dated) body = day?.lone === true && rank === 0 ? "next" : undefined;
    else if (rank > 0 || (!isOf && line !== "")) body = undefined;
    else if (line !== "" && body === "next") body = BULLET.test(line) ? "items" : undefined;
    blank = line === "" || rank > 0;
    ruled = ACROSS.test(line);
    close = dated || (close && !blank);
    entries = dated || (entries && rank === 0);
    if (!dated) return undefined;
    if (its === undefined) {
      (list++, (broken = false));
      const name = own === undefined ? undefined : named(own), last = name ?? above.at(-1)?.said, bare = said(above);
      if (name === undefined) its = { over: bare, perhaps: { bare, part, list, ...(last !== undefined && isPage(last) ? { page: last } : {}) } };
      else {
        const { said: line, outer, holds, first, alone, stays, over, underlined, soft, odd, close, unsure, rival, years } = own!, looks = HEADS(name) || isPlain(name), { planned, ...rest } = said([...above, ...(outer === undefined ? [] : [{ said: outer.replace(BULLET, ""), matter: heading(outer) }]), { said: name, matter: heading(name) }], line);
        const sure = !isText(name) && (holds === true || (first === true && odd !== true) || (alone === true && (underlined === true || (looks && stays !== true && over !== true)))), weak = !sure && !isText(name) && looks && soft !== true && over !== true && isToCome(name);
        its = {
          over: { ...rest, ...(planned === true && (looks || bare.planned === true) ? { planned } : {}) },
          perhaps: { bare, part, list, form: isYearLine(name) ? A_YEARS : sure || weak ? SURE : `${kindOf(own!)}${odd === true ? ODD : ""}${close === true ? BELOW : ""}`, kind: kindOf(own!), ...(weak ? { weak } : {}), ...(first === true ? { first } : {}), ...(holds === true || underlined === true ? { fixed: true as const } : {}), ...(soft === true ? { soft } : {}), ...(close === true ? { close } : {}), ...(unsure === true ? { unsure } : {}), ...(rival === true ? { rival } : {}), ...(odd === true ? { odd } : {}), ...(years === true ? { years } : {}), ...(isPage(name) ? { page: name } : {}) },
        };
      }
    }
    if (broken) (its = { over: its.over, perhaps: { ...its.perhaps, broken } }), (broken = false);
    return its;
  };
}
const A_SUM = /(?<!\b\d{1,2}):[^\p{L}\p{N}]*\p{N}/u;
function withoutSums(entries: readonly Entry[], perhaps: readonly Perhaps[], loose: readonly Loose[], tops: readonly (Above | undefined)[]): readonly Perhaps[] {
  const above = new Map<number, number>();
  for (const { before, tight, said } of loose) if (tight !== true || said === entries[before]?.label) above.set(before, (above.get(before) ?? 0) + 1);
  const again = new Set<string>(), section = (i: number): string => `${perhaps[i]!.bare.under}\n${perhaps[i]!.part}`, key = (i: number): string => `${entries[i]!.under}\n${perhaps[i]!.part}\n${tops[i]?.line?.at}`;
  const words = (i: number): string => { const label = entries[i]!.label ?? "", at = label.search(A_SUM); return at < 0 ? "" : `${section(i)}\n${label.slice(0, at).replace(/\p{N}+/gu, "0").toLowerCase()}`; }, sums = new Map<string, number>(), count = (it: string): void => void sums.set(it, (sums.get(it) ?? 0) + 1);
  let last = -1;
  for (const [i, { form, list }] of perhaps.entries()) if (form !== undefined && form !== A_YEARS) {
    if (last < 0 || perhaps[last]!.list !== list) {
      if (last >= 0 && key(last) === key(i)) again.add(key(i));
      if (words(i) !== "") count(words(i)), count(section(i));
    }
    last = i;
  }
  let first = 0;
  return perhaps.map((p, i) => {
    if (p.list !== perhaps[first]!.list) first = i;
    const isSum = (): boolean => words(i) !== "" && (sums.get(words(i))! > 1 || sums.get(section(i)) === 1);
    return p.form !== undefined && p.form !== A_YEARS && (above.get(first) ?? 0) < 2 && (again.has(key(i)) || isSum()) ? { ...p, form: NO_NAME, soft: true as const } : p;
  });
}
function listsOf<E extends Entry>(entries: readonly E[], perhaps: readonly Perhaps[], now: number): readonly E[] {
  const under = perhaps.map(({ bare }) => bare.under ?? ""), isSame = (i: number): boolean => i > 0 && under[i] === under[i - 1] && perhaps[i]!.part === perhaps[i - 1]!.part, isFirst = (i: number): boolean => i === 0 || perhaps[i]!.list !== perhaps[i - 1]!.list;
  const lines = perhaps.flatMap(({ form }, i) => (form !== undefined && form !== SURE && form !== A_YEARS && form !== NO_NAME && isFirst(i) ? [i] : [])), forms = [...new Set(lines.map((i) => perhaps[i]!.form!))];
  const nearest = (are: (i: number) => boolean): readonly number[] => { let last = -1; return perhaps.map(({ form }, i) => (last = form === undefined ? -1 : (form === SURE || are(i)) && isFirst(i) ? i : isSame(i) ? last : -1)); };
  const isFar = (i: number): boolean => { const d = Math.abs(onYear(entries[i]!.spans[0]!) - onYear(entries[i - 1]!.spans[0]!)); return Math.min(d, RING - d) > JUST_NOW; };
  const own = nearest(() => true), begin = [...own];
  for (let i = 1; i < begin.length; i++) if (isSame(i)) begin[i] = begin[i - 1]!;
  const mostBegin = (form: string): boolean => {
    const its = lines.filter((i) => perhaps[i]!.form === form && isSame(i));
    return 2 * its.filter(isFar).length > its.length && byMatter(entries, now, (i) => `${under[i]}\n${perhaps[i]!.part}\n${own[i]}`, (i) => perhaps[i]!.form === form, form.endsWith(BELOW) || 2 * its.filter((i) => begin[i] === -1).length > its.length ? BY.topless : BY.named).how !== "one";
  };
  const names = new Set(forms.filter(mostBegin)), are = new Set(lines.filter((i) => names.has(perhaps[i]!.form!)));
  const known = nearest((i) => are.has(i)), days = entries.map(({ spans }) => onYear(spans[0]!));
  if (known.some((n) => n >= 0)) {
    const at = known, starts = at.flatMap((n, i) => (i === 0 || n !== at[i - 1] || !isSame(i) ? [i] : []));
    let k = 0, looked = 0;
    for (const b of lines.filter((i) => !are.has(i))) {
      while (k + 1 < starts.length && starts[k + 1]! <= b) (k++, (looked = 0));
      const from = starts[k]!, to = starts[k + 1] ?? entries.length;
      if (from < b && isFar(b) && looked++ < MOST_ODD && areTwo(days, from, b, to)) are.add(b);
    }
  }
  const at = nearest((i) => are.has(i)), says = saidOf(entries, perhaps, at, isSame, isFirst);
  const all = entries.map((e, i) => {
    const { bare, form, soft } = perhaps[i]!, { label: line, ...rest } = e;
    if (form === undefined) return e;
    if (form === SURE || are.has(own[i]!)) return says[i] !== own[i] ? (rest as unknown as E) : e;
    const { under: _, matter: __, called: ___, planned: ____, ...its } = rest, { label, ...over } = at[i]! >= 0 ? overOf(entries[at[i]!]!) : soft === true ? bare : overOf(e);
    return { ...its, ...over, ...(label !== undefined && at[i]! >= 0 && says[i] === at[i] ? { label } : {}), ...(at[i]! >= 0 && soft !== true ? { maybe: line!.replace(BULLET, "") } : {}) } as unknown as E;
  });
  if (all[0]?.label === undefined || perhaps.some(({ list }) => list !== perhaps[0]!.list)) return all;
  return all.map(({ label: _, ...e }) => e as unknown as E);
}
function saidOf(entries: readonly Entry[], perhaps: readonly Perhaps[], at: readonly number[], isSame: (i: number) => boolean, isFirst: (i: number) => boolean): readonly number[] {
  if (at.every((n) => n < 0)) return at;
  const days = entries.map(({ spans }) => onYear(spans[0]!)), firsts = entries.flatMap((_, i) => (isFirst(i) ? [i] : [])), up = Math.sign(firsts.reduce((sum, b, k) => sum + wayOf(days.slice(b, firsts[k + 1] ?? days.length)), 0)) || wayOf(days);
  const step = days.map((d, i) => (i === 0 ? 0 : (((d - days[i - 1]!) * up) % RING + RING) % RING)), usual = step.filter((_, i) => !isFirst(i)).sort((a, b) => a - b), median = usual[usual.length >> 1] ?? 0, far = Math.max(JUST_NOW, 3 * median);
  const names = firsts.filter((i) => at[i] === i), anew = new Set(names.filter((b, k) => {
    if (!isSame(b) || !(step[b]! > far || (days[b]! - days[b - 1]!) * up < 0)) return false;
    const from = Math.max(at[b - 1]!, names[k - 1] ?? 0);
    return areTwo(days, from, b, names[k + 1] ?? entries.length);
  }));
  const many = new Map<string, number>(), standing = (b: number, close = perhaps[b]!.close === true): string => `${perhaps[b]!.kind}${close ? BELOW : ""}`;
  for (const b of anew) if (perhaps[b]!.unsure !== true) many.set(standing(b), (many.get(standing(b)) ?? 0) + 1);
  const isSure = (b: number): boolean => perhaps[b]!.form === SURE && (perhaps[b]!.weak !== true || perhaps[b]!.close !== true), isTop = (b: number): boolean => perhaps[b]!.first === true || !isSame(b), apart = names.filter((b) => isSure(b) && perhaps[b]!.fixed !== true && !isTop(b)), chapters = 2 * apart.filter((b) => anew.has(b)).length < apart.length;
  const isOne = (b: number): boolean => {
    const { kind, fixed } = perhaps[b]!, sure = isSure(b);
    if (sure && fixed === true) return true;
    if (!sure && isText(entries[b]!.label!)) return false;
    if (isTop(b)) return true;
    if (!anew.has(b) && perhaps[b]!.close !== true) return true;
    if (!anew.has(b)) return sure && chapters && (many.get(standing(b, true)) ?? 0) === 0;
    if (!isPlainKind(kind)) return true;
    return perhaps[b]!.close === true ? (many.get(standing(b, false)) ?? 0) === 0 : (many.get(standing(b, true)) ?? 0) <= (many.get(standing(b)) ?? 0);
  };
  const ones = names.filter(isOne);
  const like = new Map<string, number>(), waysOf = (b: number): readonly string[] => { const { kind, odd, close } = perhaps[b]!; return odd !== true || !isPlainKind(kind) ? [kind!] : close === true ? [`${kind}${ODD}`] : [`${kind}${ODD}`, `${kind} apart`]; };
  for (const c of ones) for (const way of new Set([perhaps[c]!.kind!, ...(perhaps[c]!.odd === true ? [`${perhaps[c]!.kind}${ODD}`] : []), ...(perhaps[c]!.close === true ? [] : [`${perhaps[c]!.kind} apart`])])) like.set(way, (like.get(way) ?? 0) + 1);
  const isBacked = (b: number): boolean => waysOf(b).some((way) => (like.get(way) ?? 0) > 1);
  const told = new Set(ones.filter((b) => perhaps[b]!.unsure === true ? isBacked(b) : isSure(b) || isTop(b) || isBacked(b)));
  let named = -1, says = -1;
  return entries.map((_, i) => {
    const { form, broken } = perhaps[i]!;
    if (told.has(i)) return (named = says = i);
    if (form === undefined || !isSame(i)) named = says = -1;
    else if (broken === true || (isFirst(i) && !(form === A_YEARS && perhaps[named]?.years === true))) says = -1;
    return says;
  });
}
const MOST_ODD = 50;
const overOf = ({ under, matter, called, label, planned }: Entry): Over => ({ ...(under === undefined ? {} : { under }), ...(matter === undefined ? {} : { matter }), ...(called === undefined ? {} : { called }), ...(label === undefined ? {} : { label }), ...(planned === undefined ? {} : { planned }) });
const yearCalled = (e: Entry): number | undefined => { const all = e.matter?.match(/(?<!\d)(?:19|20)\d\d(?!\d)/g); return all?.length === 1 ? +all[0]! : undefined; };
const BY = { ended: 0.5, alike: 0.3, within: 0.4, named: -2, topless: 0.5, planned: 3, back: 1.5, over: 0.7, stated: 4, years: 4, season: 0.25 };
interface Matters {
  readonly how: "one" | "back" | "apart";
  readonly cut: <T>(all: readonly T[]) => readonly (readonly T[])[];
}
function byMatter(entries: readonly Entry[], now: number, matter: (i: number) => string | undefined = (i) => entries[i]?.matter, counts: (i: number) => boolean = () => true, against: number = matter(0) === undefined ? BY.topless : BY.named): Matters {
  const begins = entries.flatMap((_, i) => (i > 0 && matter(i) !== matter(i - 1) ? [i] : [])), at = [0, ...begins, entries.length], cut = <T,>(all: readonly T[]): readonly (readonly T[])[] => at.slice(1).map((to, k) => all.slice(at[k], to));
  const counted = begins.flatMap((b, k) => (counts(b) ? [{ b, k }] : []));
  if (counted.length === 0) return { how: "one", cut };
  const days = entries.map(({ spans }) => onYear(spans[0]!)), up = Math.sign(cut(days).reduce((sum, run) => sum + wayOf(run), 0)) || wayOf(days), onward = (a: number, b: number): number => ((((b - a) * up) % RING) + RING) % RING;
  if (up === 0) return { how: "one", cut };
  const usual = days.slice(1).map((d, i) => onward(days[i]!, d)).filter((step) => step <= TURN), pace = Math.max(AHEAD, usual.reduce((sum, step) => sum + step, 0) / Math.max(1, usual.length));
  const alike = (a: number, b: number): number => (RING / (2 * JUST_NOW)) * Math.exp(-Math.min(Math.abs(a - b), RING - Math.abs(a - b)) / JUST_NOW);
  const goes = (step: number, a: number, b: number): number => (step > RING - SOON ? goes(RING - step, a, b) + BY.over : -Math.log((1 - BY.season) * (((0.9 * RING) / pace) * Math.exp(-step / pace) + 0.1) + BY.season * alike(a, b))), last = at.length - 2, sum = (all: readonly number[]): number => all.reduce((a, b) => a + b, 0);
  const ends = (k: number): number => -Math.log((((1 - BY.ended) * RING) / JUST_NOW) * Math.exp(-sinceDay(days[up > 0 ? at[k + 1]! - 1 : at[k]!]!, now) / JUST_NOW) + BY.ended);
  const ago = (d: number): number => { const n = sinceDay(d, now); return n > RING - SOON ? n - RING : n; }, first = (k: number): number => days[at[k]!]!, end = (k: number): number => days[at[k + 1]! - 1]!;
  const covers = at.slice(1).map((to, k) => days.slice(at[k]! + 1, to).reduce((all, d, i) => { const step = onward(days[at[k]! + i]!, d); return all + (step <= RING - SOON ? step : 0); }, 0));
  const begin = (k: number): number => {
    const [a, b] = [k - 1, k].map((n) => { const to = ago(up > 0 ? end(n) : first(n)); return { from: to + covers[n]!, to }; }) as [{ from: number; to: number }, { from: number; to: number }], d = Math.abs(a.from - b.from), rest = 1 - BY.alike - BY.within;
    return -Math.log((a.from >= b.from && a.to <= b.from) || (b.from >= a.from && b.to <= a.from) ? ((BY.alike * RING) / (2 * JUST_NOW)) * Math.exp(-d / JUST_NOW) + (BY.within * RING) / Math.min(RING, Math.max(JUST_NOW, covers[k - 1]! + covers[k]!)) + rest : rest);
  };
  const newest = ends(up > 0 ? last : 0), top = up < 0 && at[1]! <= MOST_LISTED && at[1]! < at[2]! - at[1]! ? Math.min(newest, ends(1)) : newest;
  const stated = entries.flatMap(({ spans }, i) => (spans.length === 1 && spans[0]!.year ? [i] : [])), saying = (way: number): number => stated.filter((i, n) => n > 0 && (entries[i]!.spans[0]!.from - entries[stated[n - 1]!]!.spans[0]!.from) * up * way > JUST_NOW && counted.some(({ b }) => b > stated[n - 1]! && b <= i)).length;
  const called = cut(entries).map((run) => yearCalled(run[0]!)), counting = (way: number): number => counted.filter(({ k }) => called[k] !== undefined && called[k + 1] !== undefined && (called[k + 1]! - called[k]!) * up === way).length;
  const costs = {
    one: sum(counted.map(({ b, k }) => goes(onward(days[b - 1]!, days[b]!), first(k), first(k + 1)))) + top - newest + BY.stated * saying(-1) + BY.years * counting(-1),
    back: sum(counted.map(({ k }) => goes(onward(end(k + 1), first(k)), first(k + 1), first(k)))) + ends(up > 0 ? 0 : last) - newest + BY.back + BY.stated * saying(1) + BY.years * counting(1),
    apart: sum(counted.map(({ k }) => ends(up > 0 ? k : k + 1) + begin(k + 1))) + against + BY.years * (counting(1) + counting(-1)) + (entries[0]!.planned === true || entries.at(-1)!.planned === true ? BY.planned : 0),
  };
  return { how: costs.one <= Math.min(costs.back, costs.apart) ? "one" : costs.back < costs.apart ? "back" : "apart", cut };
}
function areTwo(days: readonly number[], from: number, b: number, to: number): boolean {
  if (b <= from || b >= to) return false;
  const one = days.slice(from, b), other = days.slice(b, to), up = Math.sign(wayOf(one) + wayOf(other)) || wayOf(days.slice(from, to));
  const onward = (x: number, y: number): number => ((((y - x) * up) % RING) + RING) % RING, on = onward(days[b - 1]!, days[b]!), back = onward(days[to - 1]!, days[from]!);
  if (up === 0 || NEARER * on <= back) return false;
  const stepsOf = (run: readonly number[]): number[] => run.slice(1).map((d, i) => onward(run[i]!, d)), its = stepsOf(one), others = stepsOf(other), steps = [...its, ...others].sort((x, y) => x - y);
  if (on > Math.max(JUST_NOW, 3 * (steps[steps.length >> 1] ?? 0)) && NEARER * back <= on) return true;
  const covers = (run: readonly number[]): number => run.reduce((all, step) => all + (step <= RING - SOON ? step : 0), 0);
  return onward(days[from]!, days[b]!) < covers(its) || onward(days[b]!, days[from]!) < covers(others);
}
const NEARER = 3;
function goingOn<E extends Entry>(entries: readonly E[], tops: readonly (Above | undefined)[]): readonly E[] {
  const far = new Map<Above, number>();
  for (const [i, { likely }] of entries.entries()) {
    const of = tops[i];
    if (of?.about !== undefined && of.season !== true && likely?.some((s) => farFromPage(s, of.about!) > NEAR_A_PAGE) === true) far.set(of, (far.get(of) ?? 0) + 1);
  }
  const long = new Set([...far].filter(([, n]) => n >= LINES).map(([of]) => of));
  return long.size === 0 ? entries : entries.map((e, i) => (tops[i] !== undefined && long.has(tops[i]!) ? { ...e, ...inLikely(e.spans, { year: tops[i]!.year }) } : e));
}
const wayOf = (days: readonly number[]): number => Math.sign(days.slice(1).reduce((sum, d, i) => sum + (Math.abs(d - days[i]!) <= TURN ? Math.sign(d - days[i]!) : 0), 0));
interface Course {
  readonly years: readonly (number | undefined)[];
  readonly pages: readonly number[];
  readonly first: number;
  readonly last: number;
}
const FURTHER = 5;
function courseOf(days: readonly number[]): Course | undefined {
  const up = wayOf(days), onward = (a: number, b: number): number => ((((b - a) * up) % RING) + RING) % RING;
  if (up === 0) return undefined;
  const steps = days.slice(1).map((d, i) => onward(days[i]!, d)), usual = 3 * [...steps].sort((a, b) => a - b)[steps.length >> 1]!, jump = Math.max(TURN, usual), far = Math.max(JUST_NOW, usual), most = Math.min(MOST_PLANS, days.length / 2);
  let top = 0;
  if (up < 0) while (top < most && steps[top]! > far) top++;
  const years: (number | undefined)[] = [...Array<undefined>(top), 0], pages = [top];
  let at = days[top]!, year = 0, back = 0;
  const isNoted = (i: number): boolean => days.slice(i + 1, i + 1 + FURTHER).some((next, n) => ((n < 2 && onward(at, days[i]!) > jump) || onward(days[i + n]!, next) > jump) && onward(at, next) < onward(at, days[i]!));
  for (let i = top + 1; i < days.length; i++) {
    const d = days[i]!;
    if (isNoted(i)) {
      years.push(undefined);
      continue;
    }
    if ((d - at) * up < -TURN) year += up;
    else if ((d - at) * up < 0) back++;
    years.push(year);
    pages.push(i);
    at = d;
  }
  if (back + days.length - top - pages.length > Math.floor((days.length - 1) / 10)) return undefined;
  const near = (i: number, page: number | undefined, ahead = TURN): number | undefined => {
    if (page === undefined) return undefined;
    const from = days[page]! + years[page]! * RING - JUST_NOW, y = Math.ceil((from - days[i]!) / RING);
    return days[i]! + y * RING <= from + JUST_NOW + ahead ? y : undefined;
  };
  const newest = pages[top > 0 && steps[top - 1]! > TURN ? 1 : 0];
  for (let i = 0; i < top; i++) years[i] = near(i, newest, RING);
  for (let i = top + 1, k = 0; i < days.length; i++) if (pages[k + 1] === i) k++;
  else years[i] = near(i, pages[k]) ?? near(i, pages[k + 1]);
  const between = pages.slice(1).map((i, k) => onward(days[pages[k]!]!, days[i]!)), fromOldest = (n: number): number => (up > 0 ? n : pages.length - 1 - n), isGap = (n: number, times = 1): boolean => n < most && between[up > 0 ? n : between.length - 1 - n]! > times * far;
  let beyond = -1;
  for (let n = 0; n < FURTHER; n++) if (isGap(n, 3)) beyond = n;
  while (isGap(beyond + 1, 2)) beyond++;
  const oldest = pages[fromOldest(beyond + 1)]!;
  if (beyond >= 0) for (const i of days.keys()) if ((i - oldest) * up < 0) years[i] = undefined;
  const its = pages.flatMap((i) => years[i] ?? []);
  return { years, pages: pages.filter((i) => years[i] !== undefined), first: its.reduce((a, b) => Math.min(a, b)), last: its.reduce((a, b) => Math.max(a, b)) };
}
function courseOfRuns(runs: readonly (readonly number[])[]): Course | undefined {
  const up = Math.sign(runs.reduce((sum, run) => sum + wayOf(run), 0)), years: number[] = [];
  if (up === 0) return undefined;
  let base = 0, begin = runs[0]![0]!, back = 0;
  for (const run of runs) {
    const turns = (from: number, to: number): number => ((to - from) * up < -TURN ? up : 0);
    let year = (base += turns(begin, run[0]!)), last = (begin = run[0]!);
    for (const d of run) {
      if (turns(last, d) === 0 && (d - last) * up < 0) back++;
      years.push((year += turns(last, d)));
      last = d;
    }
  }
  return 10 * back >= years.length ? undefined : { years, pages: years.map((_, i) => i), first: years.reduce((a, b) => Math.min(a, b)), last: years.reduce((a, b) => Math.max(a, b)) };
}
function likelyOn<E extends Entry>(e: E, its: Span | undefined, ordered = true, or?: Span): E {
  const { likely: _, ...bare } = e;
  return (its?.year !== true ? bare : { ...bare, likely: or?.year === true ? [its, or] : [its], ...(ordered ? { ordered: true as const } : {}) }) as E;
}
function afterTheTurn<E extends Entry>(entries: readonly E[], tops: readonly (Above | undefined)[], loose: readonly Loose[] = []): readonly E[] {
  if (new Set(tops.filter((of) => of !== undefined && of.about === undefined)).size < 2) return entries;
  const next = new Map<number, Span>(), lines = new Map<number, string[]>();
  for (const { before, said } of loose) if (lines.get(before)?.push(said) === undefined) lines.set(before, [said]);
  for (let i = 0, j = 0; i < entries.length; i = j) {
    const of = tops[i], its: number[] = [];
    for (j = i; j < entries.length && tops[j] === of && entries[j]!.matter === entries[i]!.matter; j++) if (entries[j]!.likely !== undefined && entries[j]!.spans.length === 1) its.push(j);
    if (of === undefined || of.about !== undefined || its.length < LINES) continue;
    const course = courseOf(its.map((k) => entries[k]!.spans[0]!.from)), isNext = (n: number): boolean => (course?.years[n] ?? course?.first) !== course?.first;
    if (course === undefined || its.some((k, n) => n > 0 && isNext(n) !== isNext(n - 1) && lines.get(k)?.some(isMatter) === true)) continue;
    for (const [n, k] of its.entries()) if (isNext(n)) next.set(k, inYearOf(of.year + course.years[n]! - course.first, entries[k]!.spans[0]!));
  }
  return next.size === 0 ? entries : entries.map((e, i) => (next.has(i) ? likelyOn(e, next.get(i)) : e));
}
const isFarAhead = (days: readonly Span[], now: number): boolean => days.filter((s) => s.from > now + SOON).length > Math.min(AHEAD, days.length / 4);
const NOT_LONG_AGO = 3 * RING;
const sinceDay = (d: number, now: number): number => (((ofYear(now) - d) % RING) + RING) % RING;
function byAnchors<E extends Entry>(entries: readonly E[], now: number): readonly E[] {
  if (new Set(entries.flatMap(({ spans, likely }) => (spans[0]!.year ? [] : [likely === undefined ? undefined : yearOf(likely[0]!)]))).size > 1) return entries;
  const course = courseOf(entries.map(({ spans }) => onYear(spans[0]!))), said = course?.pages.filter((i) => entries[i]!.spans[0]!.year) ?? [];
  const first = new Set(said.map((i) => yearOf(entries[i]!.spans[0]!) - course!.years[i]!)), [year] = first;
  if (course === undefined || year === undefined || first.size > 1) return entries;
  const { years, pages } = course, likely = entries.map(({ spans: [s] }, i) => (s!.year ? s! : years[i] === undefined ? undefined : inYearOf(year + years[i], s!)));
  if (new Set(said.map((i) => yearOf(likely[i]!))).size === 1) {
    const its = pages.map((i) => likely[i]!), steps = its.slice(1).map((s, k) => Math.abs(s.from - its[k]!.from)), longer = Math.max(JUST_NOW, 3 * ([...steps].sort((a, b) => a - b)[steps.length >> 1] ?? 0));
    const begins = (k: number): boolean => [its[k - 1], its[k + 1]].some((s) => s === undefined || yearOf(s) !== yearOf(its[k]!)), near = (k: number): boolean => [steps[k - 1], steps[k]].some((step) => step !== undefined && step <= longer);
    const last = its.reduce((a, s, k) => (s.from <= now + 1 && !entries[pages[k]!]!.spans[0]!.year ? Math.max(a, s.from) : a), -Infinity), since = now - last;
    if (!said.some((i) => begins(pages.indexOf(i)) && near(pages.indexOf(i))) || isFarAhead(its, now) || since > NOT_LONG_AGO || (since > JUST_NOW && sinceDay(ofYear(last), now) <= JUST_NOW)) return entries;
  }
  return entries.map((e, i) => (e.spans[0]!.year ? e : likelyOn(e, likely[i])));
}
function byBlocks<E extends Entry>(entries: readonly E[]): readonly E[] {
  const said = entries.flatMap(({ spans }, i) => (spans[0]!.year ? [i] : [])), years = said.map((i) => yearOf(entries[i]!.spans[0]!));
  if (new Set(years).size < 2 || said[0]! > AHEAD || years.some((y, k) => k > 0 && y !== years[k - 1]! - 1 && y !== years[k - 1]) || entries.some(({ spans, likely }) => !spans[0]!.year && likely !== undefined)) return entries;
  const its = said.flatMap((from, k) => {
    const block = entries.slice(from, said[k + 1] ?? entries.length), days = block.map(({ spans }) => onYear(spans[0]!)), up = wayOf(days), year = yearOf(block[0]!.spans[0]!);
    const course = block.length >= LINES ? courseOf(days)?.years : days.every((d, i) => i === 0 || d === days[i - 1] || Math.sign(d - days[i - 1]!) === up) ? days.map(() => 0) : undefined;
    return block.map((e, i) => (i === 0 ? e : likelyOn(e, course === undefined || course[i] !== course[0] ? undefined : inYearOf(year, e.spans[0]!))));
  });
  return [...entries.slice(0, said[0]), ...its];
}
const contradicts = (entries: readonly Entry[], now: number): boolean => entries.some(({ spans: [s] }, i) => {
  if (!s!.year || s!.from > now + 1) return false;
  const far = [entries[i - 1], entries[i + 1]].flatMap((e) => { const [its] = e?.likely ?? []; return its?.year === true ? [Math.abs(its.from - s!.from)] : []; });
  return far.length > 0 && far.every((d) => d > TURN && d < 3 * RING && Math.min(d % RING, RING - (d % RING)) < SOON);
});
const AHEAD = 3;
const MOST_PLANS = 30;
const MOST_LISTED = 12;
const JUST_NOW = 14;
const MOST_ENTRIES = 20_000;
const yearOf = (s: Span): number => new Date(s.from * 86_400_000).getUTCFullYear();
function overNewYear<E extends Entry>(entries: readonly E[], now: number): readonly E[] {
  const above = new Set(entries.map(({ likely }) => (likely === undefined ? undefined : yearOf(likely[0]!)))), [told] = above, at = entries.map(({ spans: [s] }) => s!.from), n = at.length;
  if (told === undefined || above.size > 1) return entries;
  const turnIn = (days: readonly number[]): number => { const i = days.findIndex((d, k) => k > 0 && d < days[k - 1]!); return i > 0 && days[i]! + RING - days[i - 1]! < SOON && days.every((d, k) => k === 0 || k === i || d >= days[k - 1]!) ? i : n; };
  const up = turnIn(at), down = n - turnIn([...at].reverse()), next = entries.map(({ spans: [s] }, i) => (i >= up || i < down ? inYearOf(told + 1, s!) : undefined));
  return next.some((s) => s !== undefined && s.from > now + 1) ? entries : entries.map((e, i) => (next[i] === undefined ? e : likelyOn(e, next[i])));
}
function byOrder<E extends Entry>(entries: readonly E[], now: number, one = false, topless = entries[0]?.matter === undefined): readonly E[] {
  if (entries.length > MOST_ENTRIES || entries.some(({ spans }) => spans.length !== 1)) return entries;
  if (entries.length < LINES) return overNewYear(entries, now);
  const { how, cut } = one ? { how: "one", cut: undefined } : byMatter(entries, now, undefined, undefined, topless ? BY.topless : BY.named), runs = cut?.(entries) ?? [entries];
  const chapters = runs.flatMap((run, k) => (run.length > MOST_LISTED ? [k] : [])), from = topless ? 0 : chapters[0] ?? 0, to = (chapters.at(-1) ?? runs.length) + 1;
  if (runs.length > 1 && !(how === "one" && (topless || chapters.length > 1)) && (from > 0 || to < runs.length) && 2 * runs.slice(from, to).flat().length > entries.length) {
    const each = (some: readonly (readonly E[])[]): readonly E[] => some.flatMap((run) => byOrder(run, now));
    return [...each(runs.slice(0, from)), ...byOrder(runs.slice(from, to).flat(), now), ...each(runs.slice(to))];
  }
  if (how === "back") {
    const its = byOrder([...runs].reverse().flat(), now, true);
    let from = its.length;
    return runs.flatMap((run) => its.slice(from -= run.length, from + run.length));
  }
  if (how === "apart") {
    const turns = courseOf(entries.map(({ spans }) => spans[0]!.from))?.years;
    return runs.flatMap((run) => byOrder(run, now)).map((e, i) => (turns?.[i] === undefined ? e : { ...e, turn: turns[i] }));
  }
  const rest = entries.filter(({ spans }) => !spans[0]!.year);
  if (rest.length < entries.length) {
    const anchored = byAnchors(entries, now), its = anchored === entries ? byBlocks(entries) : anchored, by = its === entries && entries.length - rest.length <= Math.max(1, Math.floor(entries.length / 10)) ? byOrder(rest, now, false, topless) : rest;
    if (by === rest) return its;
    let i = 0;
    const all = entries.map((e) => (e.spans[0]!.year ? e : by[i++]!));
    return contradicts(all, now) ? entries : all;
  }
  const above = new Set(entries.map(({ likely }) => (likely === undefined ? undefined : yearOf(likely[0]!)))), [told] = above;
  if (above.size > 1) return entries;
  const course = courseOf(entries.map(({ spans }) => spans[0]!.from)) ?? (runs.length > 1 ? courseOfRuns(runs.map((run) => run.map(({ spans }) => spans[0]!.from))) : undefined);
  if (course === undefined) return entries;
  const { years, pages, first, last } = course;
  if (told === undefined && last === first) return entries;
  const at = pages.map((i) => entries[i]!.spans[0]!.from + years[i]! * RING), long = at.reduce((a, b) => Math.max(a, b)) - at.reduce((a, b) => Math.min(a, b));
  if (told === undefined && (entries.length < 2 * LINES || long < RING - 1)) return entries;
  const ofYear = (y: number): readonly (Span | undefined)[] => entries.map((e, i) => (years[i] === undefined ? undefined : inYearOf(y - (last - years[i]), e.spans[0]!))), onPages = (all: readonly (Span | undefined)[]): readonly Span[] => pages.map((i) => all[i]!);
  const sinceLast = (its: readonly Span[]): number => now - its.reduce((latest, s) => (s.from <= now + 1 ? Math.max(latest, s.from) : latest), -Infinity);
  const often = 3 * at.slice(1).map((d, i) => Math.abs(d - at[i]!)).sort((a, b) => a - b)[(at.length - 1) >> 1]!, pause = Math.max(SOON, often), fits = (all: readonly (Span | undefined)[]): boolean => {
    const its = onPages(all), ahead = its.filter((s) => s.from > now + 1).length;
    return ahead === 0 || (ahead <= Math.min(AHEAD, entries.length / 4) && sinceLast(its) <= pause);
  };
  const today = new Date(now * 86_400_000).getUTCFullYear();
  const most = told === undefined ? today - 1 : told + last - first, ofTitle = (year: number): readonly (Span | undefined)[] | undefined => {
    const top = Math.min(most, today + 1);
    return [top, top - 1, top - 2].filter((y) => y >= year).map(ofYear).find((all) => !isFarAhead(onPages(all), now));
  };
  const found = told !== undefined ? ofTitle(told) : [today + 1, today].map(ofYear).find(fits) ?? ofYear(most);
  let unsure = false;
  const older = found === undefined ? undefined : yearOf(found[years.indexOf(last)]!), isNow = found !== undefined && sinceLast(onPages(found)) <= SOON, younger = older === undefined || isNow || (told !== undefined && older >= most) ? undefined : [ofYear(older + 1)].find((all) => {
    const its = onPages(all), ahead = its.filter((s) => s.from > now + 1);
    const far = ahead.reduce((far, s) => Math.max(far, s.from - now), 0), rare = ahead.length <= MOST_PLANS && far / ahead.length >= often / 2;
    unsure = !rare;
    return ahead.length <= its.length / 4 && sinceLast(its) <= JUST_NOW && (rare || far <= SOON);
  });
  const its = younger ?? found ?? ofYear(most), late = runs.flatMap(([e]) => { const y = yearCalled(e!), s = its[entries.indexOf(e!)]; return y === undefined || s === undefined ? [] : [yearOf(s) - y]; });
  if (late.length > 1 && late.every((n) => n < -1 || n > 1)) return entries;
  return entries.map((e, i) => likelyOn(e, its[i], its[i] === undefined || yearOf(its[i]) !== told, younger !== undefined && unsure ? found?.[i] : undefined));
}
