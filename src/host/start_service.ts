import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { PUBLIC_NAME, homeBefore, publishedAs, startCommand } from "./down_notice.js";
import { halfInNpx, inNpx, npxFolder, type NpxPlace } from "./in_npx.js";

export const TRIES = "starting.json", STOPPED = "stopped", LOG = "service.log";
const AGAIN_MS = [2, 10, 60].map((minutes) => minutes * 60_000);
const LONGEST_START_MS = 60 * 60_000;
export const SETTLED_MS = 2 * 60_000;
export const FOR_A_SESSION = "SHM_FOR_A_SESSION";
const LOG_BYTES = 1024 * 1024;
export const IDLE_HOURS = 12;

const KEPT = /^(?:HOME|USER|LOGNAME|SHELL|PATH|LANG|LC_\w+|TZ|TMPDIR|TMP|TEMP|XDG_\w+|SAIHM_\w+|SHM_\w+|CLAUDE_CONFIG_DIR|NODE_EXTRA_CA_CERTS|NODE_USE_ENV_PROXY|NODE_USE_SYSTEM_CA|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NPM_CONFIG_(?:REGISTRY|CACHE|(?:HTTPS?_)?PROXY|NOPROXY|CA|CAFILE|CERT|KEY|STRICT_SSL|USERCONFIG|GLOBALCONFIG|PREFIX|OFFLINE|PREFER_OFFLINE|FETCH_\w+)|ONNXRUNTIME_NODE_INSTALL|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|APPDATA|LOCALAPPDATA|USERPROFILE|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?)$/i;

export interface StartDeps {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => number;
  readonly execPath?: string;
  readonly packageJson?: URL;
  readonly platform?: NodeJS.Platform;
  readonly run?: (command: string, args: readonly string[], opts: { readonly env: Record<string, string>; readonly log: string }) => Promise<number | undefined>;
  readonly alive?: (pid: number) => boolean;
  readonly byHand?: boolean;
}

export type Started = "started" | "starting" | "off" | "waits";

const read = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
};

function npxOf(execPath: string): string | undefined {
  const dir = dirname(execPath);
  return [join(dir, "..", "lib"), join(dir, "..", "libexec", "lib"), dir].map((at) => join(at, "node_modules", "npm", "bin", "npx-cli.js")).find((file) => existsSync(file));
}

async function runDetached(command: string, args: readonly string[], { env, log }: { readonly env: Record<string, string>; readonly log: string }): Promise<number | undefined> {
  const out = openSync(log, "a", 0o600);
  try {
    const child = spawn(command, [...args], { cwd: homedir(), detached: true, stdio: ["ignore", out, out], env, windowsHide: true });
    const runs = await new Promise<boolean>((done) => {
      child.once("spawn", () => done(true));
      child.once("error", () => done(false));
    });
    child.unref();
    return runs ? child.pid : undefined;
  } finally {
    closeSync(out);
  }
}

