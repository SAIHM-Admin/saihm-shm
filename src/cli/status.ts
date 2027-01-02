import type { CellsState } from "../saihm_client/cells_port.js";
import { memoriesLine, memoriesStateOf } from "./memories_settings.js";
import { request } from "node:http";
import { connect } from "node:net";
import { accessSync, constants, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { socketPathProblem } from "../host/socket_path.js";
import { isPaidSubscriptionTier, isSaihmAccountTier } from "../entitlement/entitlement.js";
import { homeBefore } from "../host/down_notice.js";
import { howItStarts, startsItself } from "../host/start_service.js";
import { markdownSelection, selectedFileMeta } from "../adapter/markdown_files.js";
import { correctionsIn, inFull, madeFromIn, NOT_NOTES, notedIn } from "../host/corrections.js";
import { madeFrom } from "../service/made_from.js";
import { HELPER_TOLD_BYTES, MOST_TOLD_BYTES } from "../host/session_start_event.js";
import { sessionOf } from "./recall.js";
import { SessionRecipes } from "../service/session_recipes.js";
import { readConfigFile } from "./config.js";
import { FREE_PLAN_LINE, NODE_FLOOR, homePaths, nodeVersionProblem, octal, packageRoot, packageVersion, parseShmHookCommand, pathFact, printable, printableLine, shmHome, translatedNode, stableNodePath, storeKeyProblem } from "./home.js";
import { hasOwnSetup, repositoryOf, servesFolder } from "./places.js";

export interface StatusIo {
  out(line: string): void;
}

export interface StatusEnv {
  readonly nodeVersion: string;
  readonly nodeBuild?: string | undefined;
  readonly homeDir: string;
  readonly xdgDataHome?: string | undefined;
  readonly uid?: number | undefined;
  readonly timeoutMs?: number;
  readonly projectDir?: string;
  readonly nodePath?: string;
  readonly cwd?: string;
}

export type ServiceProbe =
  | { readonly answering: false; readonly reason: string }
  | { readonly answering: true; readonly status: number; readonly tier?: string; readonly version?: string; readonly itself?: true; readonly degraded?: true; readonly lastError?: string; readonly hookInputs?: HookInputsSeen; readonly memories?: CellsState };

export interface HookInputsSeen {
  readonly inputs: number;
  readonly byOutcome: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly last?: { readonly at: string; readonly outcome: string; readonly reason?: string };
  readonly unlooked?: number;
}

const countOf = (v: unknown): number | undefined => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : undefined);
const textOf = (v: unknown): string | undefined => (typeof v === "string" && v.length <= 64 ? v : undefined);

export function hookInputsOf(v: unknown): HookInputsSeen | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const inputs = countOf(o["inputs"]);
  const by = o["byOutcome"];
  if (inputs === undefined || typeof by !== "object" || by === null) return undefined;
  const byOutcome: Record<string, Record<string, number>> = {};
  for (const [outcome, per] of Object.entries(by as Record<string, unknown>)) {
    if (textOf(outcome) === undefined || typeof per !== "object" || per === null) return undefined;
    const counts: Record<string, number> = {};
    for (const [reason, n] of Object.entries(per as Record<string, unknown>)) {
      const c = countOf(n);
      if (textOf(reason) === undefined || c === undefined) return undefined;
      counts[reason] = c;
    }
    byOutcome[outcome] = counts;
  }
  const l = o["last"];
  const lo = typeof l === "object" && l !== null ? (l as Record<string, unknown>) : undefined;
  const at = textOf(lo?.["at"]);
  const outcome = textOf(lo?.["outcome"]);
  const reason = textOf(lo?.["reason"]);
  const last = at !== undefined && outcome !== undefined ? { at, outcome, ...(reason !== undefined ? { reason } : {}) } : undefined;
  const unlooked = countOf(o["unlooked"]);
  return { inputs, byOutcome, ...(last !== undefined ? { last } : {}), ...(unlooked !== undefined && unlooked > 0 ? { unlooked } : {}) };
}

