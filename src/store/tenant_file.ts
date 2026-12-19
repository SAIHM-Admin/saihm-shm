import { createHash } from "node:crypto";
import { link as fsLink, readdir as fsReaddir, unlink as fsUnlink } from "node:fs/promises";
import { basename, join } from "node:path";

const PLAIN = /^[a-z0-9_-]{1,64}$/;

export function isPlainTenantId(tenantId: string): boolean {
  return PLAIN.test(tenantId);
}

export function tenantFileTag(tenantId: string): string {
  return PLAIN.test(tenantId) ? tenantId : `~${createHash("sha256").update(tenantId, "utf8").digest("hex")}`;
}

export function tenantFilePath(dir: string, prefix: string, tenantId: string, suffix: string): string {
  return join(dir, `${prefix}${tenantFileTag(tenantId)}${suffix}`);
}

export function rawTenantNameSafe(tenantId: string): boolean {
  return tenantId !== "" && tenantId !== "." && tenantId !== ".." && !/[/\\\0]/.test(tenantId);
}

export type TenantFileMove =
  | "plain id: name unchanged"
  | "none under the raw name"
  | "moved from the raw name"
  | "the tagged file exists: the raw-name file left as it is"
  | "raw id unsafe as a file name: never followed"
  | `kept under the raw name: ${string}`
  | `not moved: ${string}`;

const NO_HARD_LINKS: ReadonlySet<string> = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);

export interface TenantFileOps {
  readdir(dir: string): Promise<string[]>;
  link(existing: string, created: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

const FS_OPS: TenantFileOps = { readdir: (d) => fsReaddir(d), link: (a, b) => fsLink(a, b), unlink: (p) => fsUnlink(p) };

export function tenantFileInUse(dir: string, prefix: string, tenantId: string, suffix: string, move: TenantFileMove): string {
  return move.startsWith("kept under the raw name: ") ? join(dir, `${prefix}${tenantId}${suffix}`) : tenantFilePath(dir, prefix, tenantId, suffix);
}

export async function moveRawTenantFile(dir: string, prefix: string, tenantId: string, suffix: string, ops: TenantFileOps = FS_OPS): Promise<TenantFileMove> {
  const { readdir, link, unlink } = ops;
  if (PLAIN.test(tenantId)) return "plain id: name unchanged";
  if (!rawTenantNameSafe(tenantId)) return "raw id unsafe as a file name: never followed";
  const rawName = `${prefix}${tenantId}${suffix}`;
  const tagged = tenantFilePath(dir, prefix, tenantId, suffix);
  const code = (e: unknown): string => (e as NodeJS.ErrnoException)?.code ?? "error";
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (e) {
    return code(e) === "ENOENT" ? "none under the raw name" : `not moved: ${code(e)}`;
  }
  if (!names.includes(rawName)) return "none under the raw name";
  try {
    await link(join(dir, rawName), tagged);
  } catch (e) {
    if (code(e) === "EEXIST") return "the tagged file exists: the raw-name file left as it is";
    if (code(e) === "ENOENT") return "none under the raw name";
    let now: string[];
    try {
      now = await readdir(dir);
    } catch (e2) {
      return `not moved: ${code(e)}, then ${code(e2)}`;
    }
    if (now.includes(basename(tagged))) return "the tagged file exists: the raw-name file left as it is";
    if (!now.includes(rawName)) return "none under the raw name";
    return `kept under the raw name: ${code(e)}, ${NO_HARD_LINKS.has(code(e)) ? "no hard links on this disk" : "the link to the tagged name failed"}`;
  }
  try {
    await unlink(join(dir, rawName));
  } catch {
  }
  return "moved from the raw name";
}
