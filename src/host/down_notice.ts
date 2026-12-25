import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

const PUBLIC_NAME = "@saihm/shm";

export function startCommand(packageJson: URL = new URL("../../package.json", import.meta.url)): string {
  try {
    const p = JSON.parse(readFileSync(packageJson, "utf8")) as { readonly name?: unknown; readonly version?: unknown };
    if (p.name === PUBLIC_NAME && typeof p.version === "string" && /^\d+\.\d+\.\d+[0-9A-Za-z.+-]{0,32}$/.test(p.version)) return `npx -y ${PUBLIC_NAME}@${p.version} serve`;
  } catch {
  }
  return "shm serve";
}

export function homeBefore(socket: string | undefined, homeDir: string = homedir()): string {
  if (socket === undefined || basename(socket) !== "service.sock" || basename(dirname(socket)) !== "shm") return "";
  const data = dirname(dirname(socket));
  if (data === join(homeDir, ".local", "share")) return "";
  return `XDG_DATA_HOME=${/^[A-Za-z0-9_/.,:=@%+-]+$/.test(data) ? data : `'${data.replaceAll("'", `'"'"'`)}'`} `;
}

export function downNotice(socket?: string, command: string = homeBefore(socket) + startCommand()): string {
  return `SHM's service isn't answering, so your notes don't reach this session. If you just started it, it is ready once it prints "serving on". If not, start it in another terminal: ${command}`;
}
