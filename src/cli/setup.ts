import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { closeSync, constants, fchmodSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { HELPER_TOLD_BYTES, MOST_TOLD_BYTES } from "../host/session_start_event.js";
import { MAX_HOST_ITEMS, MAX_HOST_MAX_BYTES, MIN_HOST_HEAD_BYTES } from "../host/adapter.js";
import { sessionsUnder } from "../host/sessions.js";
import { socketPathProblem } from "../host/socket_path.js";
import { writeFileAtomic } from "../store/atomic_write.js";
import { StateDirExposedError, ensureStateDir } from "../store/state_dir.js";
import {
  CONFIG_RESET,
  FORMER_CLIENT_VERSIONS,
  SAIHM_CLIENT_VERSION,
  clientVersionOf,
  describePromptInEffect,
  isClientVersion,
  mergeConfig,
  parseConfig,
  promptRoomNote,
  promptSettingsInEffect,
  promptSettingsProblem,
  resolvePromptSettings,
  sameConfig,
  samePromptSettings,
  unreadableConfigRemedy,
  worksAlike,
  writeConfigFile,
  type PromptSettingsChange,
  type ShmConfig, readConfigFile } from "./config.js";
import {
  FREE_PLAN_LINE,
  NODE_FLOOR,
  START_FREE,
  STORE_KEY_BYTES,
  claudeConfigDir,
  claudeConfigDirProblem,
  claudeFolderProblem,
  claudeFolderUnresolved,
  claudeProjectDirs,
  claudeProjectSlugs,
  claudeProjectSlug,
  homePaths,
  kernelRealOrUndefined,
  nodeVersionProblem,
  translatedNode,
  octal,
  packageRoot,
  packageVersion,
  parseShmHookCommand,
  type ShmHookCommand,
  pathFact,
  printable,
  printableLine,
  printableQuoted,
  realOrUndefined,
  searchRemedy,
  shellQuote,
  shellWord,
  shmHome,
  shortHash,
  socketIdentity,
  stableNodePath,
  storeKeyProblem,
  xdgDataHomeInEffect,
  type HomePaths,
  type PathFact,
  type SearchBlocker,
  type UnresolvedFolder,
} from "./home.js";
import { hasOwnSetup, repositoryOf, servesFolder } from "./places.js";
import { homeBefore, publishedAs } from "../host/down_notice.js";
import { wanted } from "../host/start_service.js";
import { startAndWait, type Began, type WaitDeps } from "./start.js";
import { pathToFileURL } from "node:url";
import { FIRST_LINES_SINCE, listsFirstLines } from "../saihm_client/mcp_client.js";
import { memoriesProblem, MOST_MEMORY_WORDS, MOST_WORD_CHARS, type MemoriesSettings } from "./memories_settings.js";
import { VERSION_UNSAID, probeService, thisVersion, unitNotes } from "./status.js";

const shown = (s: string): string => printable(s);
const shownJson = (v: string): string => printableQuoted(v);
const shownArg = (s: string): string => printable(shellWord(s));

const PROMPT_DEFAULTS = promptSettingsInEffect(undefined);

function whichMemories({ only, except }: MemoriesSettings): string {
  const any = (list: readonly string[]): string => list.map(shownJson).join(" or ");
  return `${only === undefined ? "all of your own" : `those of your own whose first line has ${any(only)}`}${except === undefined ? "" : `, but none whose first line has ${any(except)},`}`;
}

export const SETUP_USAGE = [
  "usage: shm setup [--project-dir <dir>] [--yes] [--dry-run] [--notes <dir>] [--mcp] [--saihm-version <v>]",
  "",
  "  --project-dir <dir>    the project whose Claude Code sessions get SHM's hooks (default: the current directory)",
  "  --yes                  apply without asking",
  "  --dry-run              print what would be done and write nothing",
  "  --notes <dir>          a folder of Markdown notes (default: the project's Claude Code memory folder, when it exists)",
  "  --guidance             before each tool call, bring standing guidance from the notes (off unless given once;",
  "                         recorded in config.json for every project of this SHM home)",
  "  --no-guidance          turn guidance off again (SHM's own PreToolUse hook entry is removed)",
  "  --no-autostart         start SHM's service yourself: SHM doesn't start it by itself",
  "                         (recorded in config.json for every project of this SHM home; --autostart turns it on again)",
  "  --no-brief             tell a session and its helpers nothing as they begin: else they get the corrections in the",
  "                         notes, a line each, and how to ask SHM (recorded in the same way; --brief turns it on again)",
  `  --helper-max-bytes <n> so many bytes of corrections each helper is told, 0 to ${MOST_TOLD_BYTES} (default ${HELPER_TOLD_BYTES}; 0 tells it nothing;`,
  "                         recorded in the same way)",
  `  --prompt-max-items <n> the most memories added to each prompt, 1 to ${MAX_HOST_ITEMS} (default ${PROMPT_DEFAULTS.maxItems})`,
  `  --prompt-max-bytes <n> the most bytes they add to each prompt, 1 to ${MAX_HOST_MAX_BYTES} (default ${PROMPT_DEFAULTS.maxBytes}, and ${PROMPT_DEFAULTS.maxBytes + PROMPT_DEFAULTS.moreBytes}`,
  "                         with headings and other entries of a long note), the reply's own header and fences",
  `                         included; a memory that does not fit whole shows a head of at least ${MIN_HOST_HEAD_BYTES} bytes, or nothing`,
  `  --prompt-floor=<score> the reranker score a memory must reach to be added (default ${PROMPT_DEFAULTS.relevanceFloor}; a negative`,
  "                         score goes after an equals sign, as in --prompt-floor=-8)",
  "  --no-prompt-memories   add no memory to prompts (SHM's own UserPromptSubmit hook entry is removed)",
  "  --prompt-memories      add memories to prompts again (on by default; the hook entry is added again)",
  "                         (each prompt setting is recorded in config.json for every project of this SHM home and kept",
  "                         by later runs; the value default clears one: --prompt-max-items default)",
  "  --memories             search your SAIHM memories, too, beside the notes (off unless given once; recorded in the same way)",
  "  --memories-only <text> only those with this text in their first line; can be given more than once",
  "  --memories-except <text>  none of those with this text in their first line; can be given more than once",
  "                         (a run with one of these three replaces what an earlier one said)",
  "  --no-memories          search the notes alone again",
  "  --mcp                  print the command that adds SHM's on-demand recall tool to Claude Code",
  `  --saihm-version <v>    the SAIHM client version the service runs (default ${SAIHM_CLIENT_VERSION})`,
].join("\n");

export interface SetupOptions {
  readonly projectDir?: string;
  readonly yes: boolean;
  readonly dryRun: boolean;
  readonly notes?: string;
  readonly mcp: boolean;
  readonly sessionStart: boolean;
  readonly saihmVersion?: string;
  readonly guidance?: boolean;
  readonly autostart?: boolean;
  readonly brief?: boolean;
  readonly helperMaxBytes?: number | null;
  readonly prompt?: PromptSettingsChange;
  readonly memories?: MemoriesSettings | null;
}

export type ParsedSetupArgs =
  | { readonly ok: true; readonly help: boolean; readonly options: SetupOptions }
  | { readonly ok: false; readonly message: string };

function promptFlagValue(v: string, field: "maxItems" | "maxBytes" | "relevanceFloor"): number | null | undefined {
  if (v === "default") return null;
  const syntax = field === "relevanceFloor" ? /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/ : /^[0-9]+$/;
  if (!syntax.test(v)) return undefined;
  const n = Number(v);
  return promptSettingsProblem({ [field]: n }) === undefined ? n : undefined;
}

export function parseSetupArgs(argv: readonly string[]): ParsedSetupArgs {
  let values: {
    "project-dir"?: string; yes?: boolean; "dry-run"?: boolean; notes?: string; mcp?: boolean; "saihm-version"?: string; guidance?: boolean; "no-guidance"?: boolean; autostart?: boolean; "no-autostart"?: boolean; brief?: boolean; "no-brief"?: boolean; "helper-max-bytes"?: string;
    "prompt-memories"?: boolean; "no-prompt-memories"?: boolean; "prompt-max-items"?: string; "prompt-max-bytes"?: string; "prompt-floor"?: string; help?: boolean;
    memories?: boolean; "no-memories"?: boolean; "memories-only"?: string[]; "memories-except"?: string[];
  };
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        "project-dir": { type: "string" },
        yes: { type: "boolean", short: "y" },
        "dry-run": { type: "boolean" },
        notes: { type: "string" },
        mcp: { type: "boolean" },
        "saihm-version": { type: "string" },
        guidance: { type: "boolean" },
        "no-guidance": { type: "boolean" },
        autostart: { type: "boolean" },
        "no-autostart": { type: "boolean" },
        brief: { type: "boolean" },
        "no-brief": { type: "boolean" },
        "helper-max-bytes": { type: "string" },
        "prompt-memories": { type: "boolean" },
        "no-prompt-memories": { type: "boolean" },
        "prompt-max-items": { type: "string" },
        "prompt-max-bytes": { type: "string" },
        "prompt-floor": { type: "string" },
        memories: { type: "boolean" },
        "no-memories": { type: "boolean" },
        "memories-only": { type: "string", multiple: true },
        "memories-except": { type: "string", multiple: true },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  if (values["project-dir"] === "") return { ok: false, message: "--project-dir needs a directory" };
  if (values.notes === "") return { ok: false, message: "--notes needs a directory" };
  const sv = values["saihm-version"];
  if (sv !== undefined && !isClientVersion(sv)) return { ok: false, message: "--saihm-version needs a version such as 0.18.0" };
  if (values.guidance === true && values["no-guidance"] === true) return { ok: false, message: "--guidance and --no-guidance cannot both be given" };
  if (values.autostart === true && values["no-autostart"] === true) return { ok: false, message: "--autostart and --no-autostart cannot both be given" };
  if (values.brief === true && values["no-brief"] === true) return { ok: false, message: "--brief and --no-brief cannot both be given" };
  if (values["prompt-memories"] === true && values["no-prompt-memories"] === true) return { ok: false, message: "--prompt-memories and --no-prompt-memories cannot both be given" };
  const helper = values["helper-max-bytes"], helperMaxBytes = helper === undefined ? undefined : helper === "default" ? null : /^[0-9]{1,5}$/.test(helper) ? Number(helper) : NaN;
  if (helperMaxBytes !== undefined && helperMaxBytes !== null && !(helperMaxBytes <= MOST_TOLD_BYTES)) return { ok: false, message: `--helper-max-bytes needs a whole number from 0 to ${MOST_TOLD_BYTES}, or default` };
  const only = values["memories-only"], except = values["memories-except"], memories: MemoriesSettings | undefined = values.memories === true || only !== undefined || except !== undefined ? { ...(only !== undefined ? { only } : {}), ...(except !== undefined ? { except } : {}) } : undefined;
  if (memories !== undefined && values["no-memories"] === true) return { ok: false, message: "--no-memories cannot be given with --memories, --memories-only or --memories-except" };
  if (memories !== undefined && memoriesProblem(memories) !== undefined) return { ok: false, message: `--memories-only and --memories-except need a text of 1 to ${MOST_WORD_CHARS} characters each time, and take ${MOST_MEMORY_WORDS} at most` };
  const prompt: { -readonly [K in keyof PromptSettingsChange]: PromptSettingsChange[K] } = {};
  if (values["prompt-memories"] === true) prompt.enabled = true;
  if (values["no-prompt-memories"] === true) prompt.enabled = false;
  const flags = [
    ["prompt-max-items", "maxItems", `a whole number from 1 to ${MAX_HOST_ITEMS}`],
    ["prompt-max-bytes", "maxBytes", `a whole number from 1 to ${MAX_HOST_MAX_BYTES}`],
    ["prompt-floor", "relevanceFloor", "a number such as -9 (a negative one after an equals sign: --prompt-floor=-9)"],
  ] as const;
  for (const [flag, field, what] of flags) {
    const raw = values[flag];
    if (raw === undefined) continue;
    const v = promptFlagValue(raw, field);
    if (v === undefined) return { ok: false, message: `--${flag} needs ${what}, or default` };
    prompt[field] = v;
  }
  return {
    ok: true,
    help: values.help === true,
    options: {
      ...(values["project-dir"] !== undefined ? { projectDir: values["project-dir"] } : {}),
      yes: values.yes === true,
      dryRun: values["dry-run"] === true,
      ...(values.notes !== undefined ? { notes: values.notes } : {}),
      mcp: values.mcp === true,
      sessionStart: true,
      ...(sv !== undefined ? { saihmVersion: sv } : {}),
      ...(values.guidance === true ? { guidance: true } : values["no-guidance"] === true ? { guidance: false } : {}),
      ...(values.autostart === true ? { autostart: true } : values["no-autostart"] === true ? { autostart: false } : {}),
      ...(values.brief === true ? { brief: true } : values["no-brief"] === true ? { brief: false } : {}),
      ...(helperMaxBytes !== undefined ? { helperMaxBytes } : {}),
      ...(Object.keys(prompt).length > 0 ? { prompt } : {}),
      ...(memories !== undefined ? { memories } : values["no-memories"] === true ? { memories: null } : {}),
    },
  };
}

export interface SetupBase {
  readonly nodeVersion: string;
  readonly nodeBuild?: string | undefined;
  readonly nodePath: string;
  readonly cwd: string;
  readonly homeDir: string;
  readonly xdgDataHome?: string | undefined;
  readonly claudeConfigDir?: string | undefined;
  readonly packageRoot: string;
  readonly packageVersion: string;
  readonly published?: boolean;
  readonly start?: (socket: string, deps: WaitDeps) => Promise<Began>;
  readonly uid?: number | undefined;
  readonly now: string;
}

export interface SetupTargets {
  readonly project: string;
  readonly home: HomePaths;
  readonly homeParent: string;
  readonly backups: string;
  readonly app: string;
  readonly current: string;
  readonly claudeDir: string;
  readonly settings: string;
  readonly hookClient: string;
  readonly bin: string;
  readonly notes?: string;
}

export function setupTargets(base: SetupBase, options: SetupOptions): SetupTargets {
  if (!isAbsolute(base.cwd)) throw new RangeError(`setupTargets: cwd must be an absolute path, got ${JSON.stringify(base.cwd)}`);
  const project = resolve(base.cwd, options.projectDir ?? ".");
  const home = homePaths(shmHome(base));
  const app = join(home.home, "app", base.packageVersion), current = join(home.home, "app", CURRENT);
  const claudeDir = join(project, ".claude");
  return {
    project,
    home,
    homeParent: dirname(home.home),
    backups: join(home.home, "backups"),
    app,
    current,
    claudeDir,
    settings: join(claudeDir, "settings.local.json"),
    hookClient: join(current, "dist", "host", "cli.js"),
    bin: join(current, "dist", "cli", "shm.js"),
    ...(options.notes !== undefined ? { notes: resolve(base.cwd, options.notes) } : {}),
  };
}

const CURRENT = "current";

export type LinkFact = { readonly kind: "absent" } | { readonly kind: "link"; readonly to: string } | { readonly kind: "other" };

function linkFact(path: string): LinkFact {
  try {
    return lstatSync(path).isSymbolicLink() ? { kind: "link", to: readlinkSync(path) } : { kind: "other" };
  } catch {
    return { kind: "absent" };
  }
}

export interface FileManifest {
  readonly files: readonly { readonly rel: string; readonly size: number; readonly sha256: string }[];
}

export type ManifestFact =
  | { readonly kind: "manifest"; readonly manifest: FileManifest }
  | { readonly kind: "absent" }
  | { readonly kind: "problem"; readonly reason: string; readonly top?: true; readonly blockedBy?: SearchBlocker };

export const COPY_ENTRIES = ["package.json", "dist"] as const;
const MAX_COPY_BYTES = 256 * 1024 * 1024;

const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

export function manifestOf(root: string): ManifestFact {
  const top = pathFact(root);
  if (top.kind === "absent") return { kind: "absent" };
  if (top.kind === "unreadable") return { kind: "problem", reason: `${root} could not be examined (${top.code})`, top: true, ...(top.blockedBy !== undefined ? { blockedBy: top.blockedBy } : {}) };
  if (top.kind !== "dir") return { kind: "problem", reason: `${root} is not a plain directory`, top: true };
  const files: { rel: string; size: number; sha256: string }[] = [];
  let total = 0;
  const walk = (rel: string): string | undefined => {
    let st;
    try {
      st = lstatSync(join(root, rel));
    } catch (e) {
      return `${rel} could not be read (${(e as NodeJS.ErrnoException).code ?? "error"})`;
    }
    if (st.isDirectory()) {
      for (const name of readdirSync(join(root, rel)).sort()) {
        const problem = walk(`${rel}/${name}`);
        if (problem !== undefined) return problem;
      }
      return undefined;
    }
    if (!st.isFile()) return `${rel} is a link or a special file`;
    total += st.size;
    if (total > MAX_COPY_BYTES) return `the copy would exceed ${MAX_COPY_BYTES} bytes`;
    const bytes = readFileSync(join(root, rel));
    files.push({ rel, size: bytes.length, sha256: sha256(bytes) });
    return undefined;
  };
  for (const entry of COPY_ENTRIES) {
    if (pathFact(join(root, entry)).kind === "absent") return { kind: "problem", reason: `${join(root, entry)} is missing` };
    const problem = walk(entry);
    if (problem !== undefined) return { kind: "problem", reason: problem };
  }
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { kind: "manifest", manifest: { files } };
}

export interface SetupFacts {
  readonly targets: SetupTargets;
  readonly project: PathFact;
  readonly homeParent: PathFact;
  readonly home: PathFact;
  readonly key: PathFact;
  readonly config: PathFact;
  readonly backups: PathFact;
  readonly appRoot: PathFact;
  readonly claudeDir: PathFact;
  readonly settings: PathFact;
  readonly source: ManifestFact;
  readonly copy: ManifestFact;
  readonly current: LinkFact;
  readonly notes?: PathFact;
  readonly defaultNotes?: { readonly path: string; readonly fact: PathFact };
  readonly strangersMemory?: string;
  readonly repositoryTop?: string;
  readonly topSetUp?: boolean;
  readonly goneProjects?: readonly string[];
  readonly notesReal?: { readonly recorded?: string; readonly given?: string; readonly byDefault?: string };
  readonly claudeFolders?: {
    readonly current: string;
    readonly currentReal?: string;
    readonly recorded: string;
    readonly recordedReal?: string;
    readonly sameProjects?: boolean;
    readonly admitsAll?: boolean;
  };
  readonly claudeUnresolved?: readonly { readonly dir: string; readonly failure: UnresolvedFolder }[];
  readonly sockets?: Readonly<Record<string, string>>;
  readonly otherSettings?: readonly { readonly project: string; readonly held: boolean | { readonly problem: string } }[];
  readonly otherPromptSettings?: readonly { readonly project: string; readonly held: boolean | { readonly problem: string } }[];
  readonly otherProjects?: readonly {
    readonly project: string;
    readonly folder: "present" | "absent";
    readonly held: boolean | { readonly problem: string };
    readonly runs?: string;
  }[];
  readonly lastEntries?: { readonly [E in "PreToolUse" | "UserPromptSubmit"]?: { readonly backup: string; readonly entry: DroppedEntry } };
}

export interface SetupEnv extends SetupBase {
  readonly options: SetupOptions;
  readonly facts: SetupFacts;
}

export function defaultNotesPaths(base: SetupBase, projectReal: string, top: string | undefined): readonly string[] {
  return [...new Set([...(top !== undefined ? [top] : []), projectReal])].flatMap((dir) => claudeProjectDirs(claudeConfigDir(base), dir)).map((dir) => join(dir, "memory"));
}

const ADMISSION_PROBE = "shm-setup-admission-probe";

function shmCommandsIn(text: string | undefined): ShmHookCommand[] {
  if (text === undefined) return [];
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return [];
  }
  const found: ShmHookCommand[] = [];
  const hooks = isPlainObject(root) ? root["hooks"] : undefined;
  if (!isPlainObject(hooks)) return [];
  for (const groups of Object.values(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      if (!isPlainObject(g) || !Array.isArray(g["hooks"])) continue;
      for (const h of g["hooks"] as unknown[]) {
        const shape = isPlainObject(h) && typeof h["command"] === "string" ? parseShmHookCommand(h["command"]) : undefined;
        if (shape !== undefined) found.push(shape);
      }
    }
  }
  return found;
}

