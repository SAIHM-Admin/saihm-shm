import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { SOURCE_KEYS, describeDocument, listedUnder, parseFrontmatter } from "../adapter/frontmatter.js";
import { markdownSelection, selectsEntry, selectsSize } from "../adapter/markdown_files.js";
import { buildCorrectionsContext } from "../answer/context.js";
import { modelSafeText } from "../cli/recall.js";
import { DEFAULT_RECIPE } from "../levers/recipes.js";
import { nameKey } from "../retrieval/replaced.js";
import { ErasedByAnyone } from "../erasure/erased_here.js";
import { MadeFrom, calledIn, madeFrom } from "../service/made_from.js";
import { SessionRecipes, type InEffect } from "../service/session_recipes.js";
import { writeFileAtomic } from "../store/atomic_write.js";
import { homeBefore, publishedAs } from "./down_notice.js";
import type { Brief } from "./client.js";
import { STOPPED } from "./start_service.js";
import { HELPER_TOLD_BYTES, MOST_TOLD_BYTES, type Began } from "./session_start_event.js";

export const NOT_NOTES: readonly string[] = ["MEMORY.md"];

export const isCorrection = (type: string | undefined, kind: string | undefined): boolean => type === "feedback" || kind === "directive";
const ENDED = "closed|ended|superseded|replaced|obsolete|outdated|deprecated|archived|expired|withdrawn|retired|inactive|cancell?ed|resolved|done";
const HOLDS = "open|active|current|valid|in force|in effect|effective|in use|accepted|approved|adopted|agreed|confirmed|published|final|permanent|standing|ongoing|live|on|yes|true|aktiv|gültig|offen|in kraft|activ[ao]|vigente|actif|valide|en vigueur|attiv[ao]|in vigore|ativ[ao]|em vigor|actief|geldig|v\\d+(?:\\.\\d+)*|\\d+(?:\\.\\d+)+";
const isOne = (words: string): ((status: string) => boolean) => {
  const all = new RegExp(`^(?:${words})(?:[\\s,(]*(?:on |since )?(\\d{4}-\\d\\d-\\d\\d)\\)?)?\\.?$`, "i");
  return (status) => { const its = all.exec(status); return its !== null && !(Date.parse(its[1] ?? "") > Date.now()); };
};
const isEnd = isOne(ENDED), isHold = isOne(HOLDS);
const STAMPS = /^\uFEFF?(?:[\s|,;]*[\w-]{1,40}[ \t]*[:=][ \t]*[^\s|,;]{1,200}(?=[\s|,;]|$)){1,12}[\s|,;]*$/;
function endOf(keys: ReadonlyMap<string, string>): string {
  const its = (key: string): string => (keys.get(key) ?? "").replace(/^["'\s]+|["'\s]+$/g, "").toLowerCase();
  if (/^(?:true|yes)$/.test(its("archived"))) return "archived";
  if (/^(?:false|no)$/.test(its("active"))) return "inactive";
  const day = ["expires", "expired", "valid_until"].map((key) => /^\d{4}-\d\d-\d\d/.exec(its(key))?.[0]).find((d) => d !== undefined && Date.parse(d) + 24 * 3_600_000 <= Date.now());
  return day === undefined ? "" : `expired ${day}`;
}
const NOTHING = /^["']?(?:none|null|nothing|nobody|no|false|n\/?a|-+|~|\{\s*\}|\[\s*\])?["']?$/i;

export interface Correction {
  readonly name: string;
  readonly says: string;
}

const HEAD_BYTES = 8 * 1024, LONGEST_HEAD_BYTES = 64 * 1024;
const SAYS_CHARS = 240;
const LONGEST_MS = 700;

function cut(says: string, most = SAYS_CHARS): string {
  const blank = says.lastIndexOf(" ", most - 1);
  return says.length <= most ? says : `${says.slice(0, blank > most * 0.6 ? blank : most - 1)}…`;
}
const inOneLine = (text: string): string => modelSafeText(text).replace(/\s+/g, " ").trim();

function headOf(path: string, buffer: Buffer, most: (size: number) => boolean): { readonly text: string; readonly written: number } | undefined {
  const fd = openSync(path, "r");
  try {
    const { size, mtimeMs } = fstatSync(fd), got = readSync(fd, buffer, 0, HEAD_BYTES, 0), head = buffer.toString("utf8", 0, got);
    if (!most(size)) return undefined;
    return { written: mtimeMs, text: got < HEAD_BYTES || !/^\uFEFF?---/.test(head) || /\n---[ \t]*\r?\n/.test(head) ? head : buffer.toString("utf8", 0, got + readSync(fd, buffer, got, LONGEST_HEAD_BYTES - got, got)) };
  } finally {
    closeSync(fd);
  }
}

export interface HeldNotes {
  learn(docs: readonly { readonly cellId: string; readonly from: readonly string[] }[], all: Iterable<string>): void;
  readonly any?: boolean;
  holds(cellId: string, from: readonly string[]): boolean;
}
export function madeFromIn(home: string, { env = process.env, homeDir = homedir() }: { readonly env?: Readonly<Record<string, string | undefined>>; readonly homeDir?: string } = {}): MadeFrom {
  return new MadeFrom({ home, erased: new ErasedByAnyone({ env, homeDir }), readOnly: true });
}

export interface Looked {
  readonly corrections: readonly Correction[];
  readonly held: readonly string[];
  readonly all: boolean;
}

export interface Noted {
  readonly at: number;
  readonly names: readonly string[];
}
const notedFile = (home: string): string => join(home, "corrections.json");
export const noteStarts = (home: string, folder: string, { at, names }: Noted): Promise<void> => writeFileAtomic(notedFile(home), `${JSON.stringify({ version: 1, folder, at, names })}\n`);
export function notedIn(home: string, folder: string, now: number = Date.now()): Noted | undefined {
  const its = readJson(notedFile(home));
  return its?.["version"] === 1 && its["folder"] === folder && typeof its["at"] === "number" && its["at"] <= now && Array.isArray(its["names"]) ? { at: its["at"], names: its["names"].filter((n): n is string => typeof n === "string") } : undefined;
}
const COARSE_MS = 3_000;

interface Head {
  readonly says: string;
  readonly at: number | undefined;
  readonly status: string;
  readonly ended: boolean;
  readonly correction: boolean;
  readonly older: readonly string[];
  readonly newer: readonly string[];
}
type Known = Head & { readonly at: number; readonly mark: string };
function headIn(head: string): Head {
  const { docType, stamp, label, epoch, supersedes = [] } = describeDocument(head, SAYS_CHARS + 1), line = inOneLine(label), { frontmatter, keys } = parseFrontmatter(head), stamps = STAMPS.test(head.slice(0, 2_000).split(/\r?\n/, 1)[0]!), said = inOneLine(((stamps ? stamp.status : keys.get("status")) ?? "").slice(0, 200).replace(/^["'[\s]+|["'\]\s]+$/g, "")), status = said === "" || isHold(said) ? endOf(keys) : said;
  const kind = frontmatter.size > 0 ? /^\W*(\w+)/.exec(keys.get("kind") ?? "")?.[1]?.toLowerCase() : stamps ? stamp.kind : undefined, named = inOneLine(keys.get("title") ?? keys.get("name") ?? "");
  return {
    says: line === "" ? cut(named) : label.length > SAYS_CHARS && line.length <= SAYS_CHARS ? `${line}…` : cut(line), at: epoch !== undefined ? epoch * 3_600_000 : undefined, status: cut(status, 60), ended: isEnd(status),
    correction: isCorrection(docType, kind), older: supersedes, newer: ["superseded_by", "replaced_by"].flatMap((key) => listedUnder({ keys }, key)).filter((name) => !NOTHING.test(name)),
  };
}
const MATTERS = /feedback|directive|supersede/i;
const SOURCED = new RegExp(`^[ \\t]*["']?(?:${[...SOURCE_KEYS, "free_of"].join("|").replace(/_/g, "[-_]")})["']?[ \\t]*:`, "im");
const fromOf = (text: string): readonly string[] => (SOURCED.test(text) ? madeFrom(text) : calledIn(text));
const SPEAKS = /^\uFEFF?(?:---|\S+[:=])/;

export function startNotes(notes: Iterable<{ readonly cellId: string; readonly text: string }>): readonly string[] {
  const names: string[] = [];
  for (const { cellId, text } of notes) {
    const head = text.slice(0, LONGEST_HEAD_BYTES);
    if (!SPEAKS.test(head) || !MATTERS.test(head)) continue;
    const { correction, older, newer } = headIn(head);
    if (correction || older.length + newer.length > 0) names.push(cellId);
  }
  return names.sort();
}

export function correctionsIn(dir: string, o: { readonly longestMs?: number; readonly noted?: Noted | undefined; readonly held?: HeldNotes } = {}): Looked {
  const end = performance.now() + (o.longestMs ?? LONGEST_MS), over = (): boolean => performance.now() > end, buffer = Buffer.alloc(LONGEST_HEAD_BYTES), selection = markdownSelection({ exclude: NOT_NOTES });
  const files = new Map(readdirSync(dir, { withFileTypes: true }).filter((entry) => selectsEntry(selection, entry)).map(({ name }) => [name.replace(/\.md$/i, ""), name])), ids = new Map([...files.keys()].map((id) => [nameKey(id), id]));
  const idOf = (name: string): string | undefined => { const plain = name.trim().replace(/^.*\//, "").replace(/\.md$/i, ""); return files.has(plain) ? plain : ids.get(nameKey(name)); };
  const texts = new Map<string, NonNullable<ReturnType<typeof headOf>>>(), heads = new Map<string, Known>(), after = new Map<string, Set<string>>();
  let all = true;
  const open = (id: string): ReturnType<typeof headOf> => {
    try {
      const file = texts.get(id) ?? headOf(join(dir, files.get(id)!), buffer, (size) => selectsSize(selection, size));
      if (file !== undefined) texts.set(id, file);
      return file;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") all = false;
      return undefined;
    }
  };
  const read = (id: string, plain: boolean): Known | undefined => {
    const its = heads.get(id);
    if (its !== undefined) return its;
    const file = open(id);
    if (file === undefined || (!plain && !SPEAKS.test(file.text)) || o.held?.holds(id, fromOf(file.text)) === true) return undefined;
    const head = headIn(file.text), known = { ...head, at: head.at ?? file.written, mark: createHash("sha256").update(file.text).digest("base64") };
    heads.set(id, known);
    return known;
  };
  const look = (id: string): void => {
    const head = read(id, false), replaced = (old: string | undefined, by: string | undefined): void => void (old !== undefined && by !== undefined && old !== by && after.set(old, (after.get(old) ?? new Set()).add(by)));
    for (const older of head?.older ?? []) replaced(idOf(older), id);
    for (const newer of head?.newer ?? []) replaced(id, idOf(newer));
  };
  const first = new Set(o.noted?.names.filter((id) => files.has(id))), since = o.noted === undefined ? -Infinity : o.noted.at - COARSE_MS, others: { readonly id: string; readonly came: number }[] = [];
  const time = (): boolean => !over() || (all = false);
  for (const id of first) if (time()) open(id);
  for (const [id, file] of files) {
    if (first.has(id) || !time()) continue;
    try {
      const { mtimeMs, ctimeMs } = lstatSync(join(dir, file)), came = Math.max(mtimeMs, ctimeMs);
      if (came >= since) others.push({ id, came });
    } catch {
    }
  }
  for (const { id } of others.sort((a, b) => b.came - a.came)) if (time()) open(id);
  o.held?.learn(Array.from(texts, ([cellId, { text }]) => ({ cellId, from: fromOf(text) })), files.keys());
  for (const id of [...texts.keys()]) look(id);
  const holds = (id: string): boolean => { const its = read(id, true); return its !== undefined && its.says !== "" && its.status === ""; }, known = new Map<string, boolean>();
  const stands = (id: string): boolean => {
    let its = known.get(id);
    if (its === undefined) {
      const way = new Set([id]);
      for (const one of way) {
        if ((its = holds(one))) break;
        for (const to of after.get(one) ?? []) way.add(to);
      }
      known.set(id, (its ??= false));
    }
    return its;
  };
  const inForce = (id: string): readonly string[] => {
    const way = new Set([id]), ends: string[] = [];
    let round = false;
    for (const one of way) {
      const by = [...(after.get(one) ?? [])].filter(stands);
      if (by.length === 0) ends.push(one);
      for (const to of by) {
        round ||= to === id;
        way.add(to);
      }
    }
    return ends.length > 0 ? ends : round ? [id] : [...way].slice(1);
  };
  const told = new Map<string, Correction & { readonly at: number; readonly mark: string }>();
  const tell = (id: string): void => {
    const its = read(id, true);
    if (its === undefined) return;
    const more = its.status === "" ? [] : [`status: ${its.status}`], nowhere = its.newer.filter((name) => idOf(name) === undefined);
    for (const to of [...(after.get(id) ?? [])].sort()) if (!stands(to)) more.push(`${inOneLine(to)}${read(to, true)?.status ? `, status: ${read(to, true)!.status},` : ""} is named as its replacement`);
    if (nowhere.length > 0) more.push(`superseded_by: ${cut(inOneLine(nowhere.join(", ")), 120)}`);
    const says = its.says !== "" ? its.says : inOneLine(id.replace(/[-_]+/g, " "));
    told.set(id, { name: inOneLine(id), says: more.length === 0 ? says : `${says} (${more.join("; ")})`, at: its.at, mark: its.mark });
  };
  for (const [first, { correction, ended }] of [...heads]) {
    if (!correction) continue;
    const ends = inForce(first), way = new Set(ended && ends.includes(first) ? [first] : []);
    for (const id of ends) if (!way.has(id)) tell(id);
    for (const one of way) for (const to of after.get(one) ?? []) {
      const its = read(to, true);
      if (its === undefined || its.ended || its.says === "") way.add(to);
      else tell(to);
    }
  }
  const marks = new Set<string>();
  return { corrections: [...told.values()].sort((a, b) => b.at - a.at || (a.name < b.name ? -1 : 1)).filter(({ mark }) => !marks.has(mark) && marks.add(mark)).map(({ name, says }) => ({ name, says })), held: o.held === undefined || o.held.any === false ? [] : [...files.keys()].filter((id) => o.held!.holds(id, [])).sort(), all };
}

export function inFull(corrections: readonly Correction[], most: number): number {
  let bytes = 0;
  const first = corrections.findIndex(({ name, says }) => (bytes += Buffer.byteLength(lineOf(name, says)) + 1) > most);
  return first < 0 ? corrections.length : first;
}
const lineOf = (name: string, says: string): string => `- ${says} [${name}]`;

const MOST_NAMES_BYTES = 400;

function namesOf(names: readonly string[]): string {
  let bytes = 0;
  const some = names.slice(0, 1).concat(names.slice(1).filter((name) => (bytes += Buffer.byteLength(name) + 2) <= MOST_NAMES_BYTES));
  return `${some.join(", ")}${some.length < names.length ? ` and ${names.length - some.length} more` : ""}`;
}

export function correctionsText({ corrections, all }: Omit<Looked, "held">, dir: string, whose?: string, most = MOST_TOLD_BYTES, to: "session" | "again" | "helper" = "session"): string | undefined {
  const where = modelSafeText(dir), earlier = to === "helper" ? "" : " Where an earlier list in this session has one that isn't here, open its note before you follow it: it may have changed or ended.";
  if (corrections.length === 0) return all && to !== "again" ? undefined : `${all ? `SHM found no corrections by the user in the notes in ${where} now.` : `SHM couldn't look at every note in ${where} for corrections by the user, and found none so far.`}${to === "again" ? earlier : ""}`;
  const next = inFull(corrections, most), lines = corrections.slice(0, next).map(({ name, says }) => lineOf(name, says)), left = corrections.slice(next).map(({ name }) => name);
  if (left.length > 0) lines.push(`- ${next > 0 ? `and ${left.length} older` : `${left.length} ${left.length === 1 ? "correction" : "corrections"}`}: ${namesOf(left)}`);
  return `${buildCorrectionsContext(lines.join("\n"), whose).prompt}\n${all ? "" : "Not every note was looked at. "}[name] is the note ${where}/name.md, which has the whole of it.${earlier}`;
}

export function askText(shm: string, prompts: boolean): string {
  return (
    `${prompts ? "SHM brings notes that fit with each prompt. More of them at any time" : "Notes from earlier work are in SHM"}: ${shm} recall "<question>"; with --recipe deep-recall it reads the full texts, with --recipe fast-and-lean it brings the least.` +
    (prompts ? ` ${shm} recipe <name> switches this session.` : "")
  );
}

const SOURCES_TEXT = "A note made from a SAIHM memory says so in its front matter, sources: <cell id>, and one made from such a note names the same ids. Once that memory is erased, SHM no longer shows them.";

export const heldText = (held: number, shm: string, unread?: string): string | undefined =>
  held === 0 ? undefined : unread !== undefined ? `SHM can't read SAIHM's record of erased memories on this computer (${modelSafeText(unread)}). Until it can, it shows no note that names a memory: ${held} now.` : `SHM no longer shows ${held === 1 ? "a note" : `${held} notes`}: a SAIHM memory that ${held === 1 ? "it was" : "they were"} made from has been erased. "${shm} report" names ${held === 1 ? "it, and says what you can do with it" : "them, and says what you can do with them"}.`;

export const namesIt = (index: string, note: string): boolean =>
  [note, encodeURI(note)].some((name) => [`${name}.md`, `](${name})`, `[[${name}]]`, `[[${name}|`, `[[${name}#`].some((written) => {
    for (let at = index.indexOf(written); at >= 0; at = index.indexOf(written, at + 1)) if (at === 0 || !/[\p{L}\p{N}_-]/u.test(index[at - 1]!) || !/^[\p{L}\p{N}]/u.test(written)) return true;
    return false;
  }));

export const textOf = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

export function heldForAgent(held: readonly string[], dir: string, shm: string, helper: boolean, unread?: string): string | undefined {
  if (held.length === 0) return undefined;
  if (unread !== undefined) return `SHM can't read SAIHM's record of erased memories on this computer now, so it can't tell which notes may still be used, and shows none that names a memory. ${helper ? "Don't use such a note." : "Ask the user before you use such a note."}`;
  const index = textOf(join(dir, "MEMORY.md")), named = held.filter((id) => namesIt(index, id)), n = held.length, one = n === 1, others = n - named.length, [it, its] = one ? ["it", "its line"] : ["them", "their lines"];
  if (named.length === 0) return `${n} ${one ? "note" : "notes"} in ${modelSafeText(dir)} ${one ? "was" : "were"} made from a SAIHM memory that has been erased since. Before you open a note there that SHM didn't bring, "${shm} report" says whether it is ${one ? "that one" : "one of them"}: don't use ${one ? "it" : "those"}${helper ? "" : `, and offer the user to delete ${it}`}.`;
  return `${one ? "This note was" : "These notes were"} made from a SAIHM memory that has been erased since: ${namesOf(named.map((id) => `${inOneLine(id)}.md`))}${others === 0 ? "" : `, and ${others} more that MEMORY.md doesn't name ("${shm} report" does)`}. Don't read ${it}, and use nothing of ${it} or of ${its} in MEMORY.md.${helper ? "" : ` Offer the user to delete ${one ? "the file and that line" : "the files and those lines"}.`}`;
}

export function recipeText({ recipe, own, workstream, from }: InEffect, shm: string, helper: boolean): string | undefined {
  if (recipe.name === DEFAULT_RECIPE && workstream === undefined && Object.keys(own).length === 0) return undefined;
  const levers = Object.entries(own).map(([name, value]) => `${name}=${String(value)}`).join(", "), only = workstream === undefined ? "" : `, and only notes of the workstream ${JSON.stringify(modelSafeText(workstream))} come`;
  return `${from === "all" ? "The recipe chosen for all sessions" : helper ? "The recipe of your session" : "This session's recipe"} is ${recipe.name}${levers === "" ? "" : ` (${levers})`}${only}. ${helper ? "For one question name another with --recipe; shm recipe would change it for the whole session." : `Back to the usual one: ${shm} recipe default${from === "all" ? " --all" : ""}`}`;
}

const readJson = (file: string): Record<string, unknown> | undefined => {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

export function briefFor(socket: string | undefined, { eventName, source, whose, session }: Began, { now = Date.now, packageJson, homeDir = homedir() }: { readonly now?: () => number; readonly packageJson?: URL; readonly homeDir?: string } = {}): Brief | undefined {
  if (socket === undefined || basename(socket) !== "service.sock" || basename(dirname(socket)) !== "shm") return undefined;
  const home = dirname(socket), config = readJson(join(home, "config.json")), helper = eventName === "SubagentStart";
  const prompts = (config?.["prompt"] as { readonly enabled?: unknown } | null | undefined)?.enabled !== false, most = helper ? config?.["helperMaxBytes"] ?? HELPER_TOLD_BYTES : MOST_TOLD_BYTES;
  if (config === undefined || config["brief"] === false || (!prompts && config["guidance"] !== true) || typeof most !== "number" || most === 0) return undefined;
  const dir = config["notes"], published = publishedAs(packageJson), shm = `${homeBefore(socket, homeDir)}${published === undefined ? "shm" : `npx -y ${published}`}`;
  let told: string | undefined, person: string | undefined, held: string | undefined;
  try {
    const made = madeFromIn(home, { homeDir }), looked = typeof dir === "string" ? correctionsIn(dir, { noted: notedIn(home, dir, now()), held: made }) : undefined;
    if (looked !== undefined) told = correctionsText(looked, dir as string, whose, most, helper ? "helper" : source === "startup" || source === "clear" ? "session" : "again");
    if (looked !== undefined) held = heldForAgent(looked.held, dir as string, shm, helper, made.unread);
    if (looked !== undefined && !helper && source === "startup") person = heldText(looked.held.length, shm, made.unread);
  } catch {
  }
  const recipe = recipeText(new SessionRecipes({ file: join(home, "recipes.json"), readOnly: true, now }).inEffect(session), shm, helper);
  const stopped = !helper && prompts && (source === "clear" || source === "compact") && existsSync(join(home, STOPPED));
  return { context: [told, askText(shm, !helper && prompts && !stopped) + (stopped ? ` SHM's service was stopped, so no notes come with your prompts: ${shm} start starts it, and so does the next session.` : "") + ` ${SOURCES_TEXT}`, held, recipe].filter((t) => t !== undefined).join("\n\n"), ...(person !== undefined ? { person } : {}) };
}
