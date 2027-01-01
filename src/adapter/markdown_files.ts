import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";

const EXTENSIONS: readonly string[] = [".md"];
const MAX_FILE_BYTES = 1_048_576;

export function posInt(v: number | undefined, dflt: number): number {
  return Number.isFinite(v) && (v as number) >= 1 ? Math.floor(v as number) : dflt;
}

export interface MarkdownSelection {
  readonly extensions: readonly string[];
  readonly exclude: ReadonlySet<string>;
  readonly maxFileBytes: number;
}

export function markdownSelection(opts: { readonly extensions?: readonly string[]; readonly exclude?: readonly string[]; readonly maxFileBytes?: number } = {}): MarkdownSelection {
  return {
    extensions: (opts.extensions ?? EXTENSIONS).map((e) => e.toLowerCase()),
    exclude: new Set(opts.exclude ?? []),
    maxFileBytes: posInt(opts.maxFileBytes, MAX_FILE_BYTES),
  };
}

export function selectsEntry(sel: MarkdownSelection, entry: { readonly name: string; isFile(): boolean }): boolean {
  return entry.isFile() && sel.extensions.includes(extname(entry.name).toLowerCase()) && !sel.exclude.has(entry.name);
}

export function selectsSize(sel: MarkdownSelection, size: number): boolean {
  return size <= sel.maxFileBytes;
}

export interface SelectedFileMeta {
  readonly name: string;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly ino: bigint;
}

export function freshnessOf(files: readonly SelectedFileMeta[]): string {
  const h = createHash("sha256");
  for (const f of [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    h.update(`${f.name}\u0000${f.size}\u0000${f.mtimeNs}\u0000${f.ctimeNs}\u0000${f.ino}\n`, "utf8");
  }
  return h.digest("hex");
}

export function selectedFileMeta(dir: string, sel: MarkdownSelection): SelectedFileMeta[] {
  const out: SelectedFileMeta[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!selectsEntry(sel, entry)) continue;
    const st = lstatSync(join(dir, entry.name), { bigint: true, throwIfNoEntry: false });
    if (st === undefined || !st.isFile() || !selectsSize(sel, Number(st.size))) continue;
    out.push({ name: entry.name, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs, ino: st.ino });
  }
  return out;
}