export const shmSocketsIn = (text: string | undefined): string[] => [...new Set(shmCommandsIn(text).flatMap((c) => (c.socket !== undefined ? [c.socket] : [])))];

const shmProjectsIn = (text: string | undefined): string[] => [...new Set(shmCommandsIn(text).map((c) => c.project))];

export function isStrangersMemory(notes: string, claudeDir: string, projects: readonly string[]): boolean {
  if (basename(notes) !== "memory" || dirname(dirname(notes)) !== join(claudeDir, "projects")) return false;
  const name = basename(dirname(notes));
  return !projects.some((project) => [project, repositoryOf(project)?.top ?? project].some((p) => claudeProjectSlugs(p).includes(name)));
}

export function observeSetup(t: SetupTargets, base: SetupBase, options?: SetupOptions): SetupFacts {
  const project = pathFact(t.project, { follow: true, real: true });
  const projectReal = project.kind === "dir" ? (project.real ?? t.project) : undefined;
  const claudeKnown = claudeConfigDirProblem(base.claudeConfigDir) === undefined;
  const top = projectReal !== undefined ? repositoryOf(projectReal)?.top : undefined;
  const dns = projectReal !== undefined && claudeKnown ? defaultNotesPaths(base, projectReal, top) : [];
  const dn = dns.find((path) => pathFact(path, { follow: true }).kind === "dir") ?? dns[0];
  const config = pathFact(t.home.config, { withText: true });
  const parsed = config.kind === "file" && config.text !== undefined && (base.uid === undefined || config.uid === base.uid) ? parseConfig(config.text) : undefined;
  const recorded = parsed?.ok === true ? parsed.config : undefined;
  const settings = pathFact(t.settings, { withText: true });
  const real = new Map<string, string | undefined>();
  const realOf = (dir: string): string | undefined => {
    if (!real.has(dir)) real.set(dir, realOrUndefined(dir));
    return real.get(dir);
  };
  const kernelReal = new Map<string, string | undefined>();
  const kernelRealOf = (dir: string): string | undefined => {
    if (!kernelReal.has(dir)) kernelReal.set(dir, kernelRealOrUndefined(dir));
    return kernelReal.get(dir);
  };
  const realIf = (key: "recorded" | "given" | "byDefault", dir: string | null | undefined): { readonly [K in typeof key]?: string } => {
    const at = typeof dir === "string" ? kernelRealOf(dir) : undefined;
    return at !== undefined ? { [key]: at } : {};
  };
  const notesReal = { ...realIf("recorded", recorded?.notes), ...realIf("given", t.notes), ...realIf("byDefault", dn) };
  const gone = projectReal !== undefined ? shmProjectsIn(settings.kind === "file" ? settings.text : undefined).filter((pr) => pr !== projectReal && pathFact(pr, { follow: true }).kind === "absent") : [];
  const inRepository = projectReal !== undefined && top !== undefined && top !== projectReal && servesFolder(top, projectReal);
  const topSetUp = inRepository ? hasOwnSetup(top, ["settings.local.json"]) : undefined;
  const sockets = Object.create(null) as Record<string, string>;
  for (const s of [t.home.socket, ...shmSocketsIn(settings.kind === "file" ? settings.text : undefined)]) sockets[s] = socketIdentity(s, kernelRealOf);
  let claudeFolders: SetupFacts["claudeFolders"];
  if (recorded !== undefined && claudeKnown) {
    const current = claudeConfigDir(base);
    const currentReal = realOf(current);
    const recordedReal = realOf(recorded.claudeConfigDir);
    const currentProjects = realOf(join(current, "projects"));
    const sameProjects = currentProjects !== undefined && currentProjects === realOf(join(recorded.claudeConfigDir, "projects"));
    const served = projectReal !== undefined && !recorded.projects.includes(projectReal) ? [...recorded.projects, projectReal] : recorded.projects;
    const admitsAll = served.length > 0 && served.every((pr) =>
      claudeProjectDirs(current, pr).every((dir) =>
        claudeProjectDirs(recorded.claudeConfigDir, pr).some((from) => sessionsUnder(from)({ sessionId: ADMISSION_PROBE, transcriptPath: join(dir, `${ADMISSION_PROBE}.jsonl`) }))),
    );
    claudeFolders = {
      current,
      ...(currentReal !== undefined ? { currentReal } : {}),
      recorded: recorded.claudeConfigDir,
      ...(recordedReal !== undefined ? { recordedReal } : {}),
      sameProjects,
      admitsAll,
    };
  }
  const claudeUnresolved: { dir: string; failure: UnresolvedFolder }[] = [];
  if (claudeKnown) {
    for (const dir of new Set([claudeConfigDir(base), ...(recorded !== undefined ? [recorded.claudeConfigDir] : [])])) {
      const failure = claudeFolderUnresolved(dir);
      if (failure !== undefined) claudeUnresolved.push({ dir, failure });
    }
  }
  const guidance = options?.guidance ?? recorded?.guidance === true;
  const promptOn = promptSettingsInEffect(resolvePromptSettings(recorded?.prompt, options?.prompt)).enabled;
  const sameSocket = sameSocketAs(t.home.socket, (s) => socketIdentity(s, kernelRealOf));
  const turnedOn = [...(guidance ? ["PreToolUse" as const] : []), ...(promptOn ? ["UserPromptSubmit" as const] : [])];
  const lastEntries =
    projectReal !== undefined && turnedOn.length > 0
      ? lastShmEntries(t.backups, settings, { project: projectReal, socket: t.home.socket, command: hookCommand(base.nodePath, t.hookClient, projectReal, t.home.socket), sameSocket }, turnedOn, base.uid)
      : undefined;
  return {
    targets: t,
    project,
    homeParent: pathFact(t.homeParent, { follow: true }),
    home: pathFact(t.home.home),
    key: pathFact(t.home.key),
    config,
    backups: pathFact(t.backups),
    appRoot: pathFact(dirname(t.app)),
    claudeDir: pathFact(t.claudeDir),
    settings,
    source: manifestOf(base.packageRoot),
    copy: manifestOf(t.app),
    current: linkFact(t.current),
    ...(t.notes !== undefined ? { notes: pathFact(t.notes, { follow: true, real: true }) } : {}),
    ...(dn !== undefined ? { defaultNotes: { path: dn, fact: pathFact(dn, { follow: true }) } } : {}),
    ...(top !== undefined ? { repositoryTop: top } : {}),
    ...(recorded?.notes != null && projectReal !== undefined && isStrangersMemory(recorded.notes, recorded.claudeConfigDir, [...recorded.projects, projectReal]) ? { strangersMemory: recorded.notes } : {}),
    notesReal,
    ...(gone.length > 0 ? { goneProjects: gone } : {}),
    ...(topSetUp !== undefined ? { topSetUp } : {}),
    ...(claudeFolders !== undefined ? { claudeFolders } : {}),
    ...(claudeKnown ? { claudeUnresolved } : {}),
    sockets,
    ...(recorded !== undefined && projectReal !== undefined && !guidance
      ? {
          otherSettings: recorded.projects
            .filter((pr) => pr !== projectReal)
            .map((pr) => ({
              project: pr,
              held: holdsGuidanceEntry(pathFact(join(pr, ".claude", "settings.local.json"), { withText: true }), hookCommand(base.nodePath, t.hookClient, pr, t.home.socket), pr, t.home.socket, sameSocket),
            })),
        }
      : {}),
    ...(recorded !== undefined && projectReal !== undefined
      ? {
          otherProjects: recorded.projects
            .filter((pr) => pr !== projectReal)
            .map((pr) => {
              const folder = pathFact(pr, { follow: true }).kind === "absent" ? ("absent" as const) : ("present" as const);
              const its = pathFact(join(pr, ".claude", "settings.local.json"), { withText: true }), command = hookCommand(base.nodePath, t.hookClient, pr, t.home.socket);
              const runs = copyNamed(its, command, pr, t.home.socket, sameSocket);
              return { project: pr, folder, held: holdsShmEntry(its, command, pr, t.home.socket, sameSocket), ...(runs !== undefined ? { runs } : {}) };
            }),
        }
      : {}),
    ...(lastEntries !== undefined ? { lastEntries } : {}),
    ...(recorded !== undefined && projectReal !== undefined && !promptOn
      ? {
          otherPromptSettings: recorded.projects
            .filter((pr) => pr !== projectReal)
            .map((pr) => ({
              project: pr,
              held: holdsGuidanceEntry(pathFact(join(pr, ".claude", "settings.local.json"), { withText: true }), hookCommand(base.nodePath, t.hookClient, pr, t.home.socket), pr, t.home.socket, sameSocket, "UserPromptSubmit"),
            })),
        }
      : {}),
  };
}