export function hookInputsLine(h: HookInputsSeen): string {
  const named = (outcome: string): string => (outcome === "ignored" ? "needs no reply" : printable(outcome));
  if (h.inputs === 0) {
    return "hook inputs: none since the service started (a hook that printed nothing never sent its input: its arguments are not valid, its off file exists, its --project-dir is not the session's CLAUDE_PROJECT_DIR, its input is over 8 MiB, was not all read within its --timeout-ms (2,000 ms by default), is not JSON, or is not an event it sends (UserPromptSubmit, PreToolUse and SessionStart only: a Stop hook sends nothing), its socket or port did not answer, its socket's directory is open to group or others (it never dials such a socket), or the hook command failed; or the service did not hand the input to the hook handler: sent to a --path other than /hook, refused, too large, not JSON, or not all in time; or no SHM hook entry sends one: with prompt memories off and guidance off, setup leaves none)";
  }
  const parts = Object.entries(h.byOutcome).map(([outcome, per]) => {
    const reasons = Object.entries(per).filter(([r]) => r !== "-").map(([r, n]) => `${printable(r)} ${n}`);
    const total = Object.values(per).reduce((a, b) => a + b, 0);
    return reasons.length === 0 ? `${named(outcome)} ${total}` : `${named(outcome)}: ${reasons.join(", ")}`;
  });
  const last = h.last !== undefined ? `; the last at ${printable(h.last.at)}: ${named(h.last.outcome)}${h.last.reason !== undefined ? ` (${printable(h.last.reason)})` : ""}` : "";
  const refused = (h.byOutcome["off"]?.["foreign-session"] ?? 0) > 0 && Object.entries(h.byOutcome).every(([outcome, per]) => outcome === "ignored" || (outcome === "off" && Object.keys(per).every((r) => r === "foreign-session")));
  const hurried = h.unlooked !== undefined ? `; for ${h.unlooked} the time didn't last to go through all the notes that might fit (this computer is slow or was busy)` : "";
  return `hook inputs: ${h.inputs} since the service started (${parts.join("; ")})${last}${hurried}${refused ? "; none came from a session of a project of this SHM home: run `shm setup` in the project where you work. If you have, Claude Code keeps that project's sessions in a folder SHM doesn't expect" : ""}`;
}

const MAX_HEALTH_BYTES = 64 * 1024;

export function probeService(socketPath: string, timeoutMs = 2000): Promise<ServiceProbe> {
  const problem = socketPathProblem(socketPath);
  if (problem !== undefined) return Promise.resolve({ answering: false, reason: problem });
  return new Promise((resolve) => {
    let settled = false;
    const done = (p: ServiceProbe): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(p);
    };
    const req = request(
      {
        method: "GET",
        path: "/health",
        headers: { host: "localhost", connection: "close" },
        createConnection: () => connect({ path: socketPath }),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_HEALTH_BYTES) {
            done({ answering: true, status });
            req.destroy();
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => {
          let tier: string | undefined;
          let version: string | undefined;
          let itself = false;
          let degraded = false;
          let lastError: string | undefined;
          let hookInputs: HookInputsSeen | undefined, memories: CellsState | undefined;
          try {
            const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            const o = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
            if (isSaihmAccountTier(o["tier"])) tier = o["tier"];
            if (typeof o["version"] === "string" && /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[0-9A-Za-z.-]{1,40})?$/.test(o["version"])) version = o["version"];
            itself = o["itself"] === true;
            degraded = o["degraded"] === true;
            if (degraded && typeof o["lastError"] === "string") lastError = o["lastError"];
            hookInputs = hookInputsOf(o["hookInputs"]);
            memories = memoriesStateOf(o["memories"]);
          } catch {
          }
          done({ answering: true, status, ...(tier !== undefined ? { tier } : {}), ...(version !== undefined ? { version } : {}), ...(itself ? { itself: true as const } : {}), ...(degraded ? { degraded: true as const } : {}), ...(lastError !== undefined ? { lastError } : {}), ...(hookInputs !== undefined ? { hookInputs } : {}), ...(memories !== undefined ? { memories } : {}) });
        });
        res.on("error", () => done({ answering: false, reason: "the answer broke off" }));
      },
    );
    const timer = setTimeout(() => {
      done({ answering: false, reason: `no answer within ${timeoutMs} ms` });
      req.destroy();
    }, timeoutMs);
    req.on("error", (e: NodeJS.ErrnoException) => {
      const why = e.code === "ENOENT" ? "no socket there" : e.code === "ECONNREFUSED" ? "nothing is listening" : `could not connect (${e.code ?? "error"})`;
      done({ answering: false, reason: why });
    });
    req.end();
  });
}

