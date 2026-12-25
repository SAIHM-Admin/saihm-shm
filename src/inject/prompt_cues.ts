import { asks } from "../retrieval/words.js";
import type { CueGroups } from "./proactive_injector.js";
import { CLOCK, flat, nameOf, namesOnly, PASSED, subjectOf, wordsBeside } from "./prompt_subject.js";

const WHOLE_CHARS = 400;
const LETTER_CHARS = 300;
const ALSO_WHOLE_CHARS = 1_000;
const MAX_PARTS = 16;
const MAX_QUESTIONS = 8;
const MAX_ERRORS = 8;
const MAX_NAMES = 12;
const NAMES_CHARS = 80;
const MIN_PART_CHARS = 15;
const PART_CHARS = 60;
const MAX_PART_CHARS = 200;
const END_CHARS = 100_000;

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
    for (const [name] of namesOnly(line).matchAll(/[\p{L}_][\p{L}\p{M}\p{N}_-]*(?:\.[\p{L}_][\p{L}\p{M}\p{N}_-]*)*/gu)) {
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
  "\\b\\d+ (?:previous )?(?:failed|errors?|failures?|problems?)\\b", "\\b(?:fail(?:ed|ures?)?|errors):? \\d+\\b", "^\\W*(?:there were |summary of all )?failing tests\\W*$", "\\btest result: ", "^\\W*(?:failures?|errors?|failed|fail)\\W*$",
].join("|"), "i");
const NPM = /^npm (?:ERR!|error)(?: |$)/;
const CLOCKED = /^.{0,60}?(?:\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{2}:\d{2}|\b\d{2}:\d{2}:\d{2}\b)/;
const LOG = /^\W*(?:\d{1,2}:\d{2}|\d{4}[-/]\d{2}[-/]\d{2})|^.{0,60}?(?:\d{4}[-/]\d{2}[-/]\d{2}T\d{2}:\d{2}|\b\d{2}:\d{2}:\d{2}\b)/;
const errorWords = (text: string): string => flat(namesOnly(text).replace(BEFORE, "").replace(CLOCK, " ").replace(/[{}[\]"\\|=]+/g, " "));

const SENTENCES = /(?<=[.!?…؟।])(?<! \?\?)\s+|(?<=[。！？])/u;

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

function partsOf(text: string): { readonly parts: string[]; readonly errors: string[]; readonly code: string[]; readonly program: boolean } {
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
  let program = written.some((l) => isHead(l) || isPassed(l) || isLogged(l));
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

export function promptCues(prompt: string): CueGroups {
  const read = readMarks(prompt), [, selection = "", opened = ""] = read.files;
  const only = read.typed.trim() === "";
  const typed = ends(only ? read.pasted : read.typed), pasted = only ? "" : ends(read.pasted);
  const line = flat(namesOnly(typed));
  const short = line.length <= WHOLE_CHARS, one = short && typed.trim().split("\n").length === 1;
  const { parts, errors, code, program } = one ? { parts: line === "" ? [] : [line], errors: [], code: [], program: false } : partsOf(typed);
  const beside = partsOf(pasted);
  const named = [...errors, ...beside.errors], told = named.filter((e) => !ENDING.test(e));
  const own = one || (short && !program && errors.length === 0);
  const names = own && pasted === "" ? [] : codeNames(code);
  const words = telling(parts);
  const [says, others] = own ? [typed, []] : spoken(typed, parts, program || errors.length > 0), said = flat(linkWords(says));
  const long = said.length > WHOLE_CHARS;
  const asked = said !== "" && !long ? said : pasted !== "" || one || long ? words[0] ?? "" : "", lines = pasted !== "" ? pasted.split("\n") : others;
  const about = selection !== "" ? selection : subjectOf(lines, pasted !== "" ? "their beginning" : "");
  const found = selection !== "" || lines.some((l) => l !== ""), hint = !found && one && opened !== "";
  const alone = said === "" || long || (words.length === 1 && words[0] === said) ? {} : { first: said };
  let letter = "";
  if (!hint && !beside.program && beside.errors.length === 0 && beside.code.length === 0 && !asks(asked)) for (const part of beside.parts) {
    if (letter.length + part.length > LETTER_CHARS) break;
    letter += `${part} `;
  }
  const first = (!found && !hint && !long) || asked === "" ? alone
    : { tells: asks(asked), first: flat(`${letter}${namesOnly(asked)}`), beside: wordsBeside(long ? typed : asked, hint ? [opened] : lines, hint ? "" : about), ...(hint ? { hint } : {}) };
  const groups = [words, telling(told.length > 0 ? told : named, MAX_ERRORS), telling(beside.parts), telling([...names, ...codeNames(beside.code)], MAX_NAMES)].filter((g) => g.length > 0);
  if (short && line !== "" && groups.length === 0) groups.push([line]);
  if (short) return { ...first, groups, ...(one ? {} : { whole: line, alone: true }) };
  const whole = parts.join(" ");
  return { ...first, groups, ...(groups.length === 1 && parts.length > 1 && whole.length <= ALSO_WHOLE_CHARS ? { whole } : {}) };
}
