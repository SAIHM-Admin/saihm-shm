import { namesIn, PART, read } from "../retrieval/words.js";

export const flat = (text: string): string => text.replace(/\s+/g, " ").trim();

const MAX_PATH_CHARS = 1_000;

function pathIn(word: string): readonly [from: number, to: number] {
  let from = Math.max(word.lastIndexOf("](") + 1, /^[\w-]+=/.exec(word)?.[0].length ?? 0), to = word.length;
  while (from < to && "(\"'`<[{".includes(word[from]!)) from++;
  while (to > from && ")\"'`>]},;:.!?".includes(word[to - 1]!)) to--;
  return [from, to];
}

export function namesOnly(text: string): string {
  return text.replace(/\S+/g, (word) => {
    if (word.length > MAX_PATH_CHARS || !/[/\\@]/.test(word)) return word;
    const [from, to] = pathIn(word), path = word.slice(from, to);
    const named = /^@[\w~.-]*[/\\#]|^@[\w-]+\.\w+$/.test(path) || path.includes("://") || (/[/\\]/.test(path) && /\.[A-Za-z]\w{0,5}(?:[:#].*|\(\d.*)?$/.test(path));
    if (!named) return word;
    const name = path.replace(/^@|^\w+:\/\//, "").replace(/[?#].*$/, "").replace(/(?::\d+){1,2}$/, "").split(/[/\\]/).filter((part) => part !== "").at(-1) ?? "";
    return name === "" ? word : `${word.slice(0, from)}${name}${word.slice(to)}`;
  });
}

export const PASSED = /^\W*[✔✓√]|^ok \d|^(?:--- )?PASS\b|\bPASSED\b\W*(?:\[ *\d+%\])?$|^\[ +PASSED\b|\.\.\. ok$/;
export const CLOCK = /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?|\b\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g;

const LINE_CHARS = 400;
const LIST_LINES = 500;
const BROKE = /^\W*[✖✗✘❌×]|^❯ \S+:\d+:\d+$|^X |^not ok\b|\b(?:FAIL(?:ED|URE|ING)?|[Ff]ail(?:ed|ure|ing)|ERROR|error(?:ed)?|[Uu]nhealthy|[Dd]egraded|DOWN|NotReady|Pending|Evicted|OOMKilled)\b|(?:Error|Exception|BackOff|ImagePull)\b|\b(?:Exited|Restarting) \([1-9]/;
const NOT_BROKE = /\b0 (?:failed|errors?|failures?)\b|^\W*\d+ (?:failing|failed|errors?|failures?|problems?)\b|^(?:raise|throw|except|catch|return|if|\/\/|\/?\*|#(?!\d)|[})])|[;{,.?!]$|[.?!…]\s+\p{Lu}/iu;

const failed = (line: string): boolean => BROKE.test(line) && !NOT_BROKE.test(line) && !PASSED.test(line);

const FOREIGN = /node_modules|(?:site|dist)-packages|\bnode:|<anonymous>|\/usr\/|^(?:import|export|from|#include|using|use|require|source)\b|\brequire\(/;
const bare = (word: string): string => {
  const [from, to] = pathIn(word);
  return word.slice(from, to).replace(/(?::\d+){1,2}$|\(\d+,\d+$/, "");
};
const isPath = (word: string): boolean => namesOnly(word) !== word;
const SLASH = /[/\\@]/;
const leadingFile = (line: string): string => (!SLASH.test(line) || FOREIGN.test(line) || /^(?:at|File) /.test(line) ? "" : bare(line.replace(/^(?:[$>#%]|new file:|both [a-z]+:) /, "").split(" ", 2).find((word) => !/=\w+:\/\//.test(word) && isPath(word)) ?? ""));
const anyFile = (line: string): string => (!SLASH.test(line) || FOREIGN.test(line) || line.includes("://") ? "" : line.split(" ").map(bare).find(isPath) ?? "");
const folder = (line: string): string => (!SLASH.test(line) || FOREIGN.test(line) ? "" : line.split(" ").map(bare).find((w) => /^[\w.@~-]*(?:\/[\w.@-]+){2,}\/?$/.test(w) && /[a-z]/i.test(w)) ?? "");

const GENERAL = /^(?:[ab]\/)?(?:[^/\\]*$|\.[\w-]+[/\\]|(?:docs?|deploy|infra|scripts?|static|public|assets|vendor)[/\\])/;
function shared(lines: readonly string[]): string {
  const files = lines.slice(0, LIST_LINES).map(leadingFile).filter((f) => f !== "" && !GENERAL.test(f));
  const folderOf = (file: string): string => file.replace(/^[ab]\//, "").split(/[/\\]/).slice(0, -1).slice(0, 2).join("/"), count = new Map<string, number>();
  for (const f of files) count.set(folderOf(f), (count.get(folderOf(f)) ?? 0) + 1);
  const most = Math.max(...count.values());
  return files.find((f) => count.get(folderOf(f)) === most) ?? "";
}

const IMPORT = /^(?:import\b(?:.*["'`;{(]| (?:qualified )?[\w.*]+(?:, ?[\w.]+)*(?: as \w+)?$)|from \S+ import\b|#include\b|using [\w.:<>, =]+;$|use [\w$]*(?:::|\\))/;
const IMPORT_LINES = 100;
function withoutImports(lines: readonly string[]): readonly string[] {
  const left: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!IMPORT.test(lines[i]!)) left.push(lines[i]!);
    else if (/[{(]$/.test(lines[i]!)) {
      const end = lines.slice(i + 1, i + 1 + IMPORT_LINES).findIndex((l) => /^[})]/.test(l));
      i += end + 1;
    }
  }
  return left.length > 0 ? left : lines;
}

export const nameOf = (line: string): string => /^(?:- )?["']?(?:name|title|subject|description)["']?\s*[:=]\s*["']?([^"',{}]+)/i.exec(line)?.[1]?.trim() ?? "";
const banner = (line: string): string => /^> (@?[\w./-]+)@\d/.exec(line)?.[1] ?? /^[\w.-]+@[\w.-]+:(\S*\/\S+?)[$#%]?(?: |$)/.exec(line)?.[1] ?? "";
const SERVICE = /(?:^"?|[{,\s]"|^(?:spring|otel|dd)\.)(?:service|app|component|container_name|job|project|module|(?:service|app|application)[._]name)["']?\s*[:=]\s*["']?([\w@./-]*[a-z][\w@./-]*)/;
const SERVICE_IN_CAPITALS = /^(?:export )?(?:(?:[A-Z]+_)?(?:SERVICE|APP|PROJECT)_NAME|SERVICE|APP|COMPONENT|JOB|PROJECT|MODULE)\s*[:?]?=\s*["']?([\w@./-]*[a-z][\w@./-]*)|^(?:Service|App|Project|Component): ([\w@/]+[-_.][\w@./-]*[a-z][\w@./-]*)$/;
const service = (line: string): string => {
  const m = SERVICE.exec(line) ?? SERVICE_IN_CAPITALS.exec(line);
  return m?.[1] ?? m?.[2] ?? "";
};

const WRITER = /^([\w@./-]{2,60}?)(?:[-_]\d{1,3})?\s\|(?:\s|$)|^\[([\w@./-]{2,60})\]\s|^([\w@.-]*\/[\w@./-]{1,60}) [\w:-]{1,30}(?:\$|:) |^(@?[a-z][\w./-]{0,60}):[\w:-]{1,40}: /;
const writerOf = (line: string): string => {
  const m = WRITER.exec(line), who = m?.[1] ?? m?.[2] ?? m?.[3] ?? m?.[4] ?? "";
  return !/[a-z]/.test(who) || /^\d|\.\w{1,5}$/.test(who) ? "" : who;
};
function writer(lines: readonly string[]): string {
  const count = new Map<string, number>();
  let most = "";
  for (const line of lines) {
    const who = writerOf(line);
    if (who === "") continue;
    count.set(who, (count.get(who) ?? 0) + 1);
    if (count.get(who)! > (count.get(most) ?? 0)) most = who;
  }
  return (count.get(most) ?? 0) >= Math.max(2, lines.length / 3) ? most : "";
}

const first = (lines: readonly string[], find: (line: string) => string): string => {
  for (const line of lines) {
    const found = find(line);
    if (found !== "") return found;
  }
  return "";
};

export function subjectOf(lines: readonly string[], otherwise: "" | "their beginning" = ""): string {
  const all = withoutImports(lines.map((l) => flat(l.slice(0, LINE_CHARS))).filter((l) => l !== "")), broke: string[] = [], rest: string[] = [], passed: string[] = [];
  for (const l of all) (PASSED.test(l) ? passed : failed(l) ? broke : rest).push(l);
  const told = [...broke, ...rest, ...passed];
  const file = first(broke, leadingFile) || shared([...broke, ...rest]) || first(told, anyFile) || first(told, folder);
  if (file.split(/[/\\]/).length > 3) return file;
  const above = all.slice(0, all.indexOf(broke[0] ?? "") + 1).reverse();
  const form = all.some((l) => /^e-?mail\s*:/i.test(l));
  const who = first(broke, writerOf) || writer(all) || first(above, banner) || first(all, banner) || first(told, (l) => (form && /^name\b/i.test(l) ? "" : nameOf(l))) || first(told, service);
  if (who === "" && file === "") return otherwise === "" ? "" : head(broke.length > 0 ? broke : all);
  if (who !== "" || broke.length === 0) return `${who} ${file}`.trim();
  const line = flat(broke[0]!.replace(CLOCK, " ")).slice(0, 100);
  return line.includes(file) ? line : `${line} ${file}`;
}

const TOOL = new Set("kubelet kernel systemd dockerd containerd sshd sudo fonts vite vitest jest nodemon webpack esbuild rollup eslint prettier tsc turbo nx lerna gradle maven compose buildkit localhost ci cd lint".split(" "));
const KEPT_IN = "work|code|src|dev|git|projects?|repos?|source|developer|documents|androidstudioprojects";
const KEPT = new RegExp(`^(?:${KEPT_IN})$`, "i");
const NAMED = [
  /^[\w.-]+@[\w.-]+ ([\w.@~/-]+) [%$#] /, /^➜ +([\w.@-]+)/, /^([\w.@-]+) on (?:[^\x00-\x7f]|\S+ (?:\[\S{1,8}\] )?via )/, /^(?:PS )?[A-Z]:\\((?:[^\\>]+\\)*[\w. -]+)>/, /^[$%#>] cd (\S+)/,
  /(?:^|[/\\ "'(])(?:packages|services|apps|clients|modules|crates|plugins|sites|functions|charts)[/\\]([\w@.-]+)[/\\]/,
  new RegExp(String.raw`(?:^|[ "'(])(?:/srv|/var/www|(?:~|/home/[^/ ]+|/Users/[^/ ]+)(?:/(?:${KEPT_IN}))*)/([\w.-]+)/`, "i"), /(?:^|[ "'(])([\w.-]+)\/(?:src|lib|tests?|cmd|internal)\//,
  /(?:^|\s)--(?:filter|workspace|project)[ =](@?[\w./-]+)/,
  /^([a-z][a-z\d-]{0,60}?)-[a-f\d]{8,10}-[a-z\d]{5}\s/, /\bpod "?([a-z][a-z\d-]{0,60}?)-[a-f\d]{8,10}\b/, /\b(?:pods?|deploy(?:ments?)?(?:\.apps)?|statefulsets?|cronjobs?|svc)\/([a-z][a-z\d-]{0,60}?)(?:-[a-f\d]{8,10}(?:-[a-z\d]{5})?)?(?![\w-])/, /\bapp(?:\.kubernetes\.io\/name)?=([\w.-]+)/,
  /^\w{3} +\d+ [\d:]+ \S+ ([a-z][\w@-]*)(?:\[\d+\])?: /i, /(?<![\w@-])([a-z][\w@-]{0,60})\.service\b/,
  /["']?\bservice\.name["']?\s*[:=]\s*["']?([\w@./-]+)/, /^name: ["']?([\w@./-]+)["']?$/, /^(?:Components?(?:\/s)?|Repository|Service|Application)\s*:\s*(\S+)/i, /^([\w./-]+) [•·] /,
  /[:/][\w.-]+\/([\w.-]+)\.git\b/, /^(?:To|From) \S*[:/][\w.-]+\/([\w.-]+)$/, /\/\/(?!docs\.|www\.|api\.)([a-z][\w-]*)\.(?!npmjs\.|docker\.|github\.|google|amazonaws)(?:[\w-]+\.)+[a-z]{2,}/,
  /\bat (?!org\.(?:springframework|apache|hibernate|junit|postgresql|eclipse|jetbrains|slf4j)|com\.(?:fasterxml|google|zaxxer|sun|mysql|intellij)|io\.(?:netty|micrometer|reactivex|grpc|quarkus|ktor))(?:com|org|net|io|dev|de|at|ch)\.\w+\.(\w+)\./,
  /\bwith module\.([\w-]+)\./, /\bdatabase "([\w-]+)"/, /: target ([\w.-]+): /,
] as const;
export function sourcesOf(lines: readonly string[]): ReadonlySet<string> {
  const named = new Set<string>(), out = new Set<string>();
  for (const raw of lines.length > LIST_LINES ? [...lines.slice(0, LIST_LINES / 2), ...lines.slice(-LIST_LINES / 2)] : lines) {
    const line = flat(raw.slice(0, LINE_CHARS));
    if (line === "" || /node_modules|(?:site|dist)-packages/.test(line)) continue;
    for (const name of [writerOf(line), banner(line), service(line), ...NAMED.map((kind) => kind.exec(line)?.[1] ?? "")]) named.add(name);
  }
  for (const name of named) {
    for (const part of name.replace(/^(?:~|\/(?:home|Users)\/[^/]+|(?:[A-Z]:\\)?Users\\[^\\]+)(?=[/\\]|$)/, "").split(/[/\\]/).reverse()) {
      const words = KEPT.test(part) ? [] : read(part).filter((x) => x.tells && !TOOL.has(x.w) && !PART.has(x.w)).map((x) => x.w);
      if (words.length === 0) continue;
      out.add(words.join(" "));
      break;
    }
  }
  return out;
}

const DECLARED = /\b(?:class|interface|struct|enum|trait|object|module|function|func|fn|type|const) [\p{L}\d_$]+/gu;
const inWords = (name: string): string => name.replace(/(?<=\p{Ll}|\d)(?=\p{Lu}\p{Ll})/gu, " ");

const KEY = /(?<![\w.-])(?:"([\w.-]{2,60})"\s*:|([\w.-]{2,60})=(?!=))/g;
const TYPED_CHARS = 15_000;
const SUBJECT = 2, FAILED = 3;

export function wordsBeside(typed: string, lines: readonly string[], subject: string): ReadonlyMap<string, number> {
  const names = new Map<string, number>(), seen = new Set<string>();
  const add = (text: string, weight: number): void => {
    if (seen.has(`${weight} ${text}`)) return;
    seen.add(`${weight} ${text}`);
    for (const name of namesIn(text)) names.set(name, Math.max(names.get(name) ?? 0, weight));
  };
  add(typed.length > 2 * TYPED_CHARS ? `${typed.slice(0, TYPED_CHARS)}\n${typed.slice(-TYPED_CHARS)}` : typed, 1);
  const half = LIST_LINES / 2, all = lines.length > LIST_LINES ? [...lines.slice(0, half), ...lines.slice(half, -half).filter((raw) => failed(flat(raw.slice(0, LINE_CHARS)))).slice(0, half), ...lines.slice(-half)] : lines;
  for (const raw of all) {
    const line = flat(raw.slice(0, LINE_CHARS)), keys: string[] = [];
    const rest = line.replace(KEY, (_, quoted?: string, key?: string) => {
      keys.push(quoted ?? key!);
      return " ";
    });
    if (keys.length > 0) add(keys.join(" ").replace(/[_.-]+|(?<=[a-z])(?=[A-Z])/g, " "), 1);
    add(rest, failed(line) ? FAILED : 1);
  }
  add(subject, SUBJECT);
  return names;
}

function head(lines: readonly string[]): string {
  let out = "";
  for (const line of lines.slice(0, 12)) {
    out = flat(`${out} ${line.replace(CLOCK, " ").replace(/\b(?:INFO|WARN(?:ING)?|DEBUG|ERROR|TRACE)\b|[{}[\]"\\|=$>#]+/g, " ")}`);
    if (out.length >= 40) break;
  }
  return out.slice(0, 160).replace(DECLARED, inWords);
}
