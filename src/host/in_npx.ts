import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface NpxPlace {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

export function npxFolder(spec: string, { env = process.env, platform = process.platform }: NpxPlace = {}): string | undefined {
  const set = Object.entries(env).find(([name, value]) => /^npm_config_cache$/i.test(name) && value !== undefined && value !== "")?.[1], home = platform === "win32" ? env["LOCALAPPDATA"] : env["HOME"];
  const cache = set ?? (home === undefined || home === "" ? undefined : join(home, platform === "win32" ? "npm-cache" : ".npm"));
  return cache === undefined ? undefined : join(cache, "_npx", createHash("sha512").update(spec).digest("hex").slice(0, 16));
}

export function inNpx(spec: string, place?: NpxPlace): string | undefined {
  const at = spec.lastIndexOf("@"), name = spec.slice(0, at), version = spec.slice(at + 1), folder = at < 1 ? undefined : npxFolder(spec, place);
  if (folder === undefined) return undefined;
  const modules = join(folder, "node_modules");
  try {
    if (!existsSync(join(modules, ".package-lock.json"))) return undefined;
    const its = JSON.parse(readFileSync(join(modules, name, "package.json"), "utf8")) as { readonly version?: unknown; readonly bin?: unknown };
    const bins = typeof its.bin === "object" && its.bin !== null ? (its.bin as Readonly<Record<string, unknown>>) : { [name]: its.bin }, all = Object.values(bins);
    const bin = all.length === 1 ? all[0] : bins[name.slice(name.indexOf("/") + 1)];
    const file = its.version === version && typeof bin === "string" ? join(modules, name, bin) : undefined;
    return file !== undefined && existsSync(file) ? file : undefined;
  } catch {
    return undefined;
  }
}

export function halfInNpx(spec: string, place?: NpxPlace): string | undefined {
  const folder = npxFolder(spec, place), at = spec.lastIndexOf("@");
  return folder !== undefined && at > 0 && existsSync(join(folder, "node_modules", spec.slice(0, at), "package.json")) && !existsSync(join(folder, "node_modules", ".package-lock.json")) ? folder : undefined;
}
