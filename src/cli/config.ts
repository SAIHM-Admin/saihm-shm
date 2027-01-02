import { closeSync, openSync, statSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { ON_TOP } from "../inject/parts.js";
import { memoriesProblem, type MemoriesSettings } from "./memories_settings.js";
import { DEFAULT_HOST_MAX_BYTES, DEFAULT_HOST_TURN_ITEMS, MAX_HOST_ITEMS, MAX_HOST_MAX_BYTES, MIN_HOST_HEAD_BYTES, NOTE_EXTENSION, NOTE_MAX_BYTES, NOTE_NAME_MAX_BYTES, SAIHM_CELL_ID_LENGTH, promptReplyFraming } from "../host/adapter.js";
import { MOST_TOLD_BYTES } from "../host/session_start_event.js";
import { socketPathProblem } from "../host/socket_path.js";
import { PRODUCTION_PROFILE } from "../profile/production.js";
import { writeFileAtomic } from "../store/atomic_write.js";
import { pathFact, printable, searchRemedy, shellWord, type PathFact } from "./home.js";

export const CONFIG_RESET = "move config.json aside, then run shm setup again in each project it served";

export function unreadableConfigRemedy(path: string, fact: Extract<PathFact, { kind: "unreadable" }>, uid?: number): string {
  if (fact.found !== undefined) return `make it readable by its owner: chmod 600 ${printable(shellWord(path))}`;
  if (fact.blockedBy !== undefined) return searchRemedy(fact.blockedBy, dirname(path), uid);
  return "a folder on the way to it cannot be searched by this account";
}

export const SAIHM_CLIENT_VERSION = "0.19.1";
export const FORMER_CLIENT_VERSIONS: readonly string[] = ["0.16.0", "0.17.0", "0.18.0"];
export const SAIHM_CLIENT_PACKAGE = "@saihm/mcp-server-pro";

export interface SaihmClientSpec {
  readonly command: "npx";
  readonly args: readonly [string, string];
}

export interface ShmConfig {
  readonly version: string;
  readonly socket: string;
  readonly notes: string | null;
  readonly projects: readonly string[];
  readonly claudeConfigDir: string;
  readonly guidance?: boolean;
  readonly prompt?: PromptSettings;
  readonly autostart?: boolean;
  readonly brief?: boolean;
  readonly helperMaxBytes?: number;
  readonly memories?: MemoriesSettings;
  readonly saihm: SaihmClientSpec;
}

export interface PromptSettings {
  readonly enabled?: boolean;
  readonly maxItems?: number;
  readonly maxBytes?: number;
  readonly relevanceFloor?: number;
}

export interface PromptInEffect {
  readonly enabled: boolean;
  readonly maxItems: number;
  readonly maxBytes: number;
  readonly moreBytes: number;
  readonly relevanceFloor: number;
}

export function promptSettingsInEffect(p: PromptSettings | undefined): PromptInEffect {
  return {
    enabled: p?.enabled !== false,
    maxItems: p?.maxItems ?? DEFAULT_HOST_TURN_ITEMS,
    maxBytes: p?.maxBytes ?? DEFAULT_HOST_MAX_BYTES,
    moreBytes: p?.maxBytes === undefined ? ON_TOP : 0,
    relevanceFloor: p?.relevanceFloor ?? PRODUCTION_PROFILE.relevanceFloor,
  };
}

export function describePromptInEffect(e: PromptInEffect): string {
  if (!e.enabled) return "off";
  return `on: at most ${e.maxItems} ${e.maxItems === 1 ? "memory" : "memories"} and ${e.maxBytes} bytes per prompt${e.moreBytes > 0 ? ` (${e.maxBytes + e.moreBytes} with headings and other entries of a long note)` : ""}, relevance floor ${e.relevanceFloor}`;
}

export function promptRoomNote(e: PromptInEffect, notes?: string | null): string | undefined {
  if (!e.enabled) return undefined;
  const f = promptReplyFraming({ maxBytes: e.maxBytes, relevanceFloor: e.relevanceFloor, maxItems: e.maxItems, ...(typeof notes === "string" ? { notes } : {}) });
  if (e.maxBytes >= f.cut) return undefined;
  const reckoned =
    typeof notes === "string"
      ? `a note of up to ${NOTE_MAX_BYTES} bytes (the most serve reads) whose file name has up to ${NOTE_NAME_MAX_BYTES} bytes`
      : `a memory of up to ${NOTE_MAX_BYTES} bytes whose id has up to ${NOTE_NAME_MAX_BYTES - NOTE_EXTENSION.length} bytes`;
  return (
    `${e.maxBytes} bytes leave no room to cut a memory to fit: one shown cut takes at least ${f.cut} bytes (a head of ${MIN_HOST_HEAD_BYTES} bytes, ` +
    `its cut note, the reply's header and fence, for a ${SAIHM_CELL_ID_LENGTH}-character cell id), so a memory of more than ${Math.max(0, e.maxBytes - f.whole)} bytes gets nothing; ` +
    `--prompt-max-bytes ${f.enough} or more shows one cut, reckoned for ${reckoned}`
  );
}

const PROMPT_KEYS = ["enabled", "maxItems", "maxBytes", "relevanceFloor"] as const;

export function samePromptSettings(a: PromptSettings | undefined, b: PromptSettings | undefined): boolean {
  return JSON.stringify(orderedPrompt(a) ?? {}) === JSON.stringify(orderedPrompt(b) ?? {});
}

const wholeIn = (v: unknown, lo: number, hi: number): boolean => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

export function promptSettingsProblem(v: unknown): string | undefined {
  if (!isPlainObject(v)) return '"prompt" must be an object';
  const extra = Object.keys(v).filter((k) => !(PROMPT_KEYS as readonly string[]).includes(k));
  if (extra.length > 0) return `"prompt" has fields this version does not know: ${extra.map((k) => JSON.stringify(k)).join(", ")}`;
  if ("enabled" in v && typeof v["enabled"] !== "boolean") return '"prompt.enabled" must be true or false';
  if ("maxItems" in v && !wholeIn(v["maxItems"], 1, MAX_HOST_ITEMS)) return `"prompt.maxItems" must be a whole number from 1 to ${MAX_HOST_ITEMS}`;
  if ("maxBytes" in v && !wholeIn(v["maxBytes"], 1, MAX_HOST_MAX_BYTES)) return `"prompt.maxBytes" must be a whole number from 1 to ${MAX_HOST_MAX_BYTES}`;
  if ("relevanceFloor" in v && (typeof v["relevanceFloor"] !== "number" || !Number.isFinite(v["relevanceFloor"]))) return '"prompt.relevanceFloor" must be a finite number';
  return undefined;
}

const SEMVER = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,40})?$/;

