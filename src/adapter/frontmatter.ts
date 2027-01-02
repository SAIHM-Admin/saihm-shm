import { parseLifecycle, threadName, type LifecycleStamp } from "../retrieval/thread_lifecycle.js";
import { epochFromFrontmatter } from "./epoch.js";

export interface ParsedDocument {
  readonly frontmatter: ReadonlyMap<string, string>;
  readonly metadata: ReadonlyMap<string, string>;
  readonly keys: ReadonlyMap<string, string>;
  readonly sources: readonly string[];
  readonly body: string;
}

const METADATA_BLOCK = "metadata";

const BLOCK_SCALAR = /^[>|](?:[+-]?[1-9]?|[1-9][+-])(?:[ \t]+#.*)?$/;

const NOT_TEXT = /^-(?:\s|$)|^[[{]|^[^\s"'][^:]*:(?:\s|$)|^(?:"[^"]*"|'[^']*')[ \t]*:(?:\s|$)/;

const A_DASH = /^-(?:\s+|$)/;

export const SOURCE_KEYS: readonly string[] = ["sources", "source", "made_from", "derived_from", "drawn_from", "based_on"];
const LISTS: ReadonlySet<string> = new Set([...SOURCE_KEYS, "free_of", "mentions", "supersedes", "superseded_by", "replaced_by"]);
const BELOW: ReadonlySet<string> = new Set([...LISTS, "type", "kind", "status"]);

const KNOWN: ReadonlySet<string> = new Set([METADATA_BLOCK, "description", "title", "name", "type", "kind", "status", "thread", "date", "updated", "archived", "active", "expires", "expired", "valid_until", ...LISTS]);
const keyOf = (written: string): string => {
  const low = written.toLowerCase().replace(/-/g, "_");
  return KNOWN.has(low) ? low : low === "supersededby" ? "superseded_by" : written;
};
function named(key: string, times: readonly (readonly string[])[]): string {
  const values = times.map(([written, ...below]) => [valueOf(key, written!), ...below.map((line) => line.trim().replace(A_DASH, "").replace(/(?:^|\s)#.*$/, ""))].filter((line) => line !== "" && line !== "[" && line !== "]").join(", ")).filter((v) => v !== "");
  return values.length < 2 ? values[0] ?? "" : values.map((v) => v.replace(/^\[(?!\[)([\s\S]*)\]$/, "$1")).join(", ");
}

function sourcesOf(lines: readonly string[]): readonly string[] {
  const items: string[][] = [[]];
  for (const line of lines) {
    if (A_DASH.test(line)) items.push([]);
    items.at(-1)!.push(line.replace(A_DASH, ""));
  }
  return items.map(([first = "", ...more]) => bare(uncommented(` ${[...(BLOCK_SCALAR.test(first) ? [] : [first]), ...more].join("\n")}`, /\s/).replace(/\\\n/g, "").trim())).filter((item) => item !== "");
}
function bare(item: string): string {
  const all = unquoted(item);
  return all !== item ? all : (A_LIST.test(item) ? item.slice(1, -1) : item).replace(/"[^"\\]*(?:\\[^][^"\\]*)*"/g, (its) => `"${unquote(its)}"`).replace(/(?<![^\s,[({:-])'(?:[^']|'')*'(?![^\s,\])}])/g, (its) => `'${unquote(its)}'`).trim();
}
const A_LIST = /^\[(?!\[[^[])(?![^[\]]*\][([])[\s\S]*\]$/;

const STAMP_KEYS = ["thread", "status", "kind", "conventionVersion", "convention-version"] as const;

export function parseFrontmatter(text: string): ParsedDocument {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const m = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(src);
  if (!m) return { frontmatter: new Map(), metadata: new Map(), keys: new Map(), sources: [], body: src };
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
  const lists = new Map<Map<string, string>, Map<string, string[][]>>([[fm, new Map()], [meta, new Map()]]);
  let list: { readonly lines: string[]; readonly indent: number; dash: number; open: boolean } | undefined;
  const put = (into: Map<string, string>, key: string, value: string, written: string, indent: number): void => {
    into.set(key, value);
    if (!BELOW.has(key)) return;
    const all = lists.get(into)!, lines = [written], times = all.get(key);
    if (times === undefined) all.set(key, [lines]);
    else times.push(lines);
    list = { lines, indent, dash: /^(?:#(?:\s|$)|$)/.test(written) ? Infinity : -1, open: written.startsWith("[") && !written.includes("]") };
  };
  for (const line of (m[1] ?? "").replace(/\r(?!\n)|[\u2028\u2029]/g, " ").split(/\r?\n/)) {
    if (list !== undefined) {
      const item = line.trim(), indent = line.length - line.trimStart().length;
      if (item.startsWith("#") && indent <= list.indent) continue;
      if (list.open || item === "" || indent > list.indent || (indent === list.indent && /^(?:-(?:\s|$)|\])/.test(item))) {
        list.open &&= !item.includes("]");
        if (A_DASH.test(item) && list.dash === Infinity) list.dash = indent;
        list.lines.push(A_DASH.test(item) && indent > list.dash ? ` ${item}` : item);
        continue;
      }
      list = undefined;
    }
    const kv = /^(["']?)([A-Za-z_][A-Za-z0-9_-]*)\1[ \t]*:[ \t]*(.*)$/.exec(line);
    if (kv) {
      const key = keyOf(kv[2]!);
      const written = (kv[3] ?? "").trim();
      const block = key === "description" && BLOCK_SCALAR.test(written);
      const commented = key === "description" && written.startsWith("#");
      const none = block || commented;
      const value = none ? "" : valueOf(key, written);
      endDescription();
      inMeta = key === METADATA_BLOCK && value === "" && !metaSeen;
      if (key === METADATA_BLOCK) metaSeen = true;
      if (fm.has(key) && !LISTS.has(key)) continue;
      put(fm, key, value, written, 0);
      if (key === METADATA_BLOCK && value.startsWith("{") && value.endsWith("}")) {
        for (const pair of value.slice(1, -1).split(",")) {
          const colon = pair.indexOf(":"), name = keyOf(unquote(pair.slice(0, Math.max(colon, 0)).trim()));
          if (colon > 0 && name !== "" && !meta.has(name)) meta.set(name, unquote(pair.slice(colon + 1).trim()));
        }
      }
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
    const child = /^([ \t]+)(?:["'](?=[\w-]+["']))?([A-Za-z_][A-Za-z0-9_-]*)["']?[ \t]*:[ \t]*(.*)$/.exec(line);
    if (!child) {
      if (/^[^\s#]/.test(line)) inMeta = false;
      continue;
    }
    childIndent ??= child[1]!;
    if (child[1] !== childIndent) continue;
    const written = (child[3] ?? "").trim(), key = keyOf(child[2]!);
    if (meta.has(key) && !LISTS.has(key)) continue;
    const value = key === "description" && BLOCK_SCALAR.test(written) ? "" : valueOf(key, written);
    put(meta, key, value, written, childIndent.length);
  }
  endDescription();
  for (const [into, all] of lists) for (const [key, times] of all) into.set(key, named(key, times));
  const keys = new Map<string, string>(meta);
  for (const [k, v] of fm) keys.set(k, v);
  const sources = [...lists.values()].flatMap((all) => SOURCE_KEYS.flatMap((key) => (all.get(key) ?? []).flatMap(sourcesOf)));
  return { frontmatter: fm, metadata: meta, keys, sources, body: src.slice(m[0].length) };
}

const AN_ID = /^(?:[0-9a-f]{32,64}|office-msg-\S+)$/;

export function listedUnder({ keys }: Pick<ParsedDocument, "keys">, key: string): readonly string[] {
  const value = (keys.get(key) ?? "").trim(), inside = A_LIST.test(value) ? value.slice(1, -1) : value;
  const names = (inside.match(/(?:\[\[[^[\]]*\]\]|[^,])+/g) ?? []).flatMap((part) => {
    const words = part.trim().split(/\s+/);
    return words.every((w) => AN_ID.test(w)) ? words : [unquote(part.trim()).replace(/^\[\[([^\]|#]*)(?:[|#][^\]]*)?\]\]$/, "$1").trim()];
  });
  return [...new Set(names.filter((n) => n !== ""))];
}

const TEXTS: ReadonlySet<string> = new Set(["description", "title", "name"]);
function uncommented(v: string, behind = /^/): string {
  let all = "", from = 0, last = "";
  for (let i = 0; i < v.length; i++) {
    const c = v[i]!;
    if ((c === '"' || c === "'") && (last === "" || "[{(,:-".includes(last))) {
      const quoted = c === '"' ? /"[^"\\]*(?:\\[^][^"\\]*)*"/y : /'(?:[^']|'')*'/y;
      quoted.lastIndex = i;
      if (quoted.test(v)) i = quoted.lastIndex - 1;
    } else if (c === "#" && i > 0 && /\s/.test(v[i - 1]!) && behind.test(v[i + 1] ?? " ")) {
      const end = v.indexOf("\n", i);
      all += v.slice(from, i).trimEnd();
      if (end < 0) return all;
      from = i = end;
    }
    last = v[i] === "\n" ? "" : /\s/.test(c) ? last : c;
  }
  return all + v.slice(from);
}

const valueOf = (key: string, written: string): string => (TEXTS.has(key) ? unquote(written) : LISTS.has(key) ? unquoted(uncommented(written)) : unquote(uncommented(written)));
const unquoted = (v: string): string => (/^(?:"(?:[^"\\]|\\[^])*"|'(?:[^']|'')*')$/.test(v) ? unquote(v) : v);

export function unquote(v: string): string {
  const q = v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")));
  if (!q) return v;
  return v.startsWith("'") ? v.slice(1, -1).replace(/''/g, "'") : v.slice(1, -1).replace(/\\(?:(["\\/ ])|x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8}))/g, (all, sign?: string, x?: string, u?: string, long?: string) => {
    const code = parseInt(x ?? u ?? long ?? "", 16);
    return sign ?? (code < 32 || (code > 126 && code < 160) || code > 0x10ffff ? all : String.fromCodePoint(code));
  });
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
  const thread = threadName(frontmatter.get("thread") ?? "");
  return {
    ...fromLine1,
    ...fromFm,
    ...(thread !== undefined ? { thread } : {}),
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
  readonly supersedes?: readonly string[];
  readonly supersededBy?: string;
  readonly title?: string;
  readonly docType?: string;
}

function docTypeOf(keys: ReadonlyMap<string, string>): string | undefined {
  const raw = keys.get("type")?.trim();
  if (raw === undefined) return undefined;
  const unquoted = /^(["'])(.*)\1$/.exec(raw)?.[2] ?? /^\[\s*["']?([^,"'\]]*)/.exec(raw)?.[1] ?? raw;
  const t = unquoted.split(",", 1)[0]!.trim().toLowerCase();
  return t === "" ? undefined : t;
}

export function describeDocument(text: string, maxChars = 120): DocumentDescription {
  const parsed = parseFrontmatter(text);
  const epoch = epochFromFrontmatter(parsed.keys);
  const docType = docTypeOf(parsed.keys), described = (parsed.keys.get("description") ?? "").trim() !== "", supersedes = listedUnder(parsed, "supersedes"), supersededBy = listedUnder(parsed, "superseded_by")[0];
  return {
    label: labelOfParsed(parsed, maxChars),
    stamp: stampOfParsed(parsed),
    body: parsed.body,
    ...(described ? {} : { title: (parsed.keys.get("title") ?? "").trim() }),
    ...(epoch !== undefined ? { epoch } : {}),
    ...(docType !== undefined ? { docType } : {}),
    ...(supersedes.length > 0 ? { supersedes } : {}),
    ...(supersededBy !== undefined ? { supersededBy } : {}),
  };
}

export function truncateCodePoints(s: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (s.length <= maxChars) return s;
  const cut = s.slice(0, maxChars);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}