function sameSocketAs(socket: string, identity: (s: string) => string): (s: string) => boolean {
  const own = identity(socket);
  return (s) => s === socket || identity(s) === own;
}

function sameClaudeFolder(cf: NonNullable<SetupFacts["claudeFolders"]>): boolean {
  if (cf.currentReal !== undefined && cf.recordedReal !== undefined) return cf.currentReal === cf.recordedReal;
  return resolve(cf.recorded) === cf.current;
}

export type HookEvent = "UserPromptSubmit" | "PreToolUse" | "SessionStart" | "SubagentStart";

export interface HookEntry {
  readonly event: HookEvent;
  readonly matcher?: string;
  readonly command: string;
  readonly timeout: number;
}

export const HOOK_TIMEOUT_SECONDS = 10;

export type MergeResult =
  | {
      readonly ok: true;
      readonly changed: boolean;
      readonly text: string;
      readonly added: readonly HookEvent[];
      readonly replaced: readonly string[];
      readonly removed: number;
      readonly removedMatchers: readonly string[];
      readonly removals: readonly RemovedCopy[];
      readonly dropped: readonly HookEvent[];
      readonly droppedEntries: readonly DroppedEntry[];
      readonly otherSockets: readonly string[];
      readonly otherProjects: readonly string[];
      readonly unreadable?: readonly string[];
    }
  | { readonly ok: false; readonly reason: string };

export interface RemovedCopy {
  readonly event: HookEvent;
  readonly matcher: string | null | undefined;
  readonly kept: string | null | undefined;
}

export interface DroppedEntry {
  readonly event: HookEvent;
  readonly matcher: string | null | undefined;
  readonly timeout: unknown;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const matcherOf = (group: Record<string, unknown>): string | null | undefined => (!("matcher" in group) ? undefined : typeof group["matcher"] === "string" ? group["matcher"] : null);

const SHM_EVENTS: readonly HookEvent[] = ["UserPromptSubmit", "PreToolUse", "SessionStart", "SubagentStart"];

export function mergeHookEntries(
  text: string | undefined,
  entries: readonly HookEntry[],
  own: { readonly project: string; readonly socket: string; readonly sameSocket?: (socket: string) => boolean; readonly command?: string; readonly goneProjects?: readonly string[] },
  drop: readonly HookEvent[] = [],
): MergeResult {
  const isOwnSocket = own.sameSocket ?? ((s: string): boolean => s === own.socket);
  const both = entries.find((e) => drop.includes(e.event));
  if (both !== undefined) throw new RangeError(`mergeHookEntries: ${both.event} is both added and dropped`);
  let root: Record<string, unknown> = {};
  if (text !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, reason: "is not valid JSON" };
    }
    if (!isPlainObject(parsed)) return { ok: false, reason: "does not hold a JSON object" };
    root = parsed;
  }
  const hooksIn = root["hooks"];
  if (hooksIn !== undefined && !isPlainObject(hooksIn)) return { ok: false, reason: 'has a "hooks" value that is not an object' };
  const hooks: Record<string, unknown> = { ...(hooksIn ?? {}) };
  const added: HookEvent[] = [];
  const replaced: string[] = [];
  const otherSockets = new Set<string>();
  const otherProjects = new Set<string>();
  const unreadable = new Set<string>();
  const droppedEvents: HookEvent[] = [];
  const droppedEntries: DroppedEntry[] = [];
  let removed = 0;
  const removedMatchers = new Set<string>();
  const removals: RemovedCopy[] = [];
  let changed = false;
  const shared = entries[0]?.command ?? own.command;
  for (const event of SHM_EVENTS) {
    const e = entries.find((x) => x.event === event);
    const listIn = hooks[event];
    const command = e?.command ?? shared;
    if ((listIn === undefined && e === undefined) || command === undefined) continue;
    if (listIn !== undefined && !Array.isArray(listIn)) return { ok: false, reason: `has a "hooks.${event}" value that is not a list` };
    const groups = (listIn as unknown[] | undefined) ?? [];
    for (const [i, group] of groups.entries()) {
      const where = `entry ${i + 1} of "hooks.${event}"`;
      if (!isPlainObject(group)) return { ok: false, reason: `has an ${where} that is not an object` };
      if (!Array.isArray(group["hooks"])) return { ok: false, reason: `has an ${where} without a "hooks" list` };
      if ((group["hooks"] as unknown[]).some((h) => !isPlainObject(h))) return { ok: false, reason: `has a hook in ${where} that is not an object` };
    }
    const dropping = drop.includes(event);
    let seen = false;
    let keptMatcher: string | null | undefined;
    let eventChanged = false;
    let droppedHere = 0;
    const out: unknown[] = [];
    for (const group of groups as Record<string, unknown>[]) {
      const kept: Record<string, unknown>[] = [];
      let dropped = 0;
      for (const h of group["hooks"] as Record<string, unknown>[]) {
        const cmd = h["type"] === "command" && typeof h["command"] === "string" ? h["command"] : undefined;
        const shape = cmd !== undefined ? parseShmHookCommand(cmd) : undefined;
        const here = shape?.socket !== undefined && isOwnSocket(shape.socket);
        const ours = cmd === command || (shape !== undefined && (shape.project === own.project ? shape.socket === undefined || here : here && own.goneProjects?.includes(shape.project) === true));
        if (!ours) {
          if (shape?.socket !== undefined && shape.project === own.project) otherSockets.add(shape.socket);
          if (shape?.socket !== undefined && shape.project !== own.project && isOwnSocket(shape.socket)) otherProjects.add(shape.project);
          if (shape === undefined && cmd !== undefined && cmd.includes("/dist/host/cli.js")) unreadable.add(cmd);
          kept.push(h);
        } else if (dropping) {
          droppedHere += 1;
          dropped += 1;
          droppedEntries.push({ event, matcher: matcherOf(group), timeout: h["timeout"] });
          eventChanged = true;
        } else if (!seen) {
          seen = true;
          keptMatcher = matcherOf(group);
          if (cmd !== command) {
            replaced.push(cmd!);
            kept.push({ ...h, command });
            eventChanged = true;
          } else kept.push(h);
        } else {
          removed += 1;
          if (typeof group["matcher"] === "string") removedMatchers.add(group["matcher"]);
          removals.push({ event, matcher: matcherOf(group), kept: keptMatcher });
          dropped += 1;
          eventChanged = true;
        }
      }
      if (dropped > 0 && kept.length === 0) continue;
      out.push(dropped > 0 || kept.some((h, i) => h !== (group["hooks"] as unknown[])[i]) ? { ...group, hooks: kept } : group);
    }
    if (!seen && e !== undefined) {
      out.push({ ...(e.matcher !== undefined ? { matcher: e.matcher } : {}), hooks: [{ type: "command", command: e.command, timeout: e.timeout }] });
      added.push(event);
      eventChanged = true;
    }
    if (droppedHere > 0) droppedEvents.push(event);
    if (eventChanged) {
      if (dropping && out.length === 0) delete hooks[event];
      else hooks[event] = out;
      changed = true;
    }
  }
  const result = { added, replaced, removed, removedMatchers: [...removedMatchers], removals, dropped: droppedEvents, droppedEntries, otherSockets: [...otherSockets], otherProjects: [...otherProjects], ...(unreadable.size > 0 ? { unreadable: [...unreadable] } : {}) };
  if (!changed) return { ok: true, changed: false, text: text ?? "", ...result };
  return { ok: true, changed: true, text: `${JSON.stringify({ ...root, hooks }, null, 2)}\n`, ...result };
}