export function isClientVersion(v: unknown): v is string {
  return typeof v === "string" && SEMVER.test(v);
}

export function saihmClientSpec(version: string): SaihmClientSpec {
  if (!isClientVersion(version)) throw new RangeError(`saihmClientSpec: ${JSON.stringify(version)} is not a version`);
  return { command: "npx", args: ["-y", `${SAIHM_CLIENT_PACKAGE}@${version}`] };
}

export function clientVersionOf(spec: SaihmClientSpec): string | undefined {
  const prefix = `${SAIHM_CLIENT_PACKAGE}@`;
  const v = spec.args[1].startsWith(prefix) ? spec.args[1].slice(prefix.length) : undefined;
  return isClientVersion(v) ? v : undefined;
}

const KEYS = ["version", "socket", "notes", "projects", "claudeConfigDir", "guidance", "prompt", "autostart", "brief", "helperMaxBytes", "memories", "saihm"] as const;
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function configProblem(value: unknown): string | undefined {
  if (!isPlainObject(value)) return "it is not a JSON object";
  const extra = Object.keys(value).filter((k) => !(KEYS as readonly string[]).includes(k));
  if (extra.length > 0) return `it has fields this version does not know: ${extra.map((k) => JSON.stringify(k)).join(", ")}`;
  const v = value["version"];
  if (typeof v !== "string" || v === "" || v.length > 64) return '"version" must be a non-empty string';
  const s = value["socket"];
  if (typeof s !== "string" || !isAbsolute(s)) return '"socket" must be an absolute path';
  const sp = socketPathProblem(s);
  if (sp !== undefined) return `"socket": ${sp}`;
  const n = value["notes"];
  if (n !== null && (typeof n !== "string" || !isAbsolute(n))) return '"notes" must be an absolute path or null';
  const p = value["projects"];
  if (!Array.isArray(p) || p.some((x) => typeof x !== "string" || !isAbsolute(x))) return '"projects" must be a list of absolute paths';
  if (new Set(p).size !== p.length) return '"projects" lists a path twice';
  const cd = value["claudeConfigDir"];
  if (typeof cd !== "string" || !isAbsolute(cd)) return '"claudeConfigDir" must be an absolute path';
  if ("guidance" in value && typeof value["guidance"] !== "boolean") return '"guidance" must be true or false';
  for (const key of ["autostart", "brief"]) if (key in value && typeof value[key] !== "boolean") return `"${key}" must be true or false`;
  const h = value["helperMaxBytes"];
  if ("helperMaxBytes" in value && !(typeof h === "number" && Number.isInteger(h) && h >= 0 && h <= MOST_TOLD_BYTES)) return `"helperMaxBytes" must be a whole number from 0 to ${MOST_TOLD_BYTES}`;
  if ("memories" in value) {
    const mp = memoriesProblem(value["memories"]);
    if (mp !== undefined) return mp;
  }
  if ("prompt" in value) {
    const pp = promptSettingsProblem(value["prompt"]);
    if (pp !== undefined) return pp;
  }
  const c = value["saihm"];
  if (!isPlainObject(c) || Object.keys(c).sort().join(",") !== "args,command") return '"saihm" must be exactly { command, args }';
  if (c["command"] !== "npx") return '"saihm.command" must be "npx"';
  const a = c["args"];
  if (!Array.isArray(a) || a.length !== 2 || a[0] !== "-y" || typeof a[1] !== "string") return `"saihm.args" must be ["-y", "${SAIHM_CLIENT_PACKAGE}@<version>"]`;
  if (clientVersionOf({ command: "npx", args: [a[0], a[1]] }) === undefined) return `"saihm.args" must name ${SAIHM_CLIENT_PACKAGE}@<version>`;
  return undefined;
}

