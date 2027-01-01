import { parseLifecycle, type LifecycleStamp } from "../retrieval/thread_lifecycle.js";
import { epochFromFrontmatter } from "./epoch.js";

export interface ParsedDocument {
  readonly frontmatter: ReadonlyMap<string, string>;
  readonly metadata: ReadonlyMap<string, string>;
  readonly keys: ReadonlyMap<string, string>;
  readonly body: string;
}

const METADATA_BLOCK = "metadata";

const BLOCK_SCALAR = /^[>|](?:[+-]?[1-9]?|[1-9][+-])(?:[ \t]+#.*)?$/;

const NOT_TEXT = /^-(?:\s|$)|^[[{]|^[^\s"'][^:]*:(?:\s|$)|^(?:"[^"]*"|'[^']*')[ \t]*:(?:\s|$)/;

const STAMP_KEYS = ["thread", "status", "kind", "conventionVersion", "convention-version"] as const;

export function parseFrontmatter(text: string): ParsedDocument {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const m = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(src);
  if (!m) return { frontmatter: new Map(), metadata: new Map(), keys: new Map(), body: src };
  const fm = new Map<string, string>();
  const meta = new Map<string, string>();
  let inMeta = false;
  let metaSeen = false;
  let childIndent: string | undefined;
  let description: string[] | undefined;
  let inBlock = false;
  let comment = "";
  const endDescription = (): void => {
    if (description !== undefined) fm.set("description", unquote(description.length > 0 ? description.join(" ") : comment));
    description = undefined;
  };
  const inQuotes = (lines: readonly string[]): boolean => {
    const quote = lines[0]?.[0];
    return (quote === '"' || quote === "'") && !(lines.at(-1)!.endsWith(quote) && (lines.length > 1 || lines[0]!.length > 1));
  };
  for (const line of (m[1] ?? "").split(/\r?\n/)) {
    const kv = /^([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:[ \t]*(.*)$/.exec(line);
    if (kv) {
      const key = kv[1]!;
      const written = (kv[2] ?? "").trim();
      const block = key === "description" && BLOCK_SCALAR.test(written);
      const commented = key === "description" && written.startsWith("#");
      const none = block || commented;
      const value = none ? "" : unquote(written);
      endDescription();
      inMeta = key === METADATA_BLOCK && value === "" && !metaSeen;
      if (key === METADATA_BLOCK) metaSeen = true;
      if (fm.has(key)) continue;
      fm.set(key, value);
      if (key === "description") {
        description = none || written === "" ? [] : [written];
        inBlock = block;
        comment = commented ? written : "";
      }
      continue;
    }
    if (description !== undefined && /^[ \t]*$|^[ \t]+\S/.test(line)) {
      const text = line.trim();
      if (text === "" || (!inBlock && text.startsWith("#") && !inQuotes(description))) continue;
      if (description.length > 0 || inBlock || !NOT_TEXT.test(text)) {
        description.push(text);
        continue;
      }
    }
    endDescription();
    if (!inMeta) continue;
    const child = /^([ \t]+)([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:[ \t]*(.*)$/.exec(line);
    if (!child) {
      if (/^\S/.test(line)) inMeta = false;
      continue;
    }
    childIndent ??= child[1]!;
    if (child[1] !== childIndent) continue;
    const written = (child[3] ?? "").trim();
    if (!meta.has(child[2]!)) meta.set(child[2]!, child[2] === "description" && BLOCK_SCALAR.test(written) ? "" : unquote(written));
  }
  endDescription();
  const keys = new Map<string, string>(meta);
  for (const [k, v] of fm) keys.set(k, v);
  return { frontmatter: fm, metadata: meta, keys, body: src.slice(m[0].length) };
}

function unquote(v: string): string {
  const q = v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")));
  return q ? v.slice(1, -1) : v;
}

export function stampFromDocument(text: string): LifecycleStamp {
  return stampOfParsed(parseFrontmatter(text));
}

function stampOfParsed({ keys: frontmatter, body }: ParsedDocument): LifecycleStamp {
  const pairs: string[] = [];
  for (const k of STAMP_KEYS) {
    const v = frontmatter.get(k);
    if (v !== undefined && v !== "") pairs.push(`${k}: ${v}`);
  }
  const fromFm = pairs.length > 0 ? parseLifecycle(pairs.join(" ")) : {};
  const firstLine = body.slice(0, indexOfLineEnd(body));
  const fromLine1 = parseLifecycle(firstLine);
  return {
    ...fromLine1,
    ...fromFm,
  };
}

function indexOfLineEnd(s: string): number {
  const i = s.indexOf("\n");
  return i === -1 ? s.length : i;
}

export function deriveLabel(text: string, maxChars = 120): string {
  return labelOfParsed(parseFrontmatter(text), maxChars);
}

function labelOfParsed({ keys: frontmatter, body }: ParsedDocument, maxChars: number): string {
  const desc = (frontmatter.get("description") ?? "").trim();
  const label = desc !== "" ? desc : beginningOf(body, maxChars).replace(/\s+/g, " ").trim();
  return truncateCodePoints(label, maxChars);
}

const COMMENT = /<!--[\s\S]*?-->/g, PICTURE = /!\[[^\]\n]*\]\([^()\n]*\)/g, LINK = /\[([^[\]\n]*)\]\([^()\n]*\)/g;
const LOADS = /^\s*(?:import\s[^\n]*['"][^'"\n]+['"];?|import\s*\{[^}]*\}\s*from\s*['"][^'"\n]+['"];?)[ \t]*(?:\n|$)/;
const TAG = /<\/?(?:a|b|br|center|details|div|em|h[1-6]|hr|i|img|kbd|p|picture|source|span|strong|sub|summary|sup|table|tbody|td|th|thead|tr)(?:\s[^<>]*)?\/?>/gi;
const READ = 4_000;
function beginningOf(body: string, maxChars: number): string {
  let text = body.slice(0, Math.max(READ, 2 * maxChars)).replace(COMMENT, " ");
  for (let m = LOADS.exec(text); m !== null; m = LOADS.exec(text)) text = text.slice(m[0].length);
  const said = text.replace(PICTURE, " ").replace(LINK, "$1").replace(TAG, " ");
  return /[\p{L}\p{N}]/u.test(said) ? said : body.slice(0, Math.max(READ, 2 * maxChars));
}

export interface DocumentDescription {
  readonly label: string;
  readonly stamp: LifecycleStamp;
  readonly body: string;
  readonly epoch?: number;
  readonly title?: string;
  readonly docType?: string;
}

function docTypeOf(keys: ReadonlyMap<string, string>): string | undefined {
  const raw = keys.get("type")?.trim();
  if (raw === undefined) return undefined;
  const unquoted = /^(["'])(.*)\1$/.exec(raw)?.[2] ?? raw;
  const t = unquoted.trim().toLowerCase();
  return t === "" ? undefined : t;
}

export function describeDocument(text: string, maxChars = 120): DocumentDescription {
  const parsed = parseFrontmatter(text);
  const epoch = epochFromFrontmatter(parsed.keys);
  const docType = docTypeOf(parsed.keys), described = (parsed.keys.get("description") ?? "").trim() !== "";
  return {
    label: labelOfParsed(parsed, maxChars),
    stamp: stampOfParsed(parsed),
    body: parsed.body,
    ...(described ? {} : { title: (parsed.keys.get("title") ?? "").trim() }),
    ...(epoch !== undefined ? { epoch } : {}),
    ...(docType !== undefined ? { docType } : {}),
  };
}

export function truncateCodePoints(s: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (s.length <= maxChars) return s;
  const cut = s.slice(0, maxChars);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}