export type SetupStep =
  | { readonly kind: "node"; readonly version: string; readonly path: string; readonly build?: string }
  | { readonly kind: "home"; readonly path: string; readonly status: "create" | "unchanged"; readonly createParents: boolean }
  | { readonly kind: "key"; readonly path: string; readonly status: "create" | "unchanged" }
  | { readonly kind: "app"; readonly path: string; readonly status: "create" | "update" | "unchanged"; readonly source: string; readonly manifest: FileManifest }
  | { readonly kind: "config"; readonly path: string; readonly status: "create" | "update" | "unchanged"; readonly config: ShmConfig; readonly expected: string | null }
  | { readonly kind: "current"; readonly path: string; readonly status: "create" | "update" | "unchanged"; readonly to: string; readonly was?: string }
  | { readonly kind: "verify"; readonly nodePath: string; readonly client: string; readonly project: string; readonly socket: string }
  | {
      readonly kind: "settings";
      readonly path: string;
      readonly status: "create" | "update" | "unchanged";
      readonly added: readonly HookEvent[];
      readonly replaced: readonly string[];
      readonly removed: number;
      readonly removedMatchers: readonly string[];
      readonly removals?: readonly RemovedCopy[];
      readonly dropped: readonly HookEvent[];
      readonly restored?: readonly { readonly event: HookEvent; readonly matcher?: string; readonly timeout: number; readonly backup: string }[];
      readonly text: string;
      readonly expected: string | null;
      readonly backupDir: string;
      readonly backup?: string;
      readonly fromMode?: number;
      readonly createDir?: string;
      readonly command: string;
    }
  | { readonly kind: "mcp"; readonly command: string };

export interface SetupPlan {
  readonly ok: boolean;
  readonly refusals: readonly string[];
  readonly steps: readonly SetupStep[];
  readonly notes: readonly string[];
}

function stamp(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(iso)) throw new RangeError(`planSetup: now must be an ISO UTC time, got ${JSON.stringify(iso)}`);
  return iso.replace(/[-:.]/g, "");
}

function blockedClause(f: PathFact, home: string, uid: number | undefined): string {
  return f.kind === "unreadable" && f.blockedBy !== undefined ? `; ${searchRemedy(f.blockedBy, home, uid)}` : "";
}

function plainDirProblem(f: PathFact, what: string, home: string, uid: number | undefined): string | undefined {
  switch (f.kind) {
    case "absent":
    case "dir":
      return undefined;
    case "symlink":
      return `${what} is a symbolic link; refusing to guess where it points`;
    case "unreadable":
      return `${what} could not be examined (${f.code})${blockedClause(f, home, uid)}`;
    default:
      return `${what} exists and is not a directory`;
  }
}

function notAFile(f: PathFact): string {
  return f.kind === "symlink" ? "is a symbolic link" : f.kind === "unreadable" ? `could not be read (${f.code})` : "is not a regular file";
}

function hookCommand(nodePath: string, hookClient: string, project: string, socket: string): string {
  return [nodePath, hookClient, "--project-dir", project, "--socket", socket].map(shellQuote).join(" ");
}

export function holdsGuidanceEntry(
  fact: PathFact,
  command: string,
  project: string,
  socket: string,
  sameSocket?: (socket: string) => boolean,
  event: "PreToolUse" | "UserPromptSubmit" = "PreToolUse",
): boolean | { readonly problem: string } {
  if (fact.kind === "absent") return false;
  if (fact.kind !== "file") return { problem: notAFile(fact) };
  if (fact.text === undefined) return { problem: fact.tooLarge === true ? "is too large to be a settings file" : "is not UTF-8 text" };
  const own = { project, socket, command, ...(sameSocket !== undefined ? { sameSocket } : {}) };
  const probe = mergeHookEntries(fact.text, [], own, [event]);
  return probe.ok ? probe.dropped.includes(event) : { problem: probe.reason };
}

export function holdsShmEntry(fact: PathFact, command: string, project: string, socket: string, sameSocket?: (socket: string) => boolean): boolean | { readonly problem: string } {
  if (fact.kind === "absent") return false;
  if (fact.kind !== "file") return { problem: notAFile(fact) };
  if (fact.text === undefined) return { problem: fact.tooLarge === true ? "is too large to be a settings file" : "is not UTF-8 text" };
  const probe = mergeHookEntries(fact.text, [], { project, socket, command, ...(sameSocket !== undefined ? { sameSocket } : {}) }, SHM_EVENTS);
  return probe.ok ? probe.dropped.length > 0 : { problem: probe.reason };
}

function versionNamed(command: string): string | undefined {
  const name = /\/app\/([^/]+)\/dist\/host\/cli\.js$/.exec(parseShmHookCommand(command)?.client ?? "")?.[1];
  return name === CURRENT ? undefined : name;
}

function copyNamed(fact: PathFact, command: string, project: string, socket: string, sameSocket: (socket: string) => boolean): string | undefined {
  if (fact.kind !== "file" || fact.text === undefined) return undefined;
  const probe = mergeHookEntries(fact.text, [], { project, socket, command, sameSocket });
  return probe.ok ? probe.replaced.map(versionNamed).find((v) => v !== undefined) : undefined;
}

const SETTINGS_BACKUP_NAME = /^[0-9a-f]{12}-\d{8}T\d{6}(?:\d{3})?Z\.settings\.local\.json$/;
const LAST_ENTRY_BACKUPS = 64;

export function lastShmEntries(
  backups: string,
  settings: PathFact,
  own: { readonly project: string; readonly socket: string; readonly command: string; readonly sameSocket?: (socket: string) => boolean },
  events: readonly ("PreToolUse" | "UserPromptSubmit")[],
  uid?: number,
): SetupFacts["lastEntries"] {
  const wanted = events.filter((e) => holdsGuidanceEntry(settings, own.command, own.project, own.socket, own.sameSocket, e) === false);
  if (wanted.length === 0) return undefined;
  let names: string[];
  try {
    names = readdirSync(backups);
  } catch {
    return undefined;
  }
  const prefix = `${shortHash(own.project)}-`;
  const newest = names.filter((n) => n.startsWith(prefix) && SETTINGS_BACKUP_NAME.test(n)).sort().reverse().slice(0, LAST_ENTRY_BACKUPS);
  const found: { -readonly [E in "PreToolUse" | "UserPromptSubmit"]?: { readonly backup: string; readonly entry: DroppedEntry } } = {};
  for (const name of newest) {
    const left = wanted.filter((e) => found[e] === undefined);
    if (left.length === 0) break;
    const path = join(backups, name);
    const fact = pathFact(path, { withText: true });
    if (fact.kind !== "file" || fact.text === undefined || (uid !== undefined && fact.uid !== uid)) continue;
    const probe = mergeHookEntries(fact.text, [], own, left);
    if (!probe.ok) continue;
    for (const entry of probe.droppedEntries) {
      const e = entry.event;
      if ((e === "PreToolUse" || e === "UserPromptSubmit") && found[e] === undefined) found[e] = { backup: path, entry };
    }
  }
  return found.PreToolUse !== undefined || found.UserPromptSubmit !== undefined ? found : undefined;
}

function staleEntryNotes(
  notes: string[],
  theirs: readonly { readonly project: string; readonly held: boolean | { readonly problem: string } }[],
  what: string,
  event: HookEvent,
  when: string,
): void {
  const stale: string[] = [];
  const unchecked: string[] = [];
  for (const o of theirs) {
    if (o.held === true) stale.push(o.project);
    else if (o.held !== false) unchecked.push(`${shown(join(o.project, ".claude", "settings.local.json"))} ${shown(o.held.problem)}`);
  }
  if (stale.length > 0) {
    const where = stale.length === 1 ? `another project of this SHM home, ${shown(stale[0]!)}` : `${stale.length} other projects of this SHM home (${stale.map(shown).join(", ")})`;
    const remedy = stale.length === 1 ? `run: shm setup --project-dir ${shownArg(stale[0]!)}` : "run shm setup --project-dir <project> in each";
    notes.push(`${what}: off, but SHM's ${event} hook entry is still in the settings of ${where}: it starts Node ${when} there, for a reply of silence; to remove it, ${remedy}`);
  }
  if (unchecked.length > 0) {
    notes.push(`${what}: off; could not check whether SHM's ${event} hook entry is still in the settings of ${unchecked.length === 1 ? "another project" : "other projects"} of this SHM home: ${unchecked.join("; ")}`);
  }
}

function othersWritable(f: PathFact, what: string): string | undefined {
  return f.kind === "dir" && (f.mode & 0o002) !== 0 ? `${what} is writable by every local account (mode ${octal(f.mode)}); close it yourself (chmod o-w) and run setup again` : undefined;
}

function notPrivate(f: PathFact, what: string, path: string): string | undefined {
  return f.kind === "dir" && (f.mode & 0o777) !== 0o700
    ? `${what} has mode ${octal(f.mode)}; it must be 0700, and setup never changes the mode of a directory it finds. If it is yours alone, run: chmod 700 ${shownArg(path)}`
    : undefined;
}

const sameManifest = (a: FileManifest, b: FileManifest): boolean => JSON.stringify(a.files) === JSON.stringify(b.files);

const VERSION_DIR = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;