export type ParsedConfig = { readonly ok: true; readonly config: ShmConfig } | { readonly ok: false; readonly reason: string };

export function parseConfig(text: string): ParsedConfig {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: "it is not valid JSON" };
  }
  const problem = configProblem(value);
  return problem === undefined ? { ok: true, config: value as ShmConfig } : { ok: false, reason: problem };
}

function orderedPrompt(p: PromptSettings | undefined): Record<string, boolean | number> | undefined {
  if (p === undefined) return undefined;
  const out: Record<string, boolean | number> = {};
  for (const k of PROMPT_KEYS) if (p[k] !== undefined) out[k] = p[k];
  return Object.keys(out).length > 0 ? out : undefined;
}

export function renderConfig(c: ShmConfig): string {
  const prompt = orderedPrompt(c.prompt);
  const ordered = {
    version: c.version,
    socket: c.socket,
    notes: c.notes,
    projects: [...c.projects],
    claudeConfigDir: c.claudeConfigDir,
    guidance: c.guidance === true,
    ...(prompt !== undefined ? { prompt } : {}),
    ...(c.autostart === false ? { autostart: false } : {}),
    ...(c.brief === false ? { brief: false } : {}),
    ...(c.helperMaxBytes !== undefined ? { helperMaxBytes: c.helperMaxBytes } : {}),
    ...(c.memories !== undefined ? { memories: { ...(c.memories.only !== undefined ? { only: [...c.memories.only] } : {}), ...(c.memories.except !== undefined ? { except: [...c.memories.except] } : {}) } } : {}),
    saihm: { command: c.saihm.command, args: [...c.saihm.args] },
  };
  const problem = configProblem(ordered);
  if (problem !== undefined) throw new RangeError(`renderConfig: ${problem}`);
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

export interface ConfigUpdate {
  readonly version: string;
  readonly socket: string;
  readonly project: string;
  readonly claudeConfigDir: string;
  readonly saihmVersion: string;
  readonly notes?: string;
  readonly guidance: boolean;
  readonly prompt?: PromptSettings;
  readonly autostart?: boolean;
  readonly brief?: boolean;
  readonly helperMaxBytes?: number;
  readonly memories?: MemoriesSettings;
}

export interface PromptSettingsChange {
  readonly enabled?: boolean;
  readonly maxItems?: number | null;
  readonly maxBytes?: number | null;
  readonly relevanceFloor?: number | null;
}

export function resolvePromptSettings(recorded: PromptSettings | undefined, change: PromptSettingsChange | undefined): PromptSettings | undefined {
  const out: { -readonly [K in keyof PromptSettings]: PromptSettings[K] } = {};
  for (const k of PROMPT_KEYS) {
    const asked = change?.[k];
    const v = asked === undefined ? recorded?.[k] : asked === null ? undefined : asked;
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function mergeConfig(existing: ShmConfig | undefined, u: ConfigUpdate): ShmConfig {
  const projects = existing === undefined ? [u.project] : existing.projects.includes(u.project) ? [...existing.projects] : [...existing.projects, u.project];
  const prompt = orderedPrompt(u.prompt) as PromptSettings | undefined;
  return { version: u.version, socket: u.socket, notes: u.notes ?? existing?.notes ?? null, projects, claudeConfigDir: u.claudeConfigDir, guidance: u.guidance, ...(prompt !== undefined ? { prompt } : {}), ...(u.autostart === false ? { autostart: false } : {}), ...(u.brief === false ? { brief: false } : {}), ...(u.helperMaxBytes !== undefined ? { helperMaxBytes: u.helperMaxBytes } : {}), ...(u.memories !== undefined ? { memories: u.memories } : {}), saihm: saihmClientSpec(u.saihmVersion) };
}

export function sameConfig(a: ShmConfig, b: ShmConfig): boolean {
  return renderConfig(a) === renderConfig(b);
}

export function worksAlike(a: ShmConfig, b: ShmConfig): boolean {
  const { autostart: _, brief: __, helperMaxBytes: ___, ...read } = a;
  return sameConfig({ ...read, version: b.version, projects: b.projects, ...(b.autostart !== undefined ? { autostart: b.autostart } : {}), ...(b.brief !== undefined ? { brief: b.brief } : {}), ...(b.helperMaxBytes !== undefined ? { helperMaxBytes: b.helperMaxBytes } : {}) }, b);
}

export type ReadConfig =
  | { readonly state: "absent" }
  | { readonly state: "invalid"; readonly reason: string; readonly remedy?: string }
  | { readonly state: "ok"; readonly config: ShmConfig; readonly text: string };

export function readConfigFile(path: string, uid?: number): ReadConfig {
  const f = pathFact(path, { withText: true });
  if (f.kind === "absent") return { state: "absent" };
  if (f.kind === "unreadable") {
    if (f.found !== undefined && uid !== undefined && f.found.uid !== uid) return { state: "invalid", reason: "it belongs to another account" };
    return { state: "invalid", reason: `it could not be read (${f.code})`, ...(f.code === "EACCES" ? { remedy: unreadableConfigRemedy(path, f, uid) } : {}) };
  }
  if (f.kind !== "file") return { state: "invalid", reason: f.kind === "symlink" ? "it is a symbolic link" : "it is not a regular file" };
  if (uid !== undefined && f.uid !== uid) return { state: "invalid", reason: "it belongs to another account" };
  if (f.tooLarge === true || f.notUtf8 === true || f.text === undefined) return { state: "invalid", reason: "it is not readable UTF-8 text of a sane size" };
  const parsed = parseConfig(f.text);
  return parsed.ok ? { state: "ok", config: parsed.config, text: f.text } : { state: "invalid", reason: parsed.reason };
}

export function projectsNow(path: string, running: ShmConfig, uid?: number): () => readonly string[] {
  const now = configNow(path, running, uid);
  return () => now().projects;
}
export function configNow(path: string, running: ShmConfig, uid?: number): () => Pick<ShmConfig, "projects" | "memories"> {
  let { projects, memories } = running;
  let seen = "";
  return () => {
    try {
      const st = statSync(path, { bigint: true });
      const mark = `${st.ino} ${st.size} ${st.mtimeNs}`;
      const now = mark === seen ? undefined : readConfigFile(path, uid);
      if (now?.state === "ok") {
        seen = mark;
        const same = now.config.notes === running.notes && now.config.claudeConfigDir === running.claudeConfigDir;
        projects = same ? now.config.projects : now.config.projects.filter((p) => projects.includes(p));
        memories = now.config.memories;
      }
    } catch {
    }
    return { projects, ...(memories !== undefined ? { memories } : {}) };
  };
}

export async function writeConfigFile(path: string, config: ShmConfig, expected: string | null): Promise<void> {
  const text = renderConfig(config);
  const lock = `${path}.lock`;
  const deadline = Date.now() + CONFIG_LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx", 0o600));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let age = 0;
      try { age = Date.now() - statSync(lock).mtimeMs; } catch { continue; }
      if (age > CONFIG_LOCK_STALE_MS) { try { unlinkSync(lock); } catch { } continue; }
      if (Date.now() > deadline) throw new Error(`${path}: another shm setup is writing it (${lock}); nothing was written to it; run setup again`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }
  try {
    const now = pathFact(path, { withText: true });
    const same = expected === null ? now.kind === "absent" : now.kind === "file" && now.text === expected;
    if (!same) throw new Error(`${path}: changed while setup ran; nothing was written to it; run setup again`);
    await writeFileAtomic(path, text);
  } finally {
    try { unlinkSync(lock); } catch { }
  }
}

const CONFIG_LOCK_WAIT_MS = 2000;
const CONFIG_LOCK_STALE_MS = 30_000;
