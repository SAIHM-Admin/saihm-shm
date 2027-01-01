import { SENTENCES, daysAsked, isAhead } from "../retrieval/days.js";
import { isTalk } from "../retrieval/talk.js";
import { asks, read } from "../retrieval/words.js";
import type { CueGroups } from "./proactive_injector.js";
import { CLOCK, flat, nameOf, namesOnly, PASSED, sourcesOf, subjectOf, wordsBeside } from "./prompt_subject.js";

const WHOLE_CHARS = 400;
const LETTER_CHARS = 300;
const ALSO_WHOLE_CHARS = 1_000;
const MAX_PARTS = 16;
const MAX_QUESTIONS = 8;
const MAX_ERRORS = 8;
const MOST_TOLD = 40, LINE_CHARS = 400;
const MAX_NAMES = 12;
const NAMES_CHARS = 80;
const MIN_PART_CHARS = 15;
const PART_CHARS = 60;
const MAX_PART_CHARS = 200;
const END_CHARS = 100_000;

const WEEKDAY = "(?:(?:mon|tue|wed|thu|fri|sat|sun|lun|mar|mer|jeu|ven|sam|dim|mié|jue|vie|sáb|gio|sab|dom|seg|ter|qua|qui|sex|maa|din|woe|don|vri|zat|zon)\\p{L}*(?:-feira)?|(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch|mo|di|mi|do|fr|sa|so)";
const MONTH = "(?:jan|feb|fév|fev|mar|mär|maa|mrt|apr|avr|abr|may|mai|mei|mag|jun|juin|giu|jul|juil|lug|aug|août|ago|sep|set|oct|okt|ott|out|nov|dec|dez|déc|dic|ene|gen)\\p{L}*\\.?";
const DAY = `(?:${WEEKDAY}\\.?,? )?(?:\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{2,4}|${MONTH} {1,2}\\d{1,2}(?:,? \\d{4})?|\\d{1,2}[./ ]+(?:de )?${MONTH}[,/ ]+(?:de )?\\d{4})`, ZONE = "(?: ?(?:Z|UTC|GMT|CES?T|[ECMP][SD]T|[+-]\\d{2}:?\\d{2})\\b)?", HALF = "(?: ?[ap]\\.?m\\b\\.?)?";
const CLOCK_OF = (time: string): string => `(?<![\\p{L}\\p{N}.-])${DAY}(?:T|:|,? +(?:at |um |à |às |a las |alle (?:ore )?|om |kl\\.? )?)${time}${HALF}${ZONE}(?![\\p{L}\\p{N}])`;
const TICKS = CLOCK_OF("\\d{1,2}:\\d{2}:\\d{2}(?:[.,]\\d+)?"), WHEN = new RegExp(`\\[\\s*${TICKS}\\s*\\]|\\(\\s*${TICKS}\\s*\\)|${TICKS}`, "giu"), MINUTES = CLOCK_OF("\\d{1,2}[:.h]\\d{2}");
const BRACKETS = new RegExp(`\\[\\s*${MINUTES}\\s*\\]`, "giu");
const timeless = (text: string): string => text.replace(WHEN, " ").replace(BRACKETS, " ");
const BEGINS = new RegExp(`^[\\s\\[(]*${MINUTES}[\\])]?`, "iu"), clockless = (text: string): string => timeless(text).replace(BEGINS, " ").replace(CLOCK, " ");
const MOST_APPOINTMENTS = 50;
function clocksIn(text: string): string[] {
  const all = text.split("\n").flatMap((l) => BEGINS.exec(l)?.[0] ?? []), begin = all.length > MOST_APPOINTMENTS ? all : all.filter((clock) => !isAhead(clock));
  return begin.length > 1 ? [...new Set(begin.map(flat))].sort((a, b) => b.length - a.length) : [];
}