export function planSetup(env: SetupEnv): SetupPlan {
  const nodeProblem = nodeVersionProblem(env.nodeVersion);
  if (nodeProblem !== undefined) return { ok: false, refusals: [nodeProblem], steps: [], notes: [] };
  const envProblem = claudeConfigDirProblem(env.claudeConfigDir);
  if (envProblem !== undefined) return { ok: false, refusals: [envProblem], steps: [], notes: [] };
  const refusals: string[] = [];
  const notes: string[] = [];
  const steps: SetupStep[] = [{ kind: "node", version: env.nodeVersion, path: env.nodePath, ...(env.nodeBuild !== undefined ? { build: env.nodeBuild } : {}) }];
  const t = setupTargets(env, env.options);
  const f = env.facts;
  if (JSON.stringify(f.targets) !== JSON.stringify(t)) throw new Error("planSetup: the facts were observed for other targets");
  if (t.notes !== undefined && f.notes === undefined) throw new Error("planSetup: no observation for the notes folder");
  if (!isAbsolute(env.nodePath)) refusals.push(`the running Node's path is not absolute (${shownJson(env.nodePath)}); the hook entries need one`);

  if (!isAbsolute(t.home.home)) refusals.push(`SHM's home must be an absolute path; set HOME or XDG_DATA_HOME (got ${shownJson(t.home.home)})`);
  const sock = socketPathProblem(t.home.socket);
  if (sock !== undefined) refusals.push(`the service socket in SHM's home cannot be used: ${shown(sock)}; set XDG_DATA_HOME to a shorter absolute path`);
  const parent = f.homeParent;
  if (parent.kind === "unreadable") refusals.push(`${shown(t.homeParent)} could not be examined (${parent.code})${blockedClause(parent, t.home.home, env.uid)}`);
  else if (parent.kind !== "absent" && parent.kind !== "dir") refusals.push(`${shown(t.homeParent)} exists and is not a directory`);
  const home = f.home;
  const shmDir = (fact: PathFact, what: string, path: string): string | undefined =>
    plainDirProblem(fact, what, t.home.home, env.uid) ?? (fact.kind === "dir" && env.uid !== undefined && fact.uid !== env.uid ? `${what} belongs to another account` : undefined) ?? notPrivate(fact, what, path);
  const homeProblem = shmDir(home, `SHM's home ${shown(t.home.home)}`, t.home.home);
  if (homeProblem !== undefined) refusals.push(homeProblem);
  else if (home.kind === "absent") steps.push({ kind: "home", path: t.home.home, status: "create", createParents: parent.kind === "absent" });
  else steps.push({ kind: "home", path: t.home.home, status: "unchanged", createParents: false });
  for (const [fact, path] of [[f.backups, t.backups], [f.appRoot, dirname(t.app)]] as const) {
    const problem = shmDir(fact, shown(path), path);
    if (problem !== undefined) refusals.push(problem);
  }

  const key = f.key;
  if (key.kind === "absent") steps.push({ kind: "key", path: t.home.key, status: "create" });
  else {
    const problem = storeKeyProblem(key, env.uid);
    if (problem !== undefined && key.kind === "unreadable") refusals.push(`${shown(t.home.key)}: ${problem}${blockedClause(key, t.home.home, env.uid)}`);
    else if (problem !== undefined) refusals.push(`${shown(t.home.key)}: ${problem}. Setup never replaces a store key; move this file aside yourself if it should go`);
    else steps.push({ kind: "key", path: t.home.key, status: "unchanged" });
  }

  if (!VERSION_DIR.test(env.packageVersion)) refusals.push(`the package version ${shownJson(env.packageVersion)} cannot name a directory`);
  let sourceManifest: FileManifest | undefined;
  if (f.source.kind === "manifest") sourceManifest = f.source.manifest;
  else refusals.push(`the package cannot be copied: ${shown(f.source.kind === "problem" ? f.source.reason : `${env.packageRoot} is missing`)}; build the package first (npm run build)`);
  if (f.copy.kind === "problem" && f.copy.top === true) {
    refusals.push(`the pinned copy cannot be used: ${shown(f.copy.reason)}${f.copy.blockedBy !== undefined ? `; ${searchRemedy(f.copy.blockedBy, t.home.home, env.uid)}` : ""}`);
  }
  else if (sourceManifest !== undefined) {
    if (!sourceManifest.files.some((x) => x.rel === "dist/host/cli.js")) refusals.push(`the package has no dist/host/cli.js to copy; build the package first (npm run build)`);
    const status = f.copy.kind === "absent" ? "create" : f.copy.kind === "manifest" && sameManifest(f.copy.manifest, sourceManifest) ? "unchanged" : "update";
    steps.push({ kind: "app", path: t.app, status, source: env.packageRoot, manifest: sourceManifest });
  }
  const link = f.current, linkStatus = link.kind === "absent" ? "create" : link.kind === "link" && link.to === env.packageVersion ? "unchanged" : "update";
  if (link.kind === "other") refusals.push(`${shown(t.current)} is not a link; SHM keeps a link there to the copy that the hooks run. Move it aside yourself`);

  const project = f.project;
  let projectReal: string | undefined;
  if (project.kind === "dir") projectReal = project.real ?? t.project;
  else refusals.push(project.kind === "absent" ? `the project directory ${shown(t.project)} does not exist` : `the project directory ${shown(t.project)} is not a directory`);
  const accountHome = isAbsolute(env.homeDir) ? resolve(env.homeDir) : undefined;
  if (env.options.projectDir === undefined && (t.project === accountHome || projectReal === accountHome)) {
    refusals.push(`the project directory is your home directory (${shown(t.project)}); run setup from the project's directory, or pass --project-dir to mean it`);
  }

  let existing: ShmConfig | undefined;
  let configText: string | null = null;
  const config = f.config;
  const configShown = shown(t.home.config);
  if (config.kind === "file") {
    if (env.uid !== undefined && config.uid !== env.uid) refusals.push(`${configShown} belongs to another account; refusing to guess`);
    else if (config.tooLarge === true || config.notUtf8 === true || config.text === undefined) refusals.push(`${configShown} is not readable UTF-8 text; refusing to guess`);
    else {
      configText = config.text;
      const parsed = parseConfig(config.text);
      if (parsed.ok) existing = parsed.config;
      else refusals.push(`${configShown}: ${shown(parsed.reason)}; refusing to guess: ${CONFIG_RESET}`);
    }
  } else if (config.kind === "unreadable" && config.found !== undefined && env.uid !== undefined && config.found.uid !== env.uid) {
    refusals.push(`${configShown} belongs to another account; refusing to guess`);
  } else if (config.kind === "unreadable" && config.code === "EACCES") {
    refusals.push(`${configShown} ${notAFile(config)}; refusing to guess; ${unreadableConfigRemedy(t.home.config, config, env.uid)}, then run setup again`);
  } else if (config.kind !== "absent") {
    refusals.push(`${configShown} ${notAFile(config)}; refusing to guess`);
  }
  for (const u of f.claudeUnresolved ?? []) refusals.push(claudeFolderProblem(u.dir, u.failure, env.uid));
  let claudeDir = claudeConfigDir(env);
  const folders = f.claudeFolders;
  if (existing !== undefined && (folders === undefined || folders.current !== claudeDir || folders.recorded !== existing.claudeConfigDir)) {
    throw new Error("planSetup: Claude Code's folders were not observed for this config");
  }
  if (existing !== undefined && folders !== undefined && !sameClaudeFolder(folders)) {
    if (folders.sameProjects === true || folders.admitsAll === true) {
      notes.push(
        `Claude Code folder: this run's, ${shown(claudeDir)}, is not the recorded ${shown(existing.claudeConfigDir)}, but ${folders.sameProjects === true ? "its projects folder is the recorded one's" : "serve admits each project's sessions from it"}, so serve admits the same sessions; the recorded folder is kept`,
      );
      claudeDir = existing.claudeConfigDir;
    } else {
      const recordedDir = shown(existing.claudeConfigDir);
      refusals.push(
        `Claude Code folder: this SHM home (${shown(t.home.home)}) admits hook sessions from ${recordedDir} for ${existing.projects.map(shown).join(", ")}, and this run's Claude Code folder is ${shown(claudeDir)} (CLAUDE_CONFIG_DIR, else ~/.claude). ` +
          "One SHM home admits from one Claude Code folder, so recording this run's would silence every session still under the other. " +
          `Either run setup again with CLAUDE_CONFIG_DIR=${shownArg(existing.claudeConfigDir)}, or give this project its own SHM home: XDG_DATA_HOME=<another directory> shm setup${projectReal !== undefined ? ` --project-dir ${shownArg(projectReal)}` : ""}, and run that home's service the same way (XDG_DATA_HOME=<the same directory> shm serve). ` +
          `If Claude Code's folder has moved for good: ${CONFIG_RESET}`,
      );
    }
  }
  if (projectReal !== undefined && f.defaultNotes === undefined) throw new Error("planSetup: no observation for the default notes folder");
  const recorded = existing?.notes ?? null;
  const enteredByRecord = existing !== undefined && (promptSettingsInEffect(existing.prompt).enabled || existing.guidance === true);
  const gone = new Set(
    projectReal === undefined ? [] : (f.otherProjects ?? []).filter((o) => o.folder === "absent" || (enteredByRecord && o.held === false)).map((o) => o.project),
  );
  for (const g of gone) {
    const why = f.otherProjects?.find((o) => o.project === g)?.folder === "absent" ? "its folder is gone" : `${shown(join(g, ".claude", "settings.local.json"))} holds no SHM hook entry for this home`;
    notes.push(`projects: ${shown(g)} is taken off this SHM home (${why}); its sessions are no longer served`);
  }
  const behind = (f.otherProjects ?? []).filter((o) => o.runs !== undefined);
  if (behind.length > 0) {
    notes.push(`${behind.length === 1 ? "one more project" : `${behind.length} more projects`} of this SHM home still ${behind.length === 1 ? "runs" : "run"} the hooks of an older version: run setup there too, this once: ${behind.map((o) => `${shown(o.project)} (${shown(o.runs!)})`).join(", ")}`);
  }
  const others = projectReal !== undefined ? (existing?.projects ?? []).filter((p) => p !== projectReal && !gone.has(p)) : [];
  const registered = projectReal !== undefined && existing?.projects.includes(projectReal) === true;
  let wanted: string | null | undefined;
  const left = !registered && others.length === 0 && gone.size > 0 && recorded !== null;
  const notesOpen = f.notes !== undefined && t.notes !== undefined ? othersWritable(f.notes, `--notes: ${shown(t.notes)}`) : undefined;
  if (notesOpen !== undefined) refusals.push(notesOpen);
  if (t.notes !== undefined) {
    if (f.notes?.kind === "dir") wanted = t.notes;
    else refusals.push(`--notes: ${shown(t.notes)} is not a directory`);
  } else if (registered && (recorded !== null || others.length > 0)) {
    if (recorded !== null) {
      const real = f.notesReal;
      const isOwn = recorded === f.defaultNotes!.path || (real?.recorded !== undefined && real.recorded === real.byDefault);
      const its = f.defaultNotes!.fact.kind === "dir" ? `, ${shown(f.defaultNotes!.path)}` : "";
      notes.push(`notes: ${shown(recorded)} (already recorded${isOwn ? "" : `; it is not this project's own Claude Code memory folder${its}`}; pass --notes <dir> to change it)`);
      if (f.strangersMemory === recorded) {
        notes.push(`notes: ${shown(recorded)} is the Claude Code memory folder of another project, none of those this SHM home serves (${[...others, projectReal!].map(shown).join(", ")}); unless that is meant, name this project's own with --notes`);
      }
    }
  } else if (projectReal !== undefined && f.defaultNotes !== undefined) {
    if (!defaultNotesPaths(env, projectReal, f.repositoryTop).includes(f.defaultNotes.path)) throw new Error("planSetup: the default notes folder was observed for another project");
    const defaultOpen = othersWritable(f.defaultNotes.fact, `the notes folder ${shown(f.defaultNotes.path)}`);
    if (defaultOpen !== undefined) refusals.push(defaultOpen);
    const found = f.defaultNotes.fact.kind === "dir" ? f.defaultNotes.path : null;
    if (found === null) notes.push(`notes: no notes folder found (looked for ${shown(f.defaultNotes.path)}); pass --notes <dir> to use a folder of Markdown notes`);
    wanted = others.length > 0 || left ? found : (recorded ?? found);
    if (left && wanted !== recorded) {
      notes.push(
        `notes: ${shown(recorded!)} was recorded for ${[...gone].map(shown).join(", ")} and is not handed on to this project; if it is meant for this project too (one that was renamed or moved), pass --notes ${shownArg(recorded!)}`,
      );
    }
  }
  if (f.topSetUp !== undefined && projectReal !== undefined) {
    const top = shown(f.repositoryTop!);
    notes.push(
      f.topSetUp
        ? `project: this folder is part of ${top}, where SHM is set up: its sessions get notes without a setup of their own`
        : `project: this folder is part of the Git repository ${top}: set up here, SHM works in sessions started in this folder alone; for the whole repository, run shm setup in its top folder instead`,
    );
  }
  const wantedReal = t.notes !== undefined ? f.notesReal?.given : f.notesReal?.byDefault;
  if (others.length > 0 && typeof wanted === "string" && recorded !== null && wantedReal !== undefined && wantedReal === f.notesReal?.recorded) wanted = recorded;
  let notesThisRun: string | undefined;
  if (wanted !== undefined && others.length > 0 && wanted !== recorded) {
    refusals.push(
      `notes: this SHM home (${shown(t.home.home)}) serves ${recorded !== null ? shown(recorded) : "no notes folder"} for ${others.map(shown).join(", ")}, and this project's would be ${wanted !== null ? shown(wanted) : "none"}. ` +
        "One SHM home serves one notes folder, so each project's sessions would see the other's notes. " +
        (recorded !== null ? `Either pass --notes ${shownArg(recorded)} to share that folder on purpose (every project of this home then sees it), or give ` : "Give ") +
        `this project its own SHM home: XDG_DATA_HOME=<another directory> shm setup --project-dir ${shownArg(projectReal!)}, and run that home's service the same way (XDG_DATA_HOME=<the same directory> shm serve)`,
    );
  } else if (wanted !== undefined && wanted !== null) {
    notesThisRun = wanted;
    const how = t.notes !== undefined ? "from --notes" : wanted === f.defaultNotes?.path ? "this project's Claude Code memory folder" : "recorded for this SHM home";
    notes.push(others.length > 0 ? `notes: ${shown(wanted)} (${how}), shared on purpose: every project of this SHM home sees it (${[...others, projectReal!].map(shown).join(", ")})` : `notes: ${shown(wanted)} (${how})`);
  }
  const recordedVersion = existing !== undefined ? clientVersionOf(existing.saihm) : undefined;
  const saihmVersion = env.options.saihmVersion ?? (recordedVersion !== undefined && !FORMER_CLIENT_VERSIONS.includes(recordedVersion) ? recordedVersion : SAIHM_CLIENT_VERSION);
  const recordedGuidance = existing?.guidance === true;
  const guidance = env.options.guidance ?? recordedGuidance;
  notes.push(
    guidance
      ? "guidance: on: before each tool call, standing guidance from the notes (shm setup --no-guidance turns it off)"
      : "guidance: off: nothing before a tool call (shm setup --guidance turns it on)",
  );
  if (existing !== undefined && guidance !== recordedGuidance) {
    notes.push(
      `guidance: changed for every project of this SHM home; ${WHEN_IT_STARTS}${others.length > 0 ? `; the other projects (${others.map(shown).join(", ")}) get their hook entries changed when setup runs in each` : ""}`,
    );
  }
  const autostart = env.options.autostart ?? existing?.autostart !== false;
  notes.push(
    autostart && env.published === true
      ? "service: starts now, and later by itself with a session, a prompt or a recall that finds it stopped; it ends after 12 hours without one (shm setup --no-autostart leaves both to you)"
      : "service: start it yourself, with shm serve (shm setup --autostart lets SHM start it)",
  );
  const recordedPrompt = existing?.prompt;
  const prompt = resolvePromptSettings(recordedPrompt, env.options.prompt);
  const promptNow = promptSettingsInEffect(prompt);
  notes.push(
    promptNow.enabled
      ? `prompt memories: ${describePromptInEffect(promptNow)} (shm setup --prompt-max-items, --prompt-max-bytes or --prompt-floor changes them; --no-prompt-memories turns them off)`
      : "prompt memories: off: nothing is added to a prompt, and SHM's UserPromptSubmit hook entry is removed (shm setup --prompt-memories turns them on and adds it again)",
  );
  const memories = env.options.memories === undefined ? existing?.memories : (env.options.memories ?? undefined);
  notes.push(
    memories === undefined
      ? "SAIHM memories: not searched, the notes alone are (shm setup --memories turns it on for your own SAIHM memories, --memories-only <text> for those with that text in their first line)"
      : `SAIHM memories: ${whichMemories(memories)} are searched beside the notes, in every project of this SHM home${others.length > 0 ? `, so in ${others.map(shown).join(", ")}, too` : ""}; up to two that fit come with a prompt, behind the notes, and are in that conversation from then on. SHM reads those that this computer holds, which uses none of your plan's reads, and writes no text of a memory to the disk (shm setup --no-memories turns it off)`,
  );
  if (memories !== undefined && !listsFirstLines({ clientVersion: saihmVersion })) notes.push(`SAIHM memories: none will be searched with the SAIHM client ${saihmVersion}: it takes ${FIRST_LINES_SINCE} or later (shm setup --saihm-version ${SAIHM_CLIENT_VERSION})`);
  if (existing !== undefined && JSON.stringify(memories) !== JSON.stringify(existing.memories)) notes.push(`SAIHM memories: changed for every project of this SHM home${existing.memories === undefined ? `; ${WHEN_IT_STARTS}` : `, from the next prompt on; before, ${whichMemories(existing.memories).replace(/,$/, "")} were searched`}`);
  const brings = promptNow.enabled || guidance, brief = env.options.brief ?? existing?.brief !== false;
  const helperMaxBytes = env.options.helperMaxBytes === undefined ? existing?.helperMaxBytes : (env.options.helperMaxBytes ?? undefined), helpersToo = brings && brief && helperMaxBytes !== 0;
  notes.push(
    !brief
      ? "start of a session: nothing is told (shm setup --brief turns it on: the corrections in the notes, and how to ask SHM)"
      : !brings
        ? "start of a session: nothing is told while SHM brings nothing to a session, neither with its prompts nor with its tool calls (shm setup --prompt-memories or --guidance)"
        : helpersToo
          ? `start of a session: it and each of its helpers are told the corrections in the notes, a line each, and how to ask SHM, a helper at most ${helperMaxBytes ?? HELPER_TOLD_BYTES} bytes of corrections (shm setup --helper-max-bytes changes that, and --no-brief turns all of it off)`
          : "start of a session: it is told the corrections in the notes, a line each, and how to ask SHM, and its helpers nothing (shm setup --helper-max-bytes default turns it on for them, and --no-brief turns it off for both)",
  );
  const room = promptRoomNote(promptNow, notesThisRun ?? existing?.notes ?? null);
  if (room !== undefined) notes.push(`prompt memories: ${room}`);
  if (existing !== undefined && !samePromptSettings(prompt, recordedPrompt)) {
    notes.push(
      `prompt memories: changed for every project of this SHM home; ${WHEN_IT_STARTS}${promptNow.enabled !== promptSettingsInEffect(recordedPrompt).enabled && others.length > 0 ? `; the other projects (${others.map(shown).join(", ")}) get their hook entries changed when setup runs in each` : ""}`,
    );
  }
  if (existing !== undefined && projectReal !== undefined && !promptNow.enabled) {
    const theirs = f.otherPromptSettings?.filter((o) => !gone.has(o.project));
    if (theirs === undefined || theirs.length !== others.length || theirs.some((o, i) => o.project !== others[i])) {
      throw new Error("planSetup: the other projects' settings were not observed for this config and prompt memories off (observeSetup needs the run's options)");
    }
    staleEntryNotes(notes, theirs, "prompt memories", "UserPromptSubmit", "before every prompt");
  }
  if (existing !== undefined && projectReal !== undefined && !guidance) {
    const theirs = f.otherSettings?.filter((o) => !gone.has(o.project));
    if (theirs === undefined || theirs.length !== others.length || theirs.some((o, i) => o.project !== others[i])) {
      throw new Error("planSetup: the other projects' settings were not observed for this config and guidance off (observeSetup needs the run's options)");
    }
    staleEntryNotes(notes, theirs, "guidance", "PreToolUse", "before every tool call");
  }
  if (projectReal !== undefined && sock === undefined && isAbsolute(t.home.socket)) {
    const kept = existing !== undefined && gone.size > 0 ? { ...existing, projects: existing.projects.filter((p) => !gone.has(p)), ...(left ? { notes: null } : {}) } : existing;
    const next = mergeConfig(kept, { version: env.packageVersion, socket: t.home.socket, project: projectReal, claudeConfigDir: claudeDir, saihmVersion, guidance, autostart, brief, ...(helperMaxBytes !== undefined ? { helperMaxBytes } : {}), ...(prompt !== undefined ? { prompt } : {}), ...(memories !== undefined ? { memories } : {}), ...(notesThisRun !== undefined ? { notes: notesThisRun } : {}) });
    if (config.kind === "absent") steps.push({ kind: "config", path: t.home.config, status: "create", config: next, expected: null });
    else if (existing !== undefined && configText !== null) steps.push({ kind: "config", path: t.home.config, status: sameConfig(existing, next) ? "unchanged" : "update", config: next, expected: configText });
    if (existing !== undefined && existing.notes !== null && next.notes !== existing.notes) notes.push(`notes: the folder of this SHM home changes; ${WHEN_IT_STARTS}`);
  }
  notes.push(
    `SAIHM client: the service runs ${`@saihm/mcp-server-pro@${saihmVersion}`}${recordedVersion !== undefined && recordedVersion !== saihmVersion ? ` from its next start on, ${recordedVersion} until then` : ""}; Claude Code's SAIHM entry should run the same version (SAIHM supports two clients on one identity at the same version; one before 0.16.0 re-fetches every memory after each start of the service's and writes an unencrypted copy of the recall cache); ` +
      "the service's client takes SAIHM_TIER, SAIHM_PAYMENT_METHOD, SAIHM_SESSION_CACHE, SAIHM_RECALL_CACHE and SAIHM_RECALL_CACHE_PATH from the environment shm serve starts in, and where they are set they must match your own SAIHM client's",
  );
  notes.push(FREE_PLAN_LINE);

  const claudeProblem = plainDirProblem(f.claudeDir, shown(t.claudeDir), t.home.home, env.uid) ?? othersWritable(f.claudeDir, shown(t.claudeDir));
  if (claudeProblem !== undefined) refusals.push(claudeProblem);
  const settings = f.settings;
  const settingsShown = shown(t.settings);
  let settingsText: string | undefined;
  let settingsReadable = true;
  if (settings.kind === "file") {
    if (env.uid !== undefined && settings.uid !== env.uid) refusals.push(`${settingsShown} belongs to another account; nothing was changed`);
    else if (settings.tooLarge === true) refusals.push(`${settingsShown} is too large to be a settings file; nothing was changed`);
    else if (settings.notUtf8 === true || settings.text === undefined) refusals.push(`${settingsShown} is not UTF-8 text; nothing was changed`);
    else settingsText = settings.text;
    settingsReadable = settingsText !== undefined;
  } else if (settings.kind !== "absent") {
    settingsReadable = false;
    refusals.push(`${settingsShown} ${notAFile(settings)}${settings.kind === "unreadable" ? blockedClause(settings, t.home.home, env.uid) : "; refusing to guess"}; nothing was changed`);
  }
  if (projectReal !== undefined && settingsReadable) {
    const command = hookCommand(env.nodePath, t.hookClient, projectReal, t.home.socket);
    const last = (event: "PreToolUse" | "UserPromptSubmit", matcher: string | undefined): HookEntry => {
      const l = f.lastEntries?.[event]?.entry;
      const m = l === undefined || l.matcher === null ? matcher : l.matcher;
      const t = l !== undefined && typeof l.timeout === "number" && Number.isFinite(l.timeout) && l.timeout > 0 ? l.timeout : HOOK_TIMEOUT_SECONDS;
      return { event, ...(m !== undefined ? { matcher: m } : {}), command, timeout: t };
    };
    const entries: HookEntry[] = [
      ...(promptNow.enabled ? [last("UserPromptSubmit", undefined)] : []),
      ...(guidance ? [last("PreToolUse", "*")] : []),
      ...(env.options.sessionStart && brings ? [{ event: "SessionStart" as const, command: `${command} --say-when-down`, timeout: HOOK_TIMEOUT_SECONDS }] : []),
      ...(env.options.sessionStart && helpersToo ? [{ event: "SubagentStart" as const, command, timeout: HOOK_TIMEOUT_SECONDS }] : []),
    ];
    const ids = f.sockets;
    const identity = (s: string): string => (ids !== undefined && Object.prototype.hasOwnProperty.call(ids, s) ? ids[s]! : socketIdentity(s, () => undefined));
    const own = { project: projectReal, socket: t.home.socket, sameSocket: sameSocketAs(t.home.socket, identity), command, ...(f.goneProjects !== undefined ? { goneProjects: f.goneProjects } : {}) };
    const drop: HookEvent[] = [...(promptNow.enabled ? [] : ["UserPromptSubmit" as const]), ...(guidance ? [] : ["PreToolUse" as const]), ...(brings ? [] : ["SessionStart" as const]), ...(helpersToo ? [] : ["SubagentStart" as const])];
    const merged = mergeHookEntries(settingsText, entries, own, drop);
    if (!merged.ok) refusals.push(`${settingsShown} ${shown(merged.reason)}; refusing to guess; nothing was changed`);
    else {
      const status = settings.kind === "absent" ? "create" : merged.changed ? "update" : "unchanged";
      if (status !== "unchanged" || linkStatus !== "unchanged") steps.push({ kind: "verify", nodePath: env.nodePath, client: join(t.app, "dist", "host", "cli.js"), project: projectReal, socket: t.home.socket });
      steps.push({ kind: "current", path: t.current, status: linkStatus, to: env.packageVersion, ...(link.kind === "link" && linkStatus === "update" ? { was: link.to } : {}) });
      const restored = entries.flatMap((e) => {
        const from = e.event !== "SessionStart" && e.event !== "SubagentStart" && merged.added.includes(e.event) ? f.lastEntries?.[e.event]?.backup : undefined;
        return from !== undefined ? [{ event: e.event, ...(e.matcher !== undefined ? { matcher: e.matcher } : {}), timeout: e.timeout, backup: from }] : [];
      });
      steps.push({
        kind: "settings",
        path: t.settings,
        status,
        added: merged.added,
        replaced: merged.replaced,
        removed: merged.removed,
        removedMatchers: merged.removedMatchers,
        removals: merged.removals,
        dropped: merged.dropped,
        ...(restored.length > 0 ? { restored } : {}),
        text: merged.text,
        expected: settingsText ?? null,
        command,
        backupDir: t.backups,
        ...(status === "update" ? { backup: join(t.backups, `${shortHash(projectReal)}-${stamp(env.now)}.settings.local.json`) } : {}),
        ...(status === "update" && settings.kind === "file" && (settings.mode & 0o777) !== 0o600 ? { fromMode: settings.mode } : {}),
        ...(f.claudeDir.kind === "absent" ? { createDir: t.claudeDir } : {}),
      });
      if (merged.otherSockets.length > 0) {
        notes.push(`${settingsShown} also holds SHM hook entries for another socket (${merged.otherSockets.map(shown).join(", ")}); they were kept`);
      }
      if (merged.otherProjects.length > 0) {
        notes.push(`${settingsShown} also holds SHM hook entries for another project on this socket (${merged.otherProjects.map(shown).join(", ")}); they were kept, and each costs a Node start on every prompt and tool call`);
      }
      if (merged.unreadable !== undefined) {
        notes.push(`${settingsShown} also holds ${merged.unreadable.length === 1 ? "a hook entry" : `${merged.unreadable.length} hook entries`} that may run SHM's hook client in a form setup does not read (shell quoting or expansion): ${merged.unreadable.map(shown).join(", ")}; kept as it is: if one is SHM's for this project, remove it, or two run on every prompt`);
      }
    }
  }

  if (env.options.mcp) {
    const pin = xdgDataHomeInEffect(env.xdgDataHome) ? `--env ${shellWord(`XDG_DATA_HOME=${env.xdgDataHome}`)} ` : "";
    steps.push({ kind: "mcp", command: `claude mcp add --scope local shm ${pin}-- ${[env.nodePath, t.bin, "mcp"].map(shellWord).join(" ")}` });
    if (sourceManifest !== undefined && !sourceManifest.files.some((x) => x.rel === "dist/cli/shm.js")) {
      notes.push(`the mcp command runs ${shown(t.bin)}, which this build of SHM does not contain; build the package first (npm run build)`);
    }
  }
  return { ok: refusals.length === 0, refusals, steps, notes };
}

const matchesAll = (m: string | null | undefined): boolean => m === undefined || m === "" || m === "*";
const NAMES_MATCHER = /^[A-Za-z0-9_]+(?:\|[A-Za-z0-9_]+)*$/;

type CopyVerdict = { readonly kind: "duplicate" | "covered" | "unknown" } | { readonly kind: "names"; readonly names: readonly string[] } | { readonly kind: "all" };

function copyVerdict(c: RemovedCopy): CopyVerdict {
  if (c.event === "UserPromptSubmit") return { kind: "duplicate" };
  if (c.matcher === null || c.kept === null) return { kind: "unknown" };
  if (c.matcher === c.kept || (matchesAll(c.matcher) && matchesAll(c.kept))) return { kind: "duplicate" };
  if (matchesAll(c.kept)) return { kind: "covered" };
  if (matchesAll(c.matcher)) return { kind: "all" };
  if (!NAMES_MATCHER.test(c.matcher!) || !NAMES_MATCHER.test(c.kept!)) return { kind: "unknown" };
  const kept = new Set(c.kept!.split("|"));
  const names = [...new Set(c.matcher!.split("|"))].filter((n) => !kept.has(n));
  return names.length === 0 ? { kind: "covered" } : { kind: "names", names };
}

const ADDED_FOR: Partial<Record<HookEvent, string>> = { SessionStart: "what a session is told as it begins, and one line for you when the service isn't running", SubagentStart: "what each of its helpers is told" };

const matcherShown = (m: string | null | undefined): string => (m === undefined ? "no matcher" : m === null ? "a matcher that is not text" : `matcher ${shownJson(m)}`);

function removalPhrases(removals: readonly RemovedCopy[], w: (planned: string, did: string) => string): string[] {
  const phrases: string[] = [];
  for (const event of SHM_EVENTS) {
    const copies = removals.filter((c) => c.event === event);
    if (copies.length === 0) continue;
    const verdicts = copies.map(copyVerdict);
    const dups = verdicts.filter((v) => v.kind === "duplicate").length;
    const rest = copies.filter((_c, i) => verdicts[i]!.kind !== "duplicate");
    const n = copies.length;
    const entries = n === 1 ? "entry" : "entries";
    const kept = event === "UserPromptSubmit" ? "" : `, ${matcherShown(copies[0]!.kept)}`;
    const keeps = `setup keeps one per event, the first${kept}`;
    if (rest.length === 0) {
      phrases.push(`${w("would remove", "removed")} ${n} duplicate SHM ${entries} for ${event} (${keeps})`);
      continue;
    }
    const names = [...new Set(verdicts.flatMap((v) => (v.kind === "names" ? v.names : [])))];
    const all = verdicts.some((v) => v.kind === "all");
    const unknown = [...new Set(copies.filter((_c, i) => verdicts[i]!.kind === "unknown").map((c) => matcherShown(c.matcher)))];
    const advice = [
      ...(all ? [`to keep running SHM for everything, widen that matcher to "*"`] : names.length > 0 ? [`to keep running SHM for ${names.map((x) => shownJson(x)).join(", ")}, widen that matcher`] : []),
      ...(unknown.length > 0 ? [`setup cannot tell what ${unknown.join(" and ")} matched; if it matched more than the kept one, widen that matcher`] : []),
    ];
    const covered = advice.length === 0 ? `; the kept matcher already matches everything ${rest.length === 1 ? "it" : "they"} matched` : "";
    const of = dups > 0 ? `, ${dups} of them ${dups === 1 ? "a duplicate" : "duplicates"}` : "";
    phrases.push(
      `${w("would remove", "removed")} ${n} more SHM ${entries} for ${event}${of}, under ${[...new Set(rest.map((c) => matcherShown(c.matcher)))].join(", ")} (${keeps}${covered}${advice.length > 0 ? `; ${advice.join("; ")}` : ""})`,
    );
  }
  return phrases;
}

export function renderStep(s: SetupStep, done: boolean): string {
  const w = (planned: string, did: string): string => (done ? did : planned);
  switch (s.kind) {
    case "node":
      return `node ${shown(s.path)}: ${shown(s.version)}, meets the floor ${NODE_FLOOR}; the hook entries run it${s.build !== undefined ? `. It is ${s.build}` : ""}`;
    case "home":
      if (s.status === "unchanged") return `home ${shown(s.path)}: unchanged`;
      return `home ${shown(s.path)}: ${w("would create", "created")} (mode 0700${s.createParents ? ", with its parent directories" : ""})`;
    case "key":
      if (s.status === "unchanged") return `store key ${shown(s.path)}: unchanged`;
      return `store key ${shown(s.path)}: ${w("would create", "created")} (${STORE_KEY_BYTES} random bytes, mode 0600, never printed)`;
    case "app": {
      if (s.status === "unchanged") return `copy ${shown(s.path)}: unchanged`;
      const bytes = s.manifest.files.reduce((n, x) => n + x.size, 0);
      return `copy ${shown(s.path)}: ${w(`would ${s.status === "create" ? "copy" : "replace"}`, s.status === "create" ? "copied" : "replaced")} ${s.manifest.files.length} files, ${bytes} bytes, from ${shown(s.source)}`;
    }
    case "config":
      if (s.status === "unchanged") return `config ${shown(s.path)}: unchanged`;
      return `config ${shown(s.path)}: ${w(`would ${s.status}`, s.status === "create" ? "created" : "updated")}`;
    case "verify":
      return `hook client ${shown(s.client)}: ${w("would run once from the copy before the settings change", "ran once from the copy: silent, exit 0")}`;
    case "current": {
      if (s.status === "unchanged") return `link ${shown(s.path)}: unchanged`;
      const older = s.was !== undefined && VERSION_DIR.test(s.was) && s.was.localeCompare(s.to, "en", { numeric: true }) > 0 ? ", which is newer" : "";
      return `link ${shown(s.path)}: ${w("would lead", "leads")} to ${shown(s.to)}${s.was !== undefined ? ` (it ${w("leads", "led")} to ${shown(s.was)}${older})` : ""}: SHM's hooks run that copy`;
    }
    case "settings": {
      if (s.status === "unchanged") return `hooks ${shown(s.path)}: unchanged`;
      const legacyRemoval = (): string =>
        `${w("would remove", "removed")} ${s.removed} more SHM ${s.removed === 1 ? "entry" : "entries"} for this project and socket` +
        (s.removedMatchers.length > 0
          ? `, under matcher ${s.removedMatchers.map((m) => shownJson(m)).join(", ")} (setup keeps one per event, the first, with its matcher; widen that matcher to run SHM before more tools)`
          : " (setup keeps one per event, the first)");
      const parts = [
        ...(s.added.length > 0 ? [`${w("would add", "added")} entries for ${s.added.map((e) => (ADDED_FOR[e] === undefined ? e : `${e} (${ADDED_FOR[e]})`)).join(", ")}`] : []),
        ...(s.restored ?? []).map((r) => `${r.event} as SHM's entry there last was: ${matcherShown(r.matcher)}, timeout ${r.timeout} (read from the backup ${shown(r.backup)})`),
        ...(s.replaced.length > 0 ? [`${w("would replace", "replaced")} ${s.replaced.length} SHM ${s.replaced.length === 1 ? "entry" : "entries"} (${[...new Set(s.replaced)].map(shown).join("; ")}; matcher and timeout kept)`] : []),
        ...(s.removals !== undefined ? removalPhrases(s.removals, w) : s.removed > 0 ? [legacyRemoval()] : []),
        ...s.dropped.map((e) => `${w("would remove", "removed")} SHM's entry for ${e} (${e === "SessionStart" ? "SHM brings nothing to a session while memories before prompts and guidance are off" : e === "SubagentStart" ? "a session's helpers are told nothing as they begin" : e === "UserPromptSubmit" ? "memories before prompts are off; shm setup --prompt-memories turns them on" : "guidance before tool calls is off; shm setup --guidance turns it on"})`),
      ];
      if (s.status === "create") return `hooks ${shown(s.path)}: ${w("would create", "created")}; ${parts.join("; ")}`;
      const rewrite =
        `${w("it would be", "it was")} rewritten as two-space JSON: every other key and value reads the same to JSON.parse, except a number beyond the double range (written as null) or -0 (written as 0); ` +
        `its text ${w("would not stay", "did not stay")} the same: spacing, escapes, number spellings (1.0, 1e3), a key given twice (only its last value is written), the place of keys that are whole numbers; ` +
        `a hard link to it ${w("would no longer share", "no longer shares")} it`;
      return `hooks ${shown(s.path)}: ${parts.join("; ")}${s.fromMode !== undefined ? (settingsModeAfter(s.fromMode) === (s.fromMode & 0o777) ? `; mode ${octal(s.fromMode)} kept` : `; mode ${octal(s.fromMode)} -> ${octal(settingsModeAfter(s.fromMode))} (no write by others than its owner)`) : ""}; ${rewrite} (backup ${w("first at", "at")} ${s.backup !== undefined ? shown(s.backup) : "?"}, the old bytes as they were)`;
    }
    case "mcp":
      return `mcp: setup does not edit .mcp.json; to add the on-demand recall tool, run: ${shown(s.command)}`;
  }
}

export function planIsNoop(plan: SetupPlan): boolean {
  return plan.steps.every((s) => s.kind === "node" || s.kind === "mcp" || s.kind === "verify" || s.status === "unchanged");
}

export class SetupApplyError extends Error {
  constructor(
    readonly path: string,
    readonly reason: string,
  ) {
    super(`${path}: ${reason}`);
    this.name = "SetupApplyError";
  }
}

function writeExclusive(path: string, bytes: Uint8Array): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  let written = false;
  try {
    let off = 0;
    while (off < bytes.length) off += writeSync(fd, bytes, off, bytes.length - off);
    fchmodSync(fd, 0o600);
    fsyncSync(fd);
    written = true;
  } finally {
    closeSync(fd);
    if (!written) {
      try {
        unlinkSync(path);
      } catch {
      }
    }
  }
}

