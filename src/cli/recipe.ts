import { parseArgs } from "node:util";
import { RecipeError, SERVICE_LEVERS, SERVICE_RECIPES, leverTyped, leversOf, recipeOf } from "../levers/recipes.js";
import { askService, defaultSocketPath, describeFailure, oneLine, sessionOf, visibleText, type RecallIo } from "./recall.js";

const USAGE = "shm recipe [<name> | default] [--workstream <name>] [--lever <name>=<value>] [--all | --session <id>] [--json]";

const HELP = [
  `usage: ${USAGE}`,
  "",
  "With no name it says which recipe holds, and lists them. With one it switches to it: for the Claude Code session it runs in, from its next prompt on.",
  "",
  ...SERVICE_RECIPES.map((r) => `  ${r.name.padEnd(18)} ${r.does}`),
  "  default            back to what holds for all sessions",
  "",
  "  --workstream NAME  only notes that say thread: NAME come",
  `  --lever NAME=VALUE one lever by itself, as in --lever candidates=60 or --lever pointers=off: ${SERVICE_LEVERS.join(", ")}`,
  "  --all              for every session that has chosen none",
  "  --session ID       for that session",
  "  --json             print JSON instead of text",
].join("\n");

const told = (levers: unknown): string => Object.entries(typeof levers === "object" && levers !== null ? levers : {}).map(([name, value]) => `${name}=${value === true ? "on" : value === false ? "off" : String(value)}`).join(", ");

function setLines(levers: unknown, set: unknown): readonly string[] {
  const has = (v: unknown, key: string): number | undefined => (typeof v === "object" && v !== null ? (v as Record<string, unknown>)[key] : undefined) as number | undefined, items = has(set, "items"), bytes = has(set, "bytes");
  const its = [...(typeof items === "number" && has(levers, "items") !== undefined ? [`${items} ${items === 1 ? "note" : "notes"}`] : []), ...(typeof bytes === "number" && has(levers, "tokens") !== undefined ? [`${bytes} bytes`] : [])];
  return its.length === 0 ? [] : [`With a prompt at most ${its.join(" and ")} come, because that was set for all sessions (shm setup --prompt-max-items, --prompt-max-bytes; default clears it).`];
}

export function renderRecipe(r: Readonly<Record<string, unknown>>, o: { readonly switched: boolean; readonly session: boolean }): string {
  const word = (v: unknown): string => (typeof v === "string" ? visibleText(v, false) : ""), levers = told(r["levers"]), stream = word(r["workstream"]);
  const shared = o.switched && o.session && r["from"] === "all";
  const whose = shared ? "this session goes by what was chosen for all sessions again," : o.switched ? (o.session ? "this session's recipe is now" : "the recipe of every session that has chosen none is now") : r["from"] === "session" ? "this session's recipe is" : r["from"] === "all" ? "the recipe chosen for all sessions is" : "the recipe is";
  return [
    `SHM: ${whose} ${word(r["title"])} (${word(r["recipe"])}): ${word(r["does"])}.`,
    ...(levers !== "" ? [`Its levers: ${levers}.`] : []),
    ...(stream !== "" ? [`Only notes of the workstream ${JSON.stringify(stream)} come${r["noNotes"] === true ? `, and no note says thread: ${stream} now, so none does` : ""}; shm recipe --workstream ""${o.session && !shared && r["from"] !== "all" ? "" : " --all"} ends that.`] : []),
    ...setLines(r["levers"], r["promptsSet"]),
    ...(o.switched ? [`${o.session ? "The notes with your next prompts come by it, and shm recall goes by it at once, for the session's helpers, too. Give the shm_recall tool the recipe with each call." : "Sessions that chose one keep theirs."}${r["recipe"] === "balanced" ? "" : ` Back to the usual one${shared ? ", for all of them" : ""}: shm recipe ${o.session && !shared ? "default" : "default --all"}`}`] : []),
  ].join("\n");
}

