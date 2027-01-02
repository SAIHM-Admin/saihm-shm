import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { MarkdownDirPort } from "../adapter/markdown_dir_port.js";
import { NOT_NOTES, madeFromIn, namesIt, textOf } from "../host/corrections.js";
import { madeFrom, namesSource, type HeldNote } from "../service/made_from.js";
import { readConfigFile } from "./config.js";
import { defaultSocketPath, oneLine, visibleText, type RecallIo } from "./recall.js";

const USAGE = "shm report [--json]";
const HELP = [
  `usage: ${USAGE}`,
  "",
  "Names the notes that SHM no longer shows, because a SAIHM memory that they were made from has been erased, and says what you can do with them.",
  "",
  "  --json  print JSON instead of text",
].join("\n");

interface Held extends HeldNote {
  readonly namedIn: readonly string[];
}
export interface ErasureReport {
  readonly folder: string;
  readonly notes: number;
  readonly withSources: number;
  readonly held: readonly Held[];
  readonly unknown: readonly { readonly note: string; readonly ids: readonly string[] }[];
  readonly unread?: string;
}

const MOST_IDS = 5;
export function renderReport({ folder, notes, withSources, held, unknown, unread }: ErasureReport): string {
  const word = (v: string): string => visibleText(v, false), n = held.length, one = n === 1;
  const how = ({ because, through, before, namedIn }: Held): string => [
    `${because.slice(0, MOST_IDS).join(", ")}${because.length > MOST_IDS ? ` and ${because.length - MOST_IDS} more` : ""}`,
    ...(through.length > 0 ? [`, through ${through.slice(0, MOST_IDS).map((name) => `${word(name)}.md`).join(" and ")}`] : []),
    ...(before ? [", by what stood there before, or in a note that it was made from"] : []),
    ...(namedIn.length > 0 ? [` (${namedIn.join(" and ")} names it, too, and is read with each session: look at that line)`] : []),
  ].join("");
  return [
    `${notes} ${notes === 1 ? "note" : "notes"} in ${word(folder)}; ${withSources === 0 ? "none says" : withSources === 1 ? "1 says" : `${withSources} say`} in its front matter what it was made from.`.replace(/(\d+ say) in its/, "$1 in their"),
    ...(unread !== undefined
      ? [`SAIHM's record of the erasures on this computer can't be read (${word(unread)}). Until it can, SHM shows no note that names a memory${n === 0 ? "." : ":"}`, ...held.map(({ note }) => `  ${word(note)}.md`)]
      : n === 0
      ? ["No note is held back: no memory that one of them was made from is known to be erased."]
      : [
          `SHM no longer shows ${one ? "this one" : `these ${n}`}, because a SAIHM memory that ${one ? "it was" : "they were"} made from has been erased:`,
          ...held.map((its) => `  ${word(its.note)}.md: ${how(its)}`),
          `${one ? "The file is" : "The files are"} still there. Delete ${one ? "it" : "each"}; or, once nothing of that memory is left in it, say so in the note's front matter: free_of: <cell id>. Then SHM shows it again.`,
        ]),
    ...(unknown.length === 0
      ? []
      : [
          `SHM shows ${unknown.length === 1 ? "this one" : `these ${unknown.length}`}, and can't tell whether the memory is erased, for it never was in your list while SHM looked: it was erased before, or it is somebody else's, or the id is mistyped:`,
          ...unknown.map(({ note, ids }) => `  ${word(note)}.md: ${ids.slice(0, MOST_IDS).join(", ")}${ids.length > MOST_IDS ? ` and ${ids.length - MOST_IDS} more` : ""}`),
        ]),
    "SHM can't know of a note that was made from a memory and doesn't say so, of one that no longer says so under another name, of a memory that was erased elsewhere before SHM saw your list, or of one that somebody shared with you and has erased since.",
  ].join("\n");
}

export async function runReport(argv: readonly string[], io: RecallIo & { readonly homeDir?: string } = {}): Promise<number> {
  const out = io.stdout ?? process.stdout, err = io.stderr ?? process.stderr;
  const fail = (code: number, msg: string): number => {
    err.write(`shm report: ${msg}\n`);
    return code;
  };
  try {
    let values: { json?: boolean; help?: boolean };
    try {
      ({ values } = parseArgs({ args: [...argv], options: { json: { type: "boolean" }, help: { type: "boolean", short: "h" } }, strict: true, allowPositionals: false }));
    } catch (e) {
      return fail(2, `${oneLine((e as Error).message)}; usage: ${USAGE}`);
    }
    if (values.help === true) {
      out.write(`${HELP}\n`);
      return 0;
    }
    const env = io.env ?? process.env, home = dirname(defaultSocketPath(env)), config = readConfigFile(join(home, "config.json")), folder = config.state === "ok" ? config.config.notes : null;
    if (folder === null) return fail(1, `SHM isn't set up in ${oneLine(home)}, or without a folder of notes; run shm setup`);
    const made = madeFromIn(home, { env, ...(io.homeDir !== undefined ? { homeDir: io.homeDir } : {}) }), port = new MarkdownDirPort({ dir: folder, exclude: NOT_NOTES });
    await port.readIndex();
    const notes = [...port.texts()], names = [...NOT_NOTES].map((file) => ({ file, text: textOf(join(folder, file)) }));
    made.learn(notes.map(({ cellId, text }) => ({ cellId, from: madeFrom(text) })), []);
    const held = made.heldOf(notes).map((h): Held => ({ ...h, namedIn: names.filter(({ text }) => namesIt(text, h.note)).map(({ file }) => file) }));
    const report: ErasureReport = { folder, ...(made.unread !== undefined ? { unread: made.unread } : {}), notes: notes.length, withSources: notes.filter(({ text }) => namesSource(madeFrom(text))).length, held, unknown: made.unknownOf(notes.filter(({ cellId }) => !held.some((h) => h.note === cellId))) };
    out.write(values.json === true ? `${JSON.stringify(report, null, 2)}\n` : `${renderReport(report)}\n`);
    return 0;
  } catch (e) {
    return fail(1, `the notes can't be read now (${oneLine(e instanceof Error ? e.message : String(e))})`);
  }
}