function createStoreKey(path: string): void {
  const key = randomBytes(STORE_KEY_BYTES);
  try {
    writeExclusive(path, key);
  } finally {
    key.fill(0);
  }
}

async function ensurePrivateDir(path: string, uid: number | undefined): Promise<void> {
  try {
    await ensureStateDir("shm setup", path);
  } catch (e) {
    if (e instanceof StateDirExposedError) throw new SetupApplyError(path, `is writable by every local account, and setup never changes a directory it finds (if it is yours alone: chmod 700 ${shellWord(path)}); nothing more was written`);
    throw e;
  }
  if (pathFact(path).kind !== "dir") throw new SetupApplyError(path, "is not a plain directory (a link, or it changed while setup ran); nothing more was written");
  const after = pathFact(path);
  if (after.kind !== "dir" || (after.mode & 0o777) !== 0o700 || (uid !== undefined && after.uid !== uid)) {
    throw new SetupApplyError(path, `is not an owner-only directory (0700) of this account, and setup never changes a directory it finds (if it is yours alone: chmod 700 ${shellWord(path)}); nothing more was written`);
  }
}

function settingsModeAfter(fromMode: number): number {
  return fromMode & 0o755;
}

function stillAsPlanned(path: string, expected: string | null): boolean {
  const now = pathFact(path, { withText: true });
  return expected === null ? now.kind === "absent" : now.kind === "file" && now.text === expected;
}

