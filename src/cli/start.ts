import { inVain, saidLast, startService, type StartDeps } from "../host/start_service.js";
import { rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { homePaths, nodeVersionProblem, pathFact, printable, printableLine, shmHome } from "./home.js";
import type { CliIo } from "./shm.js";
import { probeService, type StatusEnv } from "./status.js";

export const COMES_UP_WITHIN_MS = 15_000;
const LOOK_MS = 250;

export type Began = { readonly kind: "up" | "starts" | "off" } | { readonly kind: "ended"; readonly says: string };

export interface WaitDeps extends StartDeps {
  readonly withinMs?: number;
  readonly onStart?: () => void;
}

export async function startAndWait(socket: string, { withinMs = COMES_UP_WITHIN_MS, onStart, ...deps }: WaitDeps = {}): Promise<Began> {
  const came = await startService(socket, true, { ...deps, byHand: true });
  if (came === "off") return { kind: "off" };
  onStart?.();
  for (const end = performance.now() + withinMs; ; await new Promise((done) => setTimeout(done, LOOK_MS))) {
    if ((await probeService(socket, 500)).answering) return { kind: "up" };
    if (inVain(socket, deps)) return { kind: "ended", says: saidLast(socket, deps) };
    if (performance.now() >= end) return { kind: "starts" };
  }
}

function unwritable(home: string): string | undefined {
  const file = join(home, `.try-${process.pid}`);
  try {
    writeFileSync(file, "x".repeat(4_096), { mode: 0o600 });
    return undefined;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code ?? "an error";
  } finally {
    rmSync(file, { force: true });
  }
}

export const START_USAGE = "usage: shm start   (starts SHM's service in the background, as a Claude Code session does, also after shm stop, and says whether it answers)";

export async function runStart(argv: readonly string[], ioIn: Pick<CliIo, "out" | "err">, env: Pick<StatusEnv, "nodeVersion" | "homeDir" | "xdgDataHome"> = { nodeVersion: process.versions.node, homeDir: homedir(), xdgDataHome: process.env["XDG_DATA_HOME"] }, deps: WaitDeps = {}): Promise<number> {
  const io = { out: (l: string): void => ioIn.out(printableLine(l)), err: (l: string): void => ioIn.err(printableLine(l)) };
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) return io.out(START_USAGE), 0;
  if (argv.length > 0) return io.err("shm start: takes no arguments"), io.err(START_USAGE), 2;
  const problem = nodeVersionProblem(env.nodeVersion);
  if (problem !== undefined) return io.err(`shm start: ${problem}`), 1;
  const { home, socket } = homePaths(shmHome(env)), its = printable(socket);
  if ((await probeService(socket)).answering) return io.out(`shm start: SHM's service already answers on ${its}`), 0;
  if (pathFact(home).kind !== "dir") return io.err(`shm start: SHM isn't set up in ${printable(home)}; run shm setup in your project`), 1;
  const came = await startAndWait(socket, { withinMs: 2 * COMES_UP_WITHIN_MS, onStart: () => io.out("shm start: starting; one moment"), ...deps });
  if (came.kind === "up") return io.out(`shm start: SHM's service answers on ${its}`), 0;
  if (came.kind === "starts") return io.out("shm start: still starting: a first start downloads the ranking models and can take some minutes; shm status says how far it is"), 0;
  const why = came.kind === "ended" ? undefined : unwritable(home);
  if (why !== undefined) return io.err(`shm start: SHM's home ${printable(home)} can't be written (${why}), so its service can't be started`), 1;
  return io.err(came.kind === "ended" ? `shm start: it was started and has ended.${came.says}` : "shm start: SHM doesn't start it by itself here (shm setup --no-autostart, a copy that isn't the published package, or a build server); run shm serve in a terminal"), 1;
}