const HEAD = /^[>\s*]*(?:from|to|cc|bcc|reply-to|sent|date|von|an|gesendet|datum|de|à|a|para|envoyé|enviad[oa](?: em| el)?|fecha|data|da|inviato|van|aan|verzonden)[\s*]*:/i, SENT = new RegExp(`^[>\\s*]*(?:sent|date|gesendet|datum|envoyé|enviad[oa](?: em| el)?|fecha|data|inviato|verzonden)[\\s*]*:[\\s*]*${MINUTES}`, "iu"), SUBJECT = /^[>\s*]*(?:subject|betreff|objet|asunto|assunto|oggetto|onderwerp)[\s*]*:/i;
const ON = /^[>\s]*(?:on|am|le|el|il|op|em|den|w)\s.{0,200}\d[:.h]\d{2}(?!\d)(?:\s?[ap]\.?m\b\.?|\s?uhr)?/i;
const WROTE = /(?<!\p{L})(?:wrote|a écrit|escribió|ha scritto|escreveu|napisał(?:\(?a\)?)?|pisze|(?:schrieb|schreef|skrev)(?!\p{L}).{0,120}|hat\s.{0,120}\sgeschrieben)\s?:\s*$/iu, BY = /^[>\s*]*(?:from|von|de|da|van)[\s*]*:/i, FOR = /^[>\s*]*(?:to|cc|an|à|a|para|aan)[\s*]*:/i;
const WRITER_CHARS = 400;
const nameIn = (line: string, by: RegExp): string => (by.test(line) || (by === BY && ON.test(line)) ? flat(line.replace(by, " ").replace(ON, " ").replace(/(?<!\p{L})(?:schrieb|schreef|skrev|hat|geschrieben)(?!\p{L})/giu, " ").replace(WROTE, " ").replace(/<[^>]*>|\S+@\S+|["'*,:()]/g, " ")) : "");
const MOST_PEOPLE = 4;
function isAddress(line: string, theirs: ReadonlySet<string>, first: boolean): boolean {
  const words = line.slice(0, WRITER_CHARS).toLowerCase().match(/[\p{L}\p{M}\p{N}'’-]+/gu) ?? [];
  return words.length > 0 && words.length <= 5 && (words.every((w) => theirs.has(w)) || (first && theirs.has(words.at(-1)!) && /[,!:]\s*$/.test(line)));
}
const NEAR = 2;
function headless(text: string): readonly [text: string, people: readonly string[], mail: boolean] {
  const lines = text.split("\n"), kind = lines.map((l) => HEAD.test(l) || SUBJECT.test(l)), out = new Set<number>();
  for (const [i, line] of lines.entries()) {
    if (ON.test(line) && WROTE.test(line)) out.add(i);
    else if (ON.test(line) && WROTE.test(lines[i + 1] ?? "")) out.add(i).add(i + 1);
    if (out.has(i) || !SENT.test(line) || isAhead(line)) continue;
    const head = [i];
    for (const way of [-1, 1]) for (let last = i, k = i + way; k >= 0 && k < lines.length && Math.abs(k - last) <= NEAR; k += way) if (kind[k]) head.push((last = k));
    if (head.length > 1) for (const k of head) if (!SUBJECT.test(lines[k]!)) out.add(k);
  }
  const names = [BY, FOR].flatMap((by) => [...out].sort((a, b) => a - b).map((i) => nameIn(lines[i]!.slice(0, WRITER_CHARS), by))).filter((name) => /\p{L}{2}/u.test(name));
  const theirs = new Set(names.flatMap((name) => name.toLowerCase().split(" ")));
  let first = false;
  const left = lines.map((line, i) => {
    if (out.has(i)) first = true;
    if (out.has(i) || kind[i] || !/\p{L}/u.test(line)) return out.has(i) ? "" : line;
    const address = isAddress(line, theirs, first);
    first = false;
    return address ? "" : line;
  }).join("\n");
  return out.size > 0 && /\p{L}{2}/u.test(left) ? [left, names, true] : [text, [], false];
}
const COLORS = /\u001b\[[\d;?]*[A-Za-z]/g, LEFT_COLORS = /\[(?:\d{1,3}(?:;\d{1,3})*)?m/g;
const ends = (text: string): string => (text.length > 2 * END_CHARS ? `${text.slice(0, END_CHARS)}\n${text.slice(-END_CHARS)}` : text);

function selected(text: string): string {
  const end = "This may or may not be related to the current task.";
  const all = text.trim();
  return (all.endsWith(end) ? all.slice(0, -end.length) : all).replace(/^The user selected [^\n]*:\n/, "");
}

const fileIn = (kind: RegExp) => (text: string): string => kind.exec(text.trimStart().slice(0, 1_500))?.[1] ?? "";
const MARKS = [
  { open: "<pasted_content", close: "</pasted_content", inside: (text: string): string => text, file: (): string => "" },
  { open: "<ide_selection>", close: "</ide_selection>", inside: selected, file: fileIn(/^The user selected [^\n]*? from ([^\n]+):\n/) },
  { open: "<ide_opened_file>", close: "</ide_opened_file>", inside: (): string => "", file: fileIn(/^The user opened the file ([^\n]+?) in the IDE\./) },
] as const;

export function typedAndPasted(prompt: string): readonly [typed: string, pasted: string] {
  const { typed, pasted } = readMarks(prompt);
  return [typed, pasted];
}

function readMarks(prompt: string): { readonly typed: string; readonly pasted: string; readonly files: readonly string[] } {
  const typed: string[] = [], pasted: string[] = [], files = MARKS.map(() => "");
  const next = MARKS.map((m) => prompt.indexOf(m.open));
  for (let at = 0; ; ) {
    let k = -1;
    for (const [i, from] of next.entries()) if (from >= 0 && (k < 0 || from < next[k]!)) k = i;
    if (k < 0) return { typed: [...typed, prompt.slice(at)].join("\n"), pasted: pasted.join("\n"), files };
    const mark = MARKS[k]!, open = next[k]!;
    const text = prompt.indexOf(">", open) + 1;
    const close = text === 0 ? -1 : prompt.indexOf(mark.close, text);
    const end = close < 0 ? 0 : prompt.indexOf(">", close) + 1;
    if (end === 0) {
      next[k] = -1;
      continue;
    }
    typed.push(prompt.slice(at, open));
    pasted.push(mark.inside(prompt.slice(text, close)));
    files[k] ||= mark.file(prompt.slice(text, close));
    at = end;
    for (const [i, from] of next.entries()) if (from >= 0 && from < at) next[i] = prompt.indexOf(MARKS[i]!.open, at);
  }
}

const linkWords = (text: string): string =>
  text.replace(/\b\w{1,20}:\/\/[^\s<>"')\]]+/g, (link) => link.replace(/^\w+:\/\//, "").replace(/%([2-7][0-9A-Fa-f])/g, (_, code: string) => String.fromCharCode(parseInt(code, 16))).split(/[/?#&=+:\s]+/).filter((w) => w !== "" && w.length <= 40).slice(0, 16).join(" "));

function isWords(text: string): boolean {
  const letters = text.match(/[\p{L}\p{M}\s.,!?'’-]/gu)?.length ?? 0;
  const signs = text.match(/[{}()[\]=;<>|\\]/g)?.length ?? 0;
  return /\p{L}{2}/u.test(text) && letters >= 0.8 * [...text].length && signs < Math.max(3, text.length / 25);
}

const isSentence = (text: string): boolean => /[^.][.?!]$/.test(text) && (text.match(/\p{L}{2,}/gu)?.length ?? 0) >= 4;
const isShort = (text: string): boolean => text.length <= 40 && !/[{}()[\]=;<>|\\]/.test(text) && /\p{L}{2}/u.test(text);

const ERROR_SIGN = /^\W*[✖✗✘❌]|(?:Error|Exception|Failure)\b|\b(?:ERROR|ERR|FATAL|CRITICAL|FAIL|FAILED|PANIC)\b|\b(?:error|fatal|panic|exception)\b["']?\s*[:[(,]|\berror\s+[A-Z]*\d|\b(?:E[A-Z]{4,}|[A-Z]{1,4}\d{3,5})\b/;
const ERROR_WORD = /(?:errors?|exception)\b|\bexit(?:ed with)? (?:code|status):? *[1-9]|\b(?:fatal|panic|fault|crash(?:ed|es)?|fail(?:ed|ures?|s|ing)?|denied|refused|rejected|blocked|aborted|killed|disabled|invalid|unknown|unexpected|undefined|unauthorized|forbidden|exceeded|conflict|already in use|already exists|timed? ?out|too many|not found|no such|cannot|can't|could not|couldn't|unable to)\b/i;
const SOMEBODY = /\b(?:I|we|you|he|she|they|my|our|your|his|her|their|me|us|him|them|please)\b/i;
const BAD = new RegExp("\\b(?:expired|missing|problem|warning|not (?:allowed|supported|available|permitted|accessible|installed|configured|running|ready|responding|recogni[sz]ed|known|defined)|no (?:response|route)|unresponsive|(?:reset|closed) by|broken pipe|interrupted|disconnected|jam(?:med)?|core dumped|unhandled|uncaught|unresolved|insufficient|incompatible|unhealthy|degraded|evicted|rate limit|mismatch\\w*|corrupt\\w*|unsupported|unavailable|unreachable|undeliverable|violat\\w+|overflow\\w*|exhausted|deadlock\\w*|truncated|malformed|illegal|revoked|stale|"
  + "out of (?:memory|space)|no space)\\b|(?:BackOff|ImagePull|OOMKilled)\\b|(?<!\\p{L})(?:fehler\\p{L}*|\\p{L}+fehler|fehlgeschlagen|fehlt|ungültig\\p{L}*|abgebrochen|verweigert|gesperrt|(?:kann|konnte) nicht|nicht (?:gefunden|möglich|erlaubt|verfügbar|unterstützt|bereit)|(?:antwortet|reagiert) nicht|erreur\\p{L}*|échec|échoué\\p{L}*|introuvable|refusée?|impossible|invalide|ne répond (?:pas|plus)|"
  + "fallo|falló|no se (?:pudo|puede|encuentra|encontró)|(?:no|não|non) (?:responde|risponde)|denegado|erro|falha|falhou|não (?:foi possível|encontrad\\p{L}*)|errore|impossibile|non (?:trovato|riuscit\\p{L}*)|negato|fout\\p{L}*|mislukt|niet gevonden|reageert niet|geweigerd|ошибк\\p{L}*|не удалось|не найден\\p{L}*|отказано|błąd\\p{L}*|nie (?:można|znaleziono)|fejl|virhe|hata|chyba|помилка)(?!\\p{L})"
  + "|エラー|失敗|例外|できません|見つかりません|错误|失败|异常|无法|錯誤|無法|오류|실패", "iu"), STATUS = /\b[45]\d\d \(?\p{Lu}\p{Ll}+/u;
const PERSON = /\b(?:I|we|he|she|they|my|our|his|her|me|us|him)\b/i;

const CODE = /[{}]$|^[\])}<$]|=>|^at \S+ \(|^at (?=\S*[./])\S+:\d|^File "/;
const LIKE_CODE = /^\S+:$|\w\(|\w_\w|[a-z][A-Z]|\w\.[A-Za-z_]|\w=\S|[A-Za-z_]:\S|\w["']:/;
const STATEMENT = /^(?:return|const|let|var|def|class|function|import|from|if|for|while|try|catch|except|raise|throw|else|elif|case|switch|public|private|protected|static|func|fn|impl|use|package|export|async|await|yield|with|select|where|insert|update|delete|create|alter)\b.*(?:[;{}[\]=<>_]|:$|\w\()|^(?:return|break|continue|pass|end|fi|done)\b(?: \S+)?;?$/i;
const HANDLES = /^(?:raise|throw|except|catch|return|if|\/\/|#(?!\d)|[})])|;$/;
const PROSE = /[.?!]$|[.?!…]\s+\p{Lu}/u;
const HEADER = /^(?:(?:From|To|Cc|Bcc|Reply-To|Von|An|De|À|Para)\s?:.*@|(?:Sent|Date|Gesendet|Datum|Envoyé|Enviado)\s?:.*\d)/iu;
const ITEM = /^(?:[-*•]|\d{1,3}[.)])\s+(?![\w-]+:(?:\s|$))\S+\s+\S+\s+\S/;

const isError = (text: string, logged = LOG.test(text)): boolean =>
  /\p{L}{2}/u.test(text) && !HANDLES.test(text) &&
  (ERROR_SIGN.test(text) || (ERROR_WORD.test(text) && !/\?$/.test(text) && (logged || (!SOMEBODY.test(text) && !CODE.test(text) && !STATEMENT.test(text)))));

const codeSign = (line: string): 0 | 1 | 2 => {
  if (line === "" || LOG.test(line) || isError(line)) return 0;
  if (CODE.test(line)) return 2;
  if (PROSE.test(line)) return 0;
  return !isWords(line) ? (isShort(line) ? 1 : 2) : !ITEM.test(line) && (LIKE_CODE.test(line) || STATEMENT.test(line)) ? 1 : 0;
};

const KEYWORDS = new Set("const let var function return import from export class async await for while def self this new else true false null undefined unknown none type string number boolean public private static void int the and not try except raise with select where order limit".split(" "));
function codeNames(lines: readonly string[]): string[] {
  const out: string[] = [];
  let names = new Set<string>(), length = 0;
  const add = (): void => {
    if (names.size > 0) out.push([...names].join(" "));
    names = new Set();
    length = 0;
  };
  for (const line of lines) {
    for (const [name] of namesOnly(timeless(line)).matchAll(/[\p{L}_][\p{L}\p{M}\p{N}_-]*(?:\.[\p{L}_][\p{L}\p{M}\p{N}_-]*)*/gu)) {
      if (name.length < 3 || name.length > MAX_PART_CHARS || KEYWORDS.has(name.toLowerCase()) || names.has(name)) continue;
      names.add(name);
      length += name.length + 1;
      if (length > 2 * NAMES_CHARS) add();
    }
    if (length > NAMES_CHARS) add();
  }
  add();
  return out;
}

const BEFORE = /^#\d+ (?:\d+\.\d+ )?|^\p{Lu}\p{L}{2} +\d{1,2} \d{2}:\d{2}:\d{2} \S+ [^\s:]+: /u;
const ENDING = new RegExp([
  "\\bexit(?:ed with)?[ -](?:code|status):? *[12]\\b", "\\bexit-code\\b", "\\bnon-?zero exit", "did not complete successfully", "\\bELIFECYCLE\\b", "\\bstatus[ =]\\d/", "\\*\\*\\*",
  "\\b(?:job|build|command|script|step|task|pipeline|tests?) failed(?:\\W*$|[:,(]| with\\b| in \\d| because of webpack)", "\\bbuild failure\\b", "\\bfinished: ", "\\bfailed (?:to (?:solve|start|compile|build|execute)|with result|at the)\\b",
  "\\b\\d+ (?:previous )?(?:failed|errors?|failures?|problems?)\\b", "\\b(?:fail(?:ed|ures?)?|errors):? \\d+\\b", "^\\W*(?:there were |summary of all )?failing tests\\W*$", "\\btest result: ", "^[^\\p{L}\\p{N}]*(?:failures?|errors?|exceptions?|fatal|failed|fail)[^\\p{L}\\p{N}]*$",
].join("|"), "iu");
const NPM = /^npm (?:ERR!|error)(?: |$)/;
const CLOCKED = /^.{0,60}?(?:\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{2}:\d{2}|\b\d{2}:\d{2}:\d{2}\b)/;
const LOG = /^\W*(?:\d{1,2}:\d{2}|\d{4}[-/]\d{2}[-/]\d{2})|^.{0,60}?(?:\d{4}[-/]\d{2}[-/]\d{2}T\d{2}:\d{2}|\b\d{2}:\d{2}:\d{2}\b)/;
const ANNOUNCES = /^(?:.{0,60}\b(?:ERROR|FATAL|FAILED|PANIC)|[^\p{L}\p{N}]*(?:[Ee]rror|[Ee]xception|[Ff]ailure|[Ff]atal|EXCEPTION|FAILURE))[^\p{L}\p{N}]*$/u;
function badLines(lines: readonly string[]): string[] {
  const ending = (line: string): boolean => ((bare) => bare.length <= PART_CHARS && ENDING.test(bare))(flat(clockless(line)));
  const said = lines.map((l) => flat(l.slice(0, LINE_CHARS)).replace(NPM, ""));
  const bad = said.filter((l, i) => !PASSED.test(l) && !ending(l) && ((i > 0 && ANNOUNCES.test(said[i - 1]!) && isWords(l) && l.length >= MIN_PART_CHARS) || isError(l) || ((ERROR_WORD.test(l) || BAD.test(l) || STATUS.test(l)) && !SOMEBODY.test(l) && !/[?？؟]\W*$/.test(l))));
  const all = new Map<string, string>();
  for (const line of bad.map((l) => flat(clockless(namesOnly(l).replace(BEFORE, ""))))) {
    const same = line.replace(/\b[0-9a-f-]*\d[0-9a-f-]*\b/gi, "0");
    if (!all.has(same)) all.set(same, line);
  }
  const some = new Set(inward([...all.values()]).slice(0, MOST_TOLD));
  return [...all.values()].filter((line) => some.has(line));
}
const errorWords = (text: string): string => flat(clockless(namesOnly(text).replace(BEFORE, "")).replace(/[{}[\]"\\|=]+/g, " "));

function pieces(text: string): string[] {
  const out: string[] = [];
  for (let rest = text; rest !== ""; ) {
    const head = rest.length <= MAX_PART_CHARS ? rest : rest.slice(0, MAX_PART_CHARS + 1).replace(/\s\S*$/, "").slice(0, MAX_PART_CHARS);
    out.push(head);
    rest = rest.slice(head.length).trimStart();
  }
  return out;
}

const inward = (parts: readonly string[]): string[] => [...new Set(parts.flatMap((_, i) => [parts[parts.length - 1 - i]!, parts[i]!]))];

function partsOf(text: string, mail: boolean): { readonly parts: string[]; readonly errors: string[]; readonly code: string[]; readonly program: boolean } {
  const parts: string[] = [], errors: string[] = [], code: string[] = [];
  let part = "";
  const kinds = new Set<string>();
  const isNew = (words: string): boolean => !/\d/.test(words) || kinds.size < kinds.add(words.replace(/\d+/g, "0")).size;
  const add = (atLeast: number): void => {
    if (part === "" || part.length < atLeast) return;
    if (isNew(part)) parts.push(...pieces(part));
    part = "";
  };
  const written = text.split("\n").map((l) => flat(l).replace(NPM, ""));
  const inBulk = (kind: RegExp, atLeast: number, sure = kind): ((line: string) => boolean) => { const some = written.filter((l) => kind.test(l)), many = some.length >= atLeast && some.some((l) => sure.test(l)); return (line) => many && kind.test(line); };
  const isHead = inBulk(HEADER, 2, /@/), isPassed = inBulk(PASSED, 2), isLogged = inBulk(CLOCKED, 3);
  const lines = written.map((l) => (isHead(l) || isPassed(l) ? "" : l));
  const signs = lines.map(codeSign);
  let program = mail || written.some((l) => isHead(l) || isPassed(l) || isLogged(l));
  for (const [i, line] of lines.entries()) {
    if (signs[i] === 2 || (signs[i] === 1 && ((signs[i - 1] ?? 0) > 0 || (signs[i + 1] ?? 0) > 0))) {
      add(1);
      code.push(line);
      program = true;
      continue;
    }
    const logged = LOG.test(line), leftOut = isLogged(line);
    for (const sentence of line.split(SENTENCES).flatMap(pieces)) {
      const error = isError(sentence, logged) ? errorWords(sentence) : "";
      if (error !== "" || !(isWords(sentence) || (!leftOut && (isSentence(sentence) || isShort(sentence))))) {
        add(1);
        if (error !== "" && isNew(error)) errors.push(error);
        if (error === "" && !leftOut) code.push(sentence);
        continue;
      }
      const words = namesOnly(sentence);
      part = part === "" ? words : `${part} ${words}`;
      add(PART_CHARS);
    }
    if (isWords(line) || !isShort(line)) add(MIN_PART_CHARS);
  }
  add(1);
  return { parts, errors, code, program };
}

const LEVEL = /^\W*(?:INFO|DEBUG|WARN(?:ING)?|NOTICE|TRACE|VERBOSE)\b/i;

function spoken(text: string, parts: readonly string[], program: boolean): readonly [said: string, others: readonly string[]] {
  const all = text.split("\n").map(flat).filter((l) => l !== "").flatMap((l) => l.split(SENTENCES));
  const kind = (s: string): string => s.replace(/\d+/g, "0"), opening = all[0] ?? "", like = kind(opening);
  const opens = opening.length <= MAX_PART_CHARS && !LEVEL.test(opening) && (parts[0] ?? "").startsWith(namesOnly(opening)) && !all.some((s, i) => i > 0 && kind(s) === like);
  const own = all.map((s, i) => (i === 0 && opens ? nameOf(s) || s : (isWords(s) && (/[?？؟]$/.test(s) || (program ? PERSON : SOMEBODY).test(s))) ? s : ""));
  const others = all.map((s, i) => (own[i] === "" ? s : ""));
  if (program) return [own.filter((s) => s !== "").join(" "), others];
  if (own.some((s) => s !== "") && !own.some((s) => namesOnly(s) !== s)) {
    const about = subjectOf(others), last = about.split(" ").at(-1)!;
    if (about !== "") own.splice(Math.max(0, others.findIndex((s) => s.includes(last))), 0, about);
  }
  const said = own.filter((s) => s !== "");
  return [said.length > 1 || (said.length === 1 && namesOnly(said[0]!) !== said[0]) ? said.join(" ") : "", []];
}

function telling(parts: readonly string[], most = MAX_PARTS): readonly string[] {
  const questions = inward(parts.filter((p) => /[?？؟]/.test(p))).slice(0, MAX_QUESTIONS);
  return [...new Set([...questions, ...inward(parts)])].slice(0, most);
}

function dateless(cues: CueGroups, clocks: readonly string[]): CueGroups {
  const no = (cue: string): string => {
    const left = flat(clocks.reduce((rest, clock) => rest.replaceAll(clock, " "), timeless(cue)));
    return left === cue || /\p{L}{2}/u.test(left) ? left : cue;
  };
  const says = (cue: string): boolean => (cue.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) > 1;
  const groups = cues.groups.map((group) => {
    const all = group.map(no), some = all.filter((cue, i) => cue === group[i] || says(cue));
    return some.length > 0 ? some : all;
  });
  return { ...cues, groups, ...(cues.first !== undefined ? { first: no(cues.first) } : {}), ...(cues.whole !== undefined ? { whole: no(cues.whole) } : {}), ...(cues.inside !== undefined ? { inside: no(cues.inside) } : {}), ...(cues.told !== undefined ? { told: cues.told.map(no) } : {}) };
}

const MAX_SAID = 120;
const asksWhat = (text: string): boolean => asks(text) || daysAsked(text).length > 0;

function wants(text: string): Pick<CueGroups, "wants"> {
  const all = text.split("\n").map(flat).flatMap((l) => l.split(SENTENCES)).filter((s) => s !== "");
  const last = (is: (s: string) => boolean): string | undefined => { let i = all.length - 1; while (i >= 0 && !is(all[i]!)) i--; return all[i]; };
  const wanted = last((s) => /[?？؟]$/.test(s) && asks(s)) ?? last(asks), names: string[] = [];
  if (wanted === undefined) return {};
  for (const name of new Set(all.filter((s) => s !== wanted).join(" ").split(/[^\p{L}\p{M}\p{N}_-]+/u))) if (names.length < MAX_SAID && read(name).some((x) => x.tells)) names.push(name);
  return names.length === 0 ? {} : { wants: { text: namesOnly(wanted), names } };
}

const from = (lines: readonly string[]): Pick<CueGroups, "from"> => {
  const names = sourcesOf(lines);
  return names.size > 0 ? { from: names } : {};
};

export function promptCues(prompt: string): CueGroups {
  const marks = readMarks(prompt.replace(COLORS, "").replace(/\[(?:0|39)?m/.test(prompt) ? LEFT_COLORS : COLORS, "")), [, selection = "", opened = ""] = marks.files;
  const only = marks.typed.trim() === "";
  const [typed, mine, mail] = headless(ends(only ? marks.pasted : marks.typed)), [pasted, theirs, letters] = only ? ["", [], false] as const : headless(ends(marks.pasted));
  const line = flat(namesOnly(typed));
  const short = line.length <= WHOLE_CHARS, one = short && typed.trim().split("\n").length === 1;
  const { parts, errors, code, program } = one ? { parts: line === "" ? [] : [line], errors: [], code: [], program: false } : partsOf(typed, mail);
  const beside = partsOf(pasted, letters);
  const named = [...errors, ...beside.errors], told = named.filter((e) => !ENDING.test(e));
  const own = one || (short && !program && errors.length === 0);
  const names = own && pasted === "" ? [] : codeNames(code);
  const all = telling(parts), words = all.filter((part) => !isTalk(part));
  const [says, others] = own ? [typed, []] : spoken(typed, parts, program || errors.length > 0), said = flat(linkWords(says));
  const long = said.length > WHOLE_CHARS;
  const asked = said !== "" && !long ? said : pasted !== "" || one || long ? all[0] ?? "" : "", lines = pasted !== "" ? pasted.split("\n") : others;
  const about = selection !== "" ? selection : subjectOf(lines, pasted !== "" ? "their beginning" : "");
  const found = selection !== "" || lines.some((l) => l !== ""), hint = !found && one && opened !== "";
  if (!found && named.length === 0 && code.length === 0 && isTalk(typed)) return { groups: [] };
  const alone = said === "" || long || (all.length === 1 && all[0] === said) ? {} : { first: said };
  let letter = "";
  if (!hint && !beside.program && beside.errors.length === 0 && beside.code.length === 0 && !asksWhat(asked)) for (const part of beside.parts) {
    if (letter.length + part.length > LETTER_CHARS) break;
    letter += `${part} `;
  }
  const first = (!found && !hint && !long) || asked === "" ? alone
    : { tells: asksWhat(asked), first: flat(`${letter}${namesOnly(asked)}`), beside: wordsBeside(long ? typed : asked, hint ? [opened] : lines, hint ? "" : about), ...(hint ? { hint } : from(selection !== "" ? [selection, ...lines] : lines)) };
  const groups = [words, telling(told.length > 0 ? told : named, MAX_ERRORS), telling(beside.parts), telling([...names, ...codeNames(beside.code)], MAX_NAMES)].filter((g) => g.length > 0);
  if (short && line !== "" && groups.length === 0) groups.push([line]);
  const message = pasted === "" && selection === "" && !program && errors.length === 0 ? wants(typed) : {};
  const bad = badLines([...typed.split("\n"), ...pasted.split("\n")]);
  const question = message.wants?.text ?? all[0] ?? "", inside = { ...(asksWhat(question) ? { inside: question } : {}), ...(bad.length > 0 ? { told: bad } : {}), ...(named.length > 0 ? { wrong: [words, named].filter((g) => g.length > 0).length - 1 } : {}) };
  const when = clocksIn(`${typed}\n${pasted}`);
  const people = [...new Set([...mine, ...theirs])].slice(0, MOST_PEOPLE), of = people.length > 0 ? { people } : {};
  if (short) return dateless({ ...of, ...first, ...message, ...inside, ...(own && pasted === "" && (one ? message.wants !== undefined : words.length > 1) ? { around: wordsBeside(typed, [], ""), ...from(typed.split("\n")) } : {}), groups, ...(one ? {} : { whole: line, alone: true }) }, when);
  const whole = parts.join(" ");
  return dateless({ ...of, ...first, ...message, ...inside, groups, ...(groups.length === 1 && parts.length > 1 && whole.length <= ALSO_WHOLE_CHARS ? { whole } : {}) }, when);
}
