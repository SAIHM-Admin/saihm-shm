import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { PROJECT_NAME_MAX, claudeProjectSlugs, parseShmHookCommand } from "./home.js";

export interface Repository {
  readonly top: string;
  readonly checkout: string;
  readonly gitDir: string;
}

export function repositoryOf(dir: string): Repository | undefined {
  try {
    for (let at = dir; ; at = dirname(at)) {
      const git = join(at, ".git");
      const st = statSync(git, { throwIfNoEntry: false });
      if (st?.isDirectory() === true) return { top: at, checkout: at, gitDir: git };
      if (st?.isFile() === true) {
        const own = gitDirNamed(git);
        if (own === undefined) return undefined;
        const alone = { top: at, checkout: at, gitDir: own };
        if (!existsSync(join(own, "commondir"))) return alone;
        const gitDir = resolve(own, smallText(join(own, "commondir")));
        if (dirname(own) !== join(gitDir, "worktrees") || worktreeListedAs(own) !== git) return alone;
        return { top: basename(gitDir) === ".git" ? dirname(gitDir) : gitDir, checkout: at, gitDir };
      }
      if (dirname(at) === at) return undefined;
    }
  } catch {
    return undefined;
  }
}

export function listedWorktrees(gitDir: string): readonly { readonly path: string; readonly stands: () => boolean }[] {
  const kept = join(gitDir, "worktrees");
  let names: readonly string[];
  try { names = readdirSync(kept); } catch { return []; }
  return names.flatMap((name) => {
    try {
      const git = worktreeListedAs(join(kept, name));
      return [{ path: dirname(git), stands: () => { try { return gitDirNamed(git) === join(kept, name); } catch { return false; } } }];
    } catch {
      return [];
    }
  });
}

const worktreeListedAs = (entry: string): string => resolve(entry, smallText(join(entry, "gitdir")));

function gitDirNamed(git: string): string | undefined {
  const named = /^gitdir: (.+)$/m.exec(smallText(git))?.[1];
  return named === undefined ? undefined : resolve(dirname(git), named);
}

function smallText(path: string): string {
  const st = statSync(path);
  if (!st.isFile() || st.size > 4_096) throw new Error(`${path}: not a small file`);
  return readFileSync(path, "utf8").trim();
}

const MAX_FOLDERS_READ = 500;

export function holdsFolderNamed(root: string, name: string): boolean {
  let left = MAX_FOLDERS_READ;
  const begins = (so: string): boolean => (so.length >= PROJECT_NAME_MAX ? name.startsWith(so.slice(0, PROJECT_NAME_MAX)) : name === so || name.startsWith(`${so}-`));
  const search = (form: (text: string) => string): boolean => {
    const dashed = (text: string): string => form(text).replace(/[^A-Za-z0-9]/g, "-");
    const at = (dir: string, so: string): boolean => {
      if (claudeProjectSlugs(dir).includes(name)) return true;
      if (--left < 0) return false;
      try {
        return readdirSync(dir, { withFileTypes: true }).some((e) => {
          const next = `${so}-${dashed(e.name)}`;
          return begins(next) && e.isDirectory() && at(join(dir, e.name), next);
        });
      } catch {
        return false;
      }
    };
    const so = root === sep ? "" : dashed(root);
    return begins(so) && at(root, so);
  };
  return search((text) => text) || search((text) => text.normalize("NFC"));
}

function within(root: string, dir: string): boolean {
  const rest = relative(root, dir);
  return rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

export function hasOwnSetup(dir: string, files: readonly string[] = ["settings.local.json", "settings.json"]): boolean {
  return files.some((name) => {
    try {
      const file = join(dir, ".claude", name);
      const st = statSync(file);
      if (!st.isFile() || st.size > 4 * 1024 * 1024) return false;
      const { hooks } = JSON.parse(readFileSync(file, "utf8")) as { hooks?: Record<string, readonly { hooks?: readonly { command?: unknown }[] }[]> };
      return Object.values(hooks ?? {}).some((groups) =>
        groups.some((group) => (group.hooks ?? []).some(({ command }) => typeof command === "string" && parseShmHookCommand(command)?.project.normalize("NFC") === dir.normalize("NFC"))),
      );
    } catch {
      return false;
    }
  });
}

function sameFolder(a: string, b: string): boolean {
  if (a.normalize("NFC") === b.normalize("NFC")) return true;
  try {
    const [one, other] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })];
    return one.isDirectory() && one.dev === other.dev && one.ino === other.ino;
  } catch {
    return false;
  }
}

function asStored(dir: string): string {
  const at = resolve(dir);
  if (existsSync(at)) return at;
  const { root } = parse(at);
  return at.slice(root.length).split(sep).reduce((so, part) => [part, part.normalize("NFD")].map((name) => join(so, name)).find((path) => existsSync(path)) ?? join(so, part), root);
}

export function servesFolder(project: string, startedIn: string): boolean {
  if (!isAbsolute(startedIn)) return false;
  const at = asStored(startedIn);
  const r = repositoryOf(at);
  return r !== undefined && r.top !== r.gitDir && sameFolder(r.top, project) && !hasOwnSetup(at);
}

export function isPlaceOf(project: string, name: string, known: readonly string[]): boolean {
  for (const dir of known) {
    if (!isAbsolute(dir)) continue;
    for (let at = asStored(dir), up = ""; at !== up; up = at, at = dirname(at)) {
      if (!claudeProjectSlugs(at).includes(name)) continue;
      if (within(resolve(project).normalize("NFC"), at.normalize("NFC"))) return true;
      const [ours, theirs] = [repositoryOf(project), repositoryOf(at)];
      return ours !== undefined && theirs !== undefined && ours.checkout !== theirs.checkout && sameFolder(ours.gitDir, theirs.gitDir);
    }
  }
  return hasPlaceNamed(project, name);
}

function hasPlaceNamed(project: string, name: string): boolean {
  if (holdsFolderNamed(project, name)) return true;
  const repository = repositoryOf(project);
  if (repository === undefined) return false;
  const made = [repository.top, repository.checkout].flatMap((at) => claudeProjectSlugs(join(at, ".claude", "worktrees")));
  if (made.some((so) => name.startsWith(`${so}-`))) return true;
  return listedWorktrees(repository.gitDir).some((tree) => holdsFolderNamed(tree.path, name) && tree.stands());
}