export const VERSION_UNSAID = "not stated (0.40.0 or older, or a service of your own)";
export const thisVersion = (version: string, socket: string, homeDir: string, args: string): string => `${homeBefore(socket, homeDir)}npx -y @saihm/shm@${version} ${args}`;

export async function statusLines(env: StatusEnv, seen?: { answering?: boolean }): Promise<string[]> {
  const lines: string[] = [];
  const nodeProblem = nodeVersionProblem(env.nodeVersion);
  lines.push(`node: ${printable(env.nodeVersion)} (${nodeProblem === undefined ? `meets the floor ${NODE_FLOOR}` : `below the floor ${NODE_FLOOR}: setup and serve refuse it`})${env.nodeBuild !== undefined ? `, ${env.nodeBuild}` : ""}`);
  lines.push(`shm: ${printable(packageVersion(packageRoot()))} (this command)`);
  const p = homePaths(shmHome(env));
  const home = pathFact(p.home);
  const homeState =
    home.kind === "dir"
      ? `present, mode ${octal(home.mode)}`
      : home.kind === "absent"
        ? "absent (run shm setup)"
        : home.kind === "symlink"
          ? "a symbolic link (setup refuses it)"
          : home.kind === "unreadable"
            ? `could not be examined (${home.code})`
            : "not a directory";
  lines.push(`SHM home: ${printable(p.home)} (${homeState})`);
  const key = pathFact(p.key);
  if (key.kind === "absent") lines.push("store key: absent (run shm setup)");
  else if (key.kind === "unreadable") lines.push(`store key: could not be examined (${key.code})`);
  else {
    const problem = storeKeyProblem(key, env.uid);
    lines.push(problem === undefined && key.kind === "file" ? `store key: present (${key.size} bytes, mode ${octal(key.mode)})` : `store key: present but unusable: ${problem ?? "unknown"}`);
  }
  const backups = join(p.home, "backups");
  if (pathFact(backups).kind === "dir") {
    try {
      const n = readdirSync(backups).filter((name) => name.endsWith(".settings.local.json")).length;
      lines.push(`backups: ${n} in ${printable(backups)} (settings files setup replaced; setup never deletes them)`);
    } catch (e) {
      lines.push(`backups: ${printable(backups)} could not be listed (${(e as NodeJS.ErrnoException).code ?? "error"})`);
    }
  }
  const probe = await probeService(p.socket, env.timeoutMs ?? 2000);
  if (seen !== undefined) seen.answering = probe.answering && probe.status === 200;
  if (!probe.answering) {
    lines.push(`service: not answering on ${printable(p.socket)} (${probe.reason})`);
    if (pathFact(p.home).kind === "dir") lines.push(...howItStarts(p.socket));
    lines.push("tier: unknown (the service is not answering)");
  } else {
    const notes = [...(probe.status === 200 ? [] : [`HTTP ${probe.status}`]), ...(probe.degraded === true ? ["degraded: its last rebuild failed and an older index is serving; it tries again by itself"] : [])];
    lines.push(`service: answering on ${printable(p.socket)}${notes.length > 0 ? ` (${notes.join("; ")})` : ""}`);
    const own = packageVersion(packageRoot());
    lines.push(probe.version === own ? `service version: ${own}` : `service version: ${probe.version ?? VERSION_UNSAID}; to use ${printable(own)}, ${probe.itself === true ? `run: ${printable(thisVersion(own, p.socket, env.homeDir, "setup"))}` : `stop the service, then run: ${printable(thisVersion(own, p.socket, env.homeDir, "serve"))}`}`);
    if (probe.itself === true) lines.push("who started it: SHM, by itself; it ends after 12 hours without a prompt or a recall, and shm stop ends it at once");
    if (probe.lastError !== undefined) lines.push(`service: the reason it gives: ${printable(probe.lastError, 600)}`);
    lines.push(probe.tier !== undefined ? `tier: ${probe.tier} (as the service reports it)` : "tier: the service did not report one");
    if (probe.tier !== undefined && !isPaidSubscriptionTier(probe.tier)) lines.push(FREE_PLAN_LINE);
    if (probe.hookInputs !== undefined) lines.push(hookInputsLine(probe.hookInputs));
    if (probe.memories !== undefined) lines.push(printable(memoriesLine(probe.memories), 600));
  }
  if (home.kind === "dir") lines.push(...workLines(p.home, sessionOf(process.env)));
  lines.push(...unitNotes(env.homeDir, packageVersion(packageRoot()), startsItself(p.home)));
  const sockets: string[] = [];
  lines.push(...hookLines(resolve(env.cwd ?? process.cwd(), env.projectDir ?? "."), { path: env.nodePath ?? process.execPath, version: env.nodeVersion, shm: packageVersion(packageRoot()), helpers: tellsHelpers(p.home) }, sockets));
  for (const sock of sockets.filter((x) => x !== p.socket)) {
    const other = await probeService(sock, env.timeoutMs ?? 2000);
    lines.push(`hooks: their socket ${printable(sock)} is not this SHM home's (${printable(p.home)}); service there: ${other.answering ? "answering" : `not answering (${other.reason}); until it does, this project's prompts go on without notes (run shm serve with the XDG_DATA_HOME of that home)`}`);
  }
  return lines;
}

function tellsHelpers(home: string): boolean {
  const c = readConfigFile(join(home, "config.json"));
  return c.state === "ok" && c.config.brief !== false && c.config.helperMaxBytes !== 0 && (c.config.prompt?.enabled !== false || c.config.guidance === true);
}

function unreadable(notes: string): readonly string[] {
  try {
    return selectedFileMeta(notes, markdownSelection({ exclude: NOT_NOTES })).flatMap(({ name }) => {
      try {
        accessSync(join(notes, name), constants.R_OK);
        return [];
      } catch {
        return [name];
      }
    });
  } catch {
    return [];
  }
}

const LONGEST_COUNT_MS = 5_000;
export function workLines(home: string, session?: string): string[] {
  const config = readConfigFile(join(home, "config.json"));
  if (config.state !== "ok" || config.config.notes === null) return [];
  const { brief, guidance, notes, prompt, helperMaxBytes } = config.config, recipes = new SessionRecipes({ file: join(home, "recipes.json"), readOnly: true }), { recipe, from, workstream } = recipes.inEffect(undefined), its = recipes.inEffect(session), own = recipes.chosen - (its.from === "session" ? 1 : 0);
  const only = (of: string | undefined): string => (of === undefined ? "" : `, and only notes of the workstream ${printable(of)} come`), mine = its.from === "session";
  const lines = [`recipe: ${recipe.title}${from === "all" ? `, chosen for all sessions${only(workstream)}` : ""}${mine ? `; this session chose ${its.recipe.title}${only(its.workstream)}` : ""}${own > 0 ? `; ${own} ${mine ? "other " : ""}${own === 1 ? "session" : "sessions"} chose one of ${own === 1 ? "its" : "their"} own lately` : ""} (shm recipe says more)`];
  const silent = brief === false || (prompt?.enabled === false && guidance !== true);
  if (silent) lines.push(`start of a session: nothing is told (${brief === false ? "shm setup --brief turns it on" : "SHM brings nothing to a session now: shm setup --prompt-memories turns that on"})`);
  try {
    const made = madeFromIn(home), { corrections, held: { length: held } } = correctionsIn(notes, { noted: notedIn(home, notes), longestMs: LONGEST_COUNT_MS, held: made });
    if (held > 0 && made.unread !== undefined) lines.push(`erased memories: SAIHM's record of them on this computer can't be read (${printable(made.unread)}); until it can, no note that names a memory is shown (${held} now)`);
    else if (held > 0) lines.push(`erased memories: ${held === 1 ? "1 note was made from one and is" : `${held} notes were made from one and are`} no longer shown; shm report names ${held === 1 ? "it" : "them"}`);
    if (made.unknown > 0) lines.push(`erased memories: ${made.unknown === 1 ? "1 note names" : `${made.unknown} notes name`} a memory that never was in your list while SHM looked, so SHM can't tell whether it is erased; shm report names ${made.unknown === 1 ? "it" : "them"}`);
    if (!silent) {
      const full = inFull(corrections, MOST_TOLD_BYTES), its = inFull(corrections, helperMaxBytes ?? HELPER_TOLD_BYTES), most = its < corrections.length && helperMaxBytes !== 0 ? `, ${full} of them in full (a helper ${its})` : full < corrections.length ? `, ${full} of them in full` : "";
      lines.push(`start of a session: ${helperMaxBytes === 0 ? "it is" : "it and its helpers are"} told the corrections in the notes, ${corrections.length} now${most}, and how to ask SHM${helperMaxBytes === 0 ? "; its helpers are told nothing" : ""}`);
    }
  } catch {
  }
  const left = unreadable(notes);
  if (left.length > 0) lines.push(`notes left out: ${left.length} can't be read by this account: ${left.slice(0, 5).map((name) => printable(name)).join(", ")}${left.length > 5 ? ` and ${left.length - 5} more` : ""}`);
  return lines;
}

export function unitNotes(homeDir: string, version: string, itself: boolean): readonly string[] {
  return [join(homeDir, ".config", "systemd", "user", "shm.service"), join(homeDir, "Library", "LaunchAgents", "net.saihm.shm.plist")].flatMap((file) => {
    const f = pathFact(file, { withText: true, follow: true }), said = (f.kind === "file" ? f.text ?? "" : "").replace(/<!--.*?-->/gs, "").replace(/^[ \t]*[#;].*$/gm, "");
    const starts = /@saihm\/shm@(\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[0-9A-Za-z.-]{1,40})?)(?![0-9A-Za-z.-])/.exec(said)?.[1];
    return starts === undefined || starts === version ? [] : [`note: ${printable(file)} starts SHM ${starts}: change the version in it to ${version}${itself ? ", or delete it, since SHM starts its service by itself now" : ""}`];
  });
}

function realOr(dir: string): string {
  try { return realpathSync(dir); } catch { return dir; }
}

const NVM_NODE = /\/versions\/node\/v(\d{1,6}\.\d{1,6}\.\d{1,6})\/bin\/node$/;

export function hookLines(project: string, current: { readonly path: string; readonly version: string; readonly shm?: string; readonly helpers?: boolean }, sockets?: string[]): string[] {
  const settings = join(project, ".claude", "settings.local.json");
  const shownSettings = printable(settings);
  const f = pathFact(settings, { withText: true });
  const here = realOr(project);
  const top = repositoryOf(here)?.top;
  if (top !== undefined && top !== here && servesFolder(top, here) && hasOwnSetup(top, ["settings.local.json"])) {
    return [`hooks: this folder is part of ${printable(top)}, where SHM is set up; Claude Code runs that project's hooks here too`, ...hookLines(top, current, sockets)];
  }
  if (f.kind === "absent") return [`hooks: ${shownSettings} does not exist (run shm setup in the project)`];
  if (f.kind !== "file" || f.text === undefined) return [`hooks: ${shownSettings} could not be read`];
  let root: unknown;
  try {
    root = JSON.parse(f.text);
  } catch {
    return [`hooks: ${shownSettings} is not valid JSON`];
  }
  const commands: string[] = [], events = new Set<string>();
  const unreadable: string[] = [];
  const hooks = typeof root === "object" && root !== null ? (root as Record<string, unknown>)["hooks"] : undefined;
  if (typeof hooks === "object" && hooks !== null) {
    for (const [event, list] of Object.entries(hooks as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      for (const group of list as unknown[]) {
        const inner = typeof group === "object" && group !== null ? (group as Record<string, unknown>)["hooks"] : undefined;
        if (!Array.isArray(inner)) continue;
        for (const h of inner as unknown[]) {
          const c = typeof h === "object" && h !== null ? (h as Record<string, unknown>)["command"] : undefined;
          if (typeof c === "string" && parseShmHookCommand(c) !== undefined) commands.push(c) && events.add(event);
          else if (typeof c === "string" && c.includes("/dist/host/cli.js")) unreadable.push(c);
        }
      }
    }
  }
  const unreadableLines = unreadable.length === 0 ? [] : [`hooks: ${shownSettings} also holds ${unreadable.length === 1 ? "a hook entry" : `${unreadable.length} hook entries`} that may run SHM's hook client in a form status does not read (shell quoting or expansion); if one is SHM's for this project, remove it, or two run on every prompt`];
  if (commands.length === 0) return [`hooks: ${shownSettings} holds no SHM entries (run shm setup in the project)`, ...unreadableLines];
  const lines = [`hooks: ${shownSettings}: ${commands.length} SHM ${commands.length === 1 ? "entry" : "entries"}`, ...unreadableLines];
  if (current.helpers === true && events.has("SessionStart") && !events.has("SubagentStart")) lines.push("hooks: a session's helpers (subagents) aren't told the corrections in the notes here yet: run shm setup in this project once more");
  const parsed = commands.map((c) => parseShmHookCommand(c)!);
  const elsewhere = [...new Set(parsed.map((p) => p.project).filter((p) => p.normalize("NFC") !== here.normalize("NFC")))];
  if (elsewhere.length > 0) lines.push(`hooks: ${elsewhere.length === new Set(parsed.map((p) => p.project)).size ? "they" : "some"} were made for ${elsewhere.map((p) => printable(p)).join(", ")}, not for this folder, and add nothing to prompts here (after a project was renamed or moved: run shm setup in it)`);
  if (sockets !== undefined) for (const p of parsed) if (p.socket !== undefined && !sockets.includes(p.socket)) sockets.push(p.socket);
  for (const node of [...new Set(parsed.map((p) => p.node))]) {
    const shown = printable(node);
    if (!isAbsolute(node)) {
      lines.push(`hooks: node ${shown} is looked up on the PATH the hooks run with, not checked here (run shm setup again: it writes this Node's absolute path)`);
      continue;
    }
    if (pathFact(node, { follow: true }).kind !== "file") {
      lines.push(`hooks: node ${shown} no longer exists; these entries fail on every prompt and tool call (run shm setup again)`);
      continue;
    }
    const v = node === current.path ? current.version : NVM_NODE.exec(node)?.[1];
    if (v === undefined) {
      lines.push(`hooks: node ${shown}: its version is not checked (status runs nothing a settings file names); run shm setup again to use ${printable(current.path)}`);
      continue;
    }
    const problem = nodeVersionProblem(v);
    const how = node === current.path ? "this Node" : "read from its path";
    lines.push(problem === undefined ? `hooks: node ${shown} (${printable(v)}, ${how}) meets the floor ${NODE_FLOOR}` : `hooks: node ${shown}: ${problem} (${how}; run shm setup again with Node ${NODE_FLOOR} or newer)`);
  }
  for (const client of [...new Set(parsed.map((p) => p.client))]) {
    if (pathFact(client, { follow: true }).kind !== "file") lines.push(`hooks: hook client ${printable(client)} no longer exists; these entries fail on every prompt and tool call (run shm setup again)`);
    const copyOf = (path: string): string | undefined => /\/app\/([^/]+)\/dist\/host\/cli\.js$/.exec(path)?.[1];
    const leads = copyOf(realOr(client)), made = copyOf(client) !== "current" ? copyOf(client) : leads === "current" ? undefined : leads;
    if (made !== undefined && current.shm !== undefined && made !== current.shm) {
      const newer = made.localeCompare(current.shm, "en", { numeric: true }) > 0;
      lines.push(`hooks: they run the hook client of SHM ${printable(made)}, ${newer ? `newer than this command (${printable(current.shm)}): run status and setup of SHM ${printable(made)}` : `and this is SHM ${printable(current.shm)}: run its setup in ${printable(here)}`}`);
    }
  }
  return lines;
}

export const STATUS_USAGE = "usage: shm status [--project-dir <dir>] [--check]   (Node, SHM's home, the store key's presence, the service and its tier, the project's hook entries; exits 0, with --check 1 while the service isn't answering)";

export async function runStatus(argv: readonly string[], io: StatusIo, env?: StatusEnv): Promise<number> {
  let projectDir: string | undefined;
  let check = false;
  const seen: { answering?: boolean } = {};
  try {
    const { values } = parseArgs({ args: [...argv], options: { "project-dir": { type: "string" }, check: { type: "boolean" }, help: { type: "boolean", short: "h" } }, strict: true, allowPositionals: false });
    if (values.help === true) {
      io.out(STATUS_USAGE);
      return 0;
    }
    projectDir = values["project-dir"];
    check = values.check === true;
  } catch {
    io.out(STATUS_USAGE);
    return argv.some((a) => /^--check(?:=|$)/.test(a)) ? 1 : 0;
  }
  try {
    const base: StatusEnv = env ?? {
      nodeVersion: process.versions.node,
      nodeBuild: translatedNode(),
      nodePath: stableNodePath(process.execPath, process.env["PATH"]),
      homeDir: homedir(),
      xdgDataHome: process.env["XDG_DATA_HOME"],
      uid: typeof process.getuid === "function" ? process.getuid() : undefined,
    };
    const e: StatusEnv = projectDir !== undefined ? { ...base, projectDir } : base;
    for (const line of await statusLines(e, seen)) io.out(printableLine(line));
  } catch (err) {
    io.out(printableLine(`status: could not finish (${printable(err instanceof Error ? err.message : String(err))})`));
  }
  return check && seen.answering !== true ? 1 : 0;
}