async function copyTree(sourceRoot: string, manifest: FileManifest, dest: string, uid: number | undefined): Promise<void> {
  await ensurePrivateDir(dest, uid);
  for (const file of manifest.files) {
    const to = join(dest, file.rel);
    await ensureStateDir("shm setup", dirname(to));
    const bytes = readFileSync(join(sourceRoot, file.rel));
    if (sha256(bytes) !== file.sha256) throw new SetupApplyError(join(sourceRoot, file.rel), "changed while setup ran; the copy was not installed");
    writeExclusive(to, bytes);
  }
}

const recallToolUpdate = (command: string): string =>
  `recall tool: if you added it to Claude Code with SHM 0.41.0 or older, that version still runs; replace it, this once: claude mcp remove --scope local shm, then the command that this prints: ${command}`;

const namedACopy = (plan: SetupPlan): boolean =>
  plan.steps.some((s) => s.kind === "settings" && s.replaced.some((command) => versionNamed(command) !== undefined));

const LEFTOVER_AGE_MS = 10 * 60_000;

function sweepLeftovers(appDir: string): number {
  let names: string[];
  try {
    names = readdirSync(appDir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!/\.(?:staging|replaced)-[0-9a-f]{12}$/.test(name)) continue;
    const p = join(appDir, name);
    const st = lstatSync(p);
    if (!(st.isDirectory() || st.isSymbolicLink()) || Date.now() - st.mtimeMs < LEFTOVER_AGE_MS) continue;
    rmSync(p, { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

async function installCopy(s: Extract<SetupStep, { kind: "app" }>, uid: number | undefined): Promise<void> {
  await ensurePrivateDir(dirname(s.path), uid);
  const suffix = randomBytes(6).toString("hex");
  const staging = `${s.path}.staging-${suffix}`;
  try {
    await copyTree(s.source, s.manifest, staging, uid);
    try {
      if (s.status === "update") {
        const old = `${s.path}.replaced-${suffix}`;
        renameSync(s.path, old);
        try {
          renameSync(staging, s.path);
        } catch (e) {
          renameSync(old, s.path);
          throw e;
        }
        rmSync(old, { recursive: true, force: true });
      } else {
        renameSync(staging, s.path);
      }
    } catch (e) {
      if (!["ENOTEMPTY", "EEXIST", "ENOENT"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  const check = manifestOf(s.path);
  if (check.kind !== "manifest" || !sameManifest(check.manifest, s.manifest)) throw new SetupApplyError(s.path, "the installed copy does not match the package; the settings were not changed; run setup again");
}

function leadTo(s: Extract<SetupStep, { kind: "current" }>): void {
  const beside = `${s.path}.staging-${randomBytes(6).toString("hex")}`;
  try {
    symlinkSync(s.to, beside);
    renameSync(beside, s.path);
  } catch (e) {
    rmSync(beside, { force: true });
    throw new SetupApplyError(s.path, `could not be made a link to ${s.to} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); the settings were not changed`);
  }
}

function verifyHookClient(s: Extract<SetupStep, { kind: "verify" }>): void {
  const r = spawnSync(s.nodePath, [s.client, "--project-dir", s.project, "--socket", s.socket], { input: "", env: {}, encoding: "utf8", timeout: 15_000 });
  if (r.error === undefined && r.status === 0 && r.stdout === "" && r.stderr === "") return;
  const first = (r.stderr ?? "").split("\n").find((l) => l.trim() !== "")?.slice(0, 200);
  throw new SetupApplyError(s.client, `the hook client did not run cleanly from the copy (exit ${r.status ?? "none"}${first !== undefined ? `: ${first}` : ""}); the settings were not changed`);
}

export async function applySetup(plan: SetupPlan, opts: { readonly uid?: number | undefined } = {}): Promise<string[]> {
  if (!plan.ok) throw new Error("applySetup: the plan holds refusals; nothing was written");
  const lines: string[] = [];
  for (const s of plan.steps) {
    switch (s.kind) {
      case "home":
        if (s.status === "unchanged") {
          const now = pathFact(s.path);
          if (now.kind !== "dir" || (now.mode & 0o777) !== 0o700) throw new SetupApplyError(s.path, "changed while setup ran; nothing more was written");
        } else await ensurePrivateDir(s.path, opts.uid);
        break;
      case "key": {
        if (s.status === "create") {
          try {
            createStoreKey(s.path);
          } catch (e) {
            const code = (e as NodeJS.ErrnoException).code;
            if (code === "EEXIST") throw new SetupApplyError(s.path, "appeared while setup ran; it was not overwritten; run setup again");
            throw new SetupApplyError(s.path, `could not be created (${code ?? (e as Error).message})`);
          }
        }
        const problem = storeKeyProblem(pathFact(s.path), opts.uid);
        if (problem !== undefined) throw new SetupApplyError(s.path, `${problem}; nothing more was written`);
        break;
      }
      case "app": {
        const swept = sweepLeftovers(dirname(s.path));
        if (swept > 0) lines.push(`copy ${shown(dirname(s.path))}: removed ${swept} ${swept === 1 ? "leftover" : "leftovers"} of an interrupted copy`);
        if (s.status !== "unchanged") await installCopy(s, opts.uid);
        break;
      }
      case "config":
        if (s.status !== "unchanged") await writeConfigFile(s.path, s.config, s.expected);
        break;
      case "verify":
        verifyHookClient(s);
        break;
      case "current":
        if (s.status !== "unchanged") leadTo(s);
        break;
      case "settings":
        if (s.status !== "unchanged") {
          if (s.createDir !== undefined) {
            await ensureStateDir("shm setup", s.createDir);
            if (pathFact(s.createDir).kind !== "dir") throw new SetupApplyError(s.createDir, "is not a plain directory; nothing was written to it");
          }
          if (!stillAsPlanned(s.path, s.expected)) throw new SetupApplyError(s.path, "changed while setup ran; nothing was written to it; run setup again");
          if (s.expected !== null) {
            if (s.backup === undefined) throw new SetupApplyError(s.path, "has no backup path in the plan; nothing was written to it");
            try {
              await ensurePrivateDir(s.backupDir, opts.uid);
              writeExclusive(s.backup, Buffer.from(s.expected, "utf8"));
            } catch (e) {
              throw new SetupApplyError(s.backup, `the backup could not be written (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); the settings file was not changed`);
            }
          }
          await writeFileAtomic(s.path, s.text, {
            ...(s.fromMode !== undefined ? { mode: settingsModeAfter(s.fromMode) } : {}),
            beforeRename: () => {
              if (!stillAsPlanned(s.path, s.expected)) throw new SetupApplyError(s.path, "changed while setup ran; nothing was written to it; run setup again");
            },
          });
        }
        break;
      case "node":
      case "mcp":
        break;
    }
    lines.push(renderStep(s, true));
  }
  return lines;
}

export interface SetupIo {
  out(line: string): void;
  err(line: string): void;
  confirm?: (question: string) => Promise<boolean>;
}

export function processSetupBase(): SetupBase {
  const root = packageRoot();
  return {
    nodeVersion: process.versions.node,
    nodeBuild: translatedNode(),
    nodePath: stableNodePath(process.execPath, process.env["PATH"]),
    cwd: process.cwd(),
    homeDir: homedir(),
    xdgDataHome: process.env["XDG_DATA_HOME"],
    claudeConfigDir: process.env["CLAUDE_CONFIG_DIR"],
    packageRoot: root,
    packageVersion: packageVersion(root),
    published: publishedAs(pathToFileURL(join(root, "package.json"))) !== undefined,
    uid: typeof process.getuid === "function" ? process.getuid() : undefined,
    now: new Date().toISOString(),
  };
}

export async function runSetup(argv: readonly string[], ioIn: SetupIo, base: SetupBase = processSetupBase()): Promise<number> {
  const line = (l: string): string => printableLine(l);
  const io: SetupIo = { ...ioIn, out: (l) => ioIn.out(line(l)), err: (l) => ioIn.err(line(l)) };
  const parsed = parseSetupArgs(argv);
  if (!parsed.ok) {
    io.err(`shm setup: ${shown(parsed.message)}`);
    for (const l of SETUP_USAGE.split("\n")) io.err(l);
    return 2;
  }
  if (parsed.help) {
    for (const l of SETUP_USAGE.split("\n")) io.out(l);
    return 0;
  }
  const { options } = parsed;
  const nodeProblem = nodeVersionProblem(base.nodeVersion);
  if (nodeProblem !== undefined) {
    io.err(`shm setup: ${nodeProblem}`);
    io.err("shm setup: nothing was written");
    return 1;
  }
  const claudeProblem = claudeConfigDirProblem(base.claudeConfigDir);
  if (claudeProblem !== undefined) {
    io.err(`shm setup: ${claudeProblem}`);
    io.err("shm setup: nothing was written");
    return 1;
  }
  const targets = setupTargets(base, options);
  const plan = planSetup({ ...base, options, facts: observeSetup(targets, base, options) });
  if (!plan.ok) {
    for (const r of plan.refusals) io.err(`shm setup: ${r}`);
    io.err("shm setup: nothing was written");
    return 1;
  }
  for (const n of plan.notes) io.out(`note: ${n}`);
  if (options.dryRun) {
    for (const s of plan.steps) io.out(renderStep(s, false));
    io.out("dry run: nothing was written");
    return 0;
  }
  if (planIsNoop(plan)) {
    for (const s of plan.steps) if (s.kind !== "verify") io.out(renderStep(s, true));
    await reportService(io, targets.home.socket, false, base);
    return 0;
  }
  if (!options.yes) {
    for (const s of plan.steps) io.out(renderStep(s, false));
    if (io.confirm === undefined) {
      io.err("shm setup: nothing was written; run again with --yes to apply without a prompt");
      return 1;
    }
    if (!(await io.confirm("Apply these changes? [y/N] "))) {
      io.out("nothing was written");
      return 1;
    }
  }
  try {
    for (const l of await applySetup(plan, { uid: base.uid })) io.out(l);
  } catch (e) {
    io.err(`shm setup: stopped: ${e instanceof SetupApplyError ? `${shown(e.path)}: ${shown(e.reason)}` : shown((e as Error).message)}`);
    return 1;
  }
  await reportService(io, targets.home.socket, namedACopy(plan), base, worksOtherwise(plan));
  return 0;
}

const WHEN_IT_STARTS = "SHM's service reads this when it starts: one that SHM started starts anew now; restart one that you started";
function worksOtherwise(plan: SetupPlan): boolean {
  const step = plan.steps.find((s) => s.kind === "config"), was = step?.kind === "config" && step.status === "update" && step.expected !== null ? parseConfig(step.expected) : undefined;
  return was?.ok === true && step?.kind === "config" && !worksAlike(was.config, step.config);
}

async function reportService(io: SetupIo, socket: string, recallToolToo: boolean, { packageVersion: version, homeDir, uid, published, start = startAndWait }: SetupBase, otherwise = false): Promise<void> {
  const running = await probeService(socket);
  const ended = running.answering && running.itself === true && (running.version !== version || otherwise) && ["ended", "none"].includes(await (await import("./stop.js")).endService(socket, true));
  if (ended) io.out(running.version !== version ? `service: the one of version ${running.version ?? VERSION_UNSAID} has ended, so that ${version} can start` : "service: it has ended, so that it can start with the change");
  const now = ended ? await probeService(socket, 500) : running, config = readConfigFile(join(dirname(socket), "config.json"), uid), autostart = published === true && config.state === "ok" && config.config.autostart !== false;
  for (const line of unitNotes(homeDir, version, autostart)) io.out(line);
  if (recallToolToo) io.out(recallToolUpdate(shown(thisVersion(version, socket, homeDir, "setup --mcp"))));
  if (autostart && !now.answering) wanted(dirname(socket));
  const began = autostart && !now.answering && !now.reason.startsWith("no answer") ? await start(socket, { onStart: () => io.out("service: starting; one moment") }) : undefined;
  const p = began?.kind === "up" ? await probeService(socket) : now;
  const runs = p.answering && p.version !== version ? `; its version: ${p.version ?? VERSION_UNSAID}; to use ${version}, stop it, then run: ${shown(thisVersion(version, socket, homeDir, "serve"))}` : "";
  io.out(
    p.answering ? `service: answering on ${shown(socket)}${runs}`
    : began?.kind === "starts" ? `service: still starting: a first start downloads the ranking models and can take some minutes; until it is up, your prompts go on without notes. To see how far it is: ${shown(thisVersion(version, socket, homeDir, "status"))}`
    : began?.kind === "ended" ? `service: it was started and has ended, so your prompts go on without notes; your next session tries again.${shown(began.says)}`
    : `service: not answering on ${shown(socket)}; until it does, your prompts go on without notes (${autostart ? "your next session or prompt starts it" : `${shown(homeBefore(socket, homeDir))}shm serve starts it`})`,
  );
  if (p.answering && p.itself === true && !autostart) io.out("service: SHM started this one; it goes on until shm stop, or until 12 hours without a prompt");
  if (!p.answering && !(began?.kind === "ended" && began.says.includes(START_FREE))) io.out(`SHM needs a SAIHM identity (any plan, the free one included). ${START_FREE}`);
}