const NO_TRY = { n: 0, since: Infinity, ended: true };
export function isStart(pid: number, platform: NodeJS.Platform = process.platform): boolean {
  try {
    if (platform === "win32") return process.kill(pid, 0);
    const command = platform === "linux" ? readFileSync(`/proc/${pid}/cmdline`, "utf8") : execFileSync("/bin/ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 500 });
    return command.includes(`${PUBLIC_NAME}@`) || (command.includes(`${PUBLIC_NAME}/`) && command.includes("--ends-when-idle")) || /^npm(?![\w@/.-])/.test(command);
  } catch {
    return false;
  }
}
function triesIn(home: string, at: number, alive: (pid: number) => boolean = isStart): { readonly n: number; readonly since: number; readonly runs: boolean; readonly ended: boolean } {
  const last = read(join(home, TRIES)) as { readonly at?: unknown; readonly n?: unknown; readonly pid?: unknown } | null | undefined, since = typeof last?.at === "number" ? at - last.at : Infinity;
  const runs = since >= 0 && since < LONGEST_START_MS && Number.isSafeInteger(last?.pid) && (last!.pid as number) > 1 && alive(last!.pid as number);
  return { n: typeof last?.n === "number" && last.n >= 1 ? Math.floor(last.n) : 0, since, runs, ended: !runs && last?.pid !== undefined };
}
export const saidNo = (home: string): boolean => (read(join(home, "config.json")) as { readonly autostart?: unknown } | null | undefined)?.autostart === false;
export function startsItself(home: string, packageJson?: URL): boolean {
  const config = read(join(home, "config.json"));
  return typeof config === "object" && config !== null && !saidNo(home) && publishedAs(packageJson) !== undefined;
}

export async function startService(socket: string | undefined, fresh: boolean, { env = process.env, now = Date.now, execPath = process.execPath, packageJson, platform = process.platform, run = runDetached, alive = isStart, byHand = false }: StartDeps = {}): Promise<Started> {
  try {
    if (socket === undefined || basename(socket) !== "service.sock" || basename(dirname(socket)) !== "shm") return "off";
    const home = dirname(socket), version = publishedAs(packageJson);
    if (version === undefined || !startsItself(home, packageJson) || (env["CI"] ?? "") !== "" || env["SANDBOX_RUNTIME"] === "1") return "off";
    const stopped = join(home, STOPPED), tries = join(home, TRIES), log = join(home, LOG), at = now();
    if (byHand) wanted(home, { now, alive });
    const last = triesIn(home, at, alive), lifts = existsSync(stopped);
    if (lifts && !fresh) return "off";
    if (lifts) rmSync(stopped, { force: true });
    if (last.runs) return "starting";
    const { n, since, ended } = lifts ? NO_TRY : last;
    if (n > 0 && since >= 0 && since < AGAIN_MS[fresh ? 0 : Math.min(n, AGAIN_MS.length) - 1]!) return ended ? "waits" : "starting";
    const note = (more: { readonly pid?: number }): void => {
      rmSync(tries, { force: true });
      writeFileSync(tries, `${JSON.stringify({ at, n: n + 1, ...more })}\n`, { mode: 0o600 });
    };
    note({});
    if (existsSync(log) && statSync(log).size > LOG_BYTES) renameSync(log, `${log}.1`);
    appendFileSync(log, `${BEGINS}${new Date(at).toISOString()}\n`, { mode: 0o600 });
    const kept: Record<string, string> = {};
    for (const [name, value] of Object.entries(env)) if (value !== undefined && KEPT.test(name)) kept[name] = value;
    const path = Object.keys(kept).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
    kept[path] = [dirname(execPath), kept[path] ?? ""].filter((dir) => dir !== "").join(delimiter);
    kept["XDG_DATA_HOME"] = dirname(home);
    kept[FOR_A_SESSION] = "1";
    kept["npm_config_update_notifier"] = "false";
    const serve = ["serve", "--ends-when-idle", String(IDLE_HOURS)], here = inNpx(version, { env: kept, platform }), npx = here ?? npxOf(execPath);
    if (npx === undefined && platform === "win32") return "off";
    const pid = await run(npx === undefined ? "npx" : execPath, [...(npx === undefined ? [] : [npx]), ...(here === undefined ? ["-y", version] : []), ...serve], { env: kept, log });
    note({ pid: pid ?? 0 });
    return pid === undefined ? "waits" : "started";
  } catch {
    return "off";
  }
}

const BEGINS = "--- shm: started for a session, ", LINE = 140;
const OF_A_START = /^shm serve: (?:serving on|started for a session|notes: |hook sessions |guidance before |memories before )/;
function saidIn(log: string): string {
  const all = readFileSync(log, "utf8").slice(-4096), from = all.lastIndexOf(BEGINS);
  return from < 0 ? all : all.slice(all.indexOf("\n", from) + 1);
}
function lastWords(log: string): string {
  try {
    const lines = saidIn(log).split("\n").map((line) => line.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim()).filter((line) => line !== "" && !/^npm (?:notice|warn)\b/i.test(line) && !OF_A_START.test(line));
    return lines.slice(-3).map((line) => (line.length <= LINE ? line : `${/^[\s\S]{40,}\.(?=\s)/.exec(line.slice(0, LINE - 1))?.[0] ?? line.slice(0, LINE - 2)} …`)).join(" ");
  } catch {
    return "";
  }
}

function cure(log: string, { packageJson, env, platform }: { readonly packageJson?: URL | undefined } & NpxPlace): string {
  const version = publishedAs(packageJson), place = { env, platform };
  try {
    const folder = version === undefined ? undefined : /MODULE_NOT_FOUND|Cannot find (?:module|package)/.test(saidIn(log)) ? npxFolder(version, place) : halfInNpx(version, place);
    return folder === undefined || !existsSync(folder) ? "" : ` npm's download of SHM is incomplete, and npx doesn't mend that: delete ${folder.replace(/[\p{Cc}\p{Cf}]/gu, "?")}, then start it again.`;
  } catch {
    return "";
  }
}

export function saidLast(socket: string, deps: { readonly packageJson?: URL | undefined } & NpxPlace = {}): string {
  const log = join(dirname(socket), LOG), words = lastWords(log);
  return `${words === "" ? "" : ` It said last: "${words}"`} All that it said is in ${log}.${cure(log, deps)}`;
}

export async function startAndSay(socket: string | undefined, fresh: boolean, deps: StartDeps = {}): Promise<string | undefined> {
  const came = await startService(socket, fresh, deps);
  if (came === "started" || came === "starting") return "SHM is starting its service: your notes come with your prompts in a moment. A first start can take some minutes, because it downloads the ranking models.";
  if (came === "off" || socket === undefined) return undefined;
  return `SHM's service was started and has ended, so your notes don't reach this session.${saidLast(socket, deps)} To see it start: ${homeBefore(socket)}${startCommand(deps.packageJson)}`;
}

export function inVain(socket: string, { now = Date.now, alive }: Pick<StartDeps, "now" | "alive"> = {}): boolean {
  const { n, ended } = triesIn(dirname(socket), now(), alive);
  return n > 0 && ended;
}

export function howItStarts(socket: string, { packageJson, now = Date.now, alive, env, platform }: Omit<StartDeps, "run" | "execPath"> = {}): readonly string[] {
  const home = dirname(socket), log = join(home, LOG), at = now(), { n, since, runs, ended } = triesIn(home, at, alive), itself = startsItself(home, packageJson), stopped = existsSync(join(home, STOPPED));
  const tried = n === 0 || !(since >= 0) ? [] : [runs ? `started at ${new Date(at - since).toISOString()}, and still starting: a first start downloads some files` : !ended && since < AGAIN_MS[0]! ? "started a moment ago: it isn't up yet" : `started ${n === 1 ? "once" : `${n} times`}, the last time at ${new Date(at - since).toISOString()}, and ended`];
  const words = tried.length > 0 ? lastWords(log) : "";
  return [
    `who starts it: ${!itself ? `you, with ${homeBefore(socket)}${startCommand(packageJson)}` : stopped ? "your next session, or shm start at once; it was stopped, so a prompt doesn't" : "your next session or prompt"}`,
    ...tried.map((line) => `last start: ${line}${words === "" ? "" : `; it said last: "${words}"`}; all that it said: ${log}${ended ? cure(log, { packageJson, env, platform }).replace(/^ /, "; ").replace(/\.$/, "") : ""}`),
  ];
}

const away = (file: string): void => {
  try {
    rmSync(file, { force: true });
  } catch {
  }
};
export const noTry = (home: string): void => away(join(home, TRIES));
export const lift = (home: string): void => away(join(home, STOPPED));

export function wanted(home: string, { now = Date.now, alive }: Pick<StartDeps, "now" | "alive"> = {}): void {
  if (!triesIn(home, now(), alive).runs) noTry(home);
  lift(home);
}

const markStop = (home: string, now: () => number): void => writeFileSync(join(home, STOPPED), `${new Date(now()).toISOString()}\n`, { mode: 0o600 });
export function stoppedByHand(home: string, now: () => number = Date.now): void {
  noTry(home);
  markStop(home, now);
}

export function stoppedEarly(home: string, { now = Date.now, alive }: Pick<StartDeps, "now" | "alive"> = {}): boolean {
  markStop(home, now);
  return triesIn(home, now(), alive).runs;
}