export async function runRecipe(argv: string[], io: RecallIo = {}): Promise<number> {
  const out = io.stdout ?? process.stdout, err = io.stderr ?? process.stderr;
  const fail = (code: number, msg: string): number => {
    err.write(`shm recipe: ${msg}\n`);
    return code;
  };
  try {
    let values: { workstream?: string; lever?: string[]; all?: boolean; session?: string; json?: boolean; help?: boolean; socket?: string };
    let positionals: string[];
    try {
      ({ values, positionals } = parseArgs({
        args: argv,
        options: { workstream: { type: "string" }, lever: { type: "string", multiple: true }, all: { type: "boolean" }, session: { type: "string" }, socket: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } },
        allowPositionals: true,
        strict: true,
      }));
    } catch (e) {
      return fail(2, `${oneLine((e as Error).message)}; usage: ${USAGE}`);
    }
    if (values.help === true) {
      out.write(`${HELP}\n`);
      return 0;
    }
    if (values.all === true && values.session !== undefined) return fail(2, "--all and --session cannot both be given");
    const env = io.env ?? process.env, session = values.all === true ? undefined : (values.session ?? sessionOf(env)), named = positionals.join(" ").trim(), back = /^default$/i.test(named);
    let change: Record<string, unknown> | undefined;
    try {
      const levers = leversOf(Object.assign({}, ...(values.lever ?? []).map(leverTyped)));
      if (named !== "" || values.workstream !== undefined || Object.keys(levers).length > 0) change = { ...(named === "" ? {} : { recipe: back ? null : recipeOf(named).name }), ...(Object.keys(levers).length > 0 ? { levers } : {}), ...(values.workstream !== undefined ? { workstream: values.workstream } : {}) };
    } catch (e) {
      if (e instanceof RecipeError) return fail(2, oneLine(e.message));
      throw e;
    }
    if (back && Object.keys(change!).length > 1) return fail(2, "default takes no lever and no workstream");
    if (change !== undefined && session === undefined && values.all !== true) return fail(2, "for which session? Run it in Claude Code, where it is the one you are in (type ! before the command), or say --all for every session that has chosen none, or --session <id>");
    const socket = values.socket ?? defaultSocketPath(env);
    const ask = () => (change === undefined ? askService(socket, `/recipe${session === undefined ? "" : `?${new URLSearchParams({ session }).toString()}`}`) : askService(socket, "/recipe", { ...change, ...(session === undefined ? { all: true } : { session }) }));
    let r = await ask();
    if (!r.ok && r.failure.kind === "not-running" && io.start !== undefined) {
      const began = await io.start(socket, { onStart: () => void err.write("shm recipe: SHM's service isn't running: starting it\n") });
      if (began.kind === "starts") return fail(1, "SHM's service is still starting; try again in a moment");
      if (began.kind === "ended") return fail(1, `SHM's service was started and has ended.${began.says}`);
      if (began.kind === "up") r = await ask();
    }
    if (!r.ok) return r.failure.kind === "refused" && r.failure.status === 400 ? fail(2, r.failure.detail) : fail(r.failure.kind === "bad-socket" ? 2 : 1, r.failure.kind === "refused" && r.failure.status === 404 ? "the running service has no recipes; it is of an older version: run shm setup, which starts the newer one, or says how where you started this one yourself; then try again" : describeFailure(r.failure, socket));
    if (values.json === true) out.write(`${JSON.stringify(r.reply, null, 2)}\n`);
    else {
      out.write(`${renderRecipe(r.reply, { switched: change !== undefined, session: session !== undefined })}\n`);
      if (change === undefined) out.write(`\nThere are:\n${SERVICE_RECIPES.map((x) => `  ${x.name.padEnd(18)} ${x.does}`).join("\n")}\nSwitch: shm recipe <name>; for one question: shm recall --recipe <name> "<question>"\n`);
    }
    return 0;
  } catch (e) {
    return fail(1, `unexpected failure (${oneLine(e instanceof Error ? e.message : String(e))})`);
  }
}
