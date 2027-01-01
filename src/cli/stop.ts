import { request } from "node:http";
import { connect } from "node:net";
import { homedir } from "node:os";
import { saidNo, stoppedEarly } from "../host/start_service.js";
import { nodeVersionProblem, homePaths, pathFact, printable, printableLine, shmHome } from "./home.js";
import { probeService, type StatusEnv } from "./status.js";
import type { CliIo } from "./shm.js";

export const STOP_USAGE = "usage: shm stop   (ends SHM's service: your prompts go on without notes, and a prompt doesn't start it again; your next Claude Code session does, but not after shm setup --no-autostart, or shm serve)";

const ENDS_WITHIN_MS = 20_000, LOOK_MS = 100;

export type Ended = "ended" | "none" | "busy" | "unasked" | "runs on";

export async function endService(socket: string, again = false, withinMs = ENDS_WITHIN_MS): Promise<Ended> {
  const look = async (ms?: number): Promise<"answers" | "busy" | "none"> => {
    const there = await probeService(socket, ms);
    return there.answering ? "answers" : there.reason.startsWith("no answer") ? "busy" : "none";
  };
  const at = await look();
  if (at !== "answers") return at;
  const status = await new Promise<number>((done) => {
    const req = request({ method: "POST", path: again ? "/stop?again=1" : "/stop", headers: { host: "localhost", connection: "close", "content-length": 0 }, createConnection: () => connect({ path: socket }) }, (res) => {
      res.resume();
      res.on("close", () => done(res.statusCode ?? 0));
    });
    req.setTimeout(5_000, () => void req.destroy());
    req.on("error", () => done(0));
    req.end();
  });
  if (status === 404) return "unasked";
  for (const until = performance.now() + withinMs; performance.now() < until; ) {
    if ((await look(1_000)) === "none") return status === 0 ? "none" : "ended";
    await new Promise((r) => setTimeout(r, LOOK_MS));
  }
  return "runs on";
}

export async function runStop(argv: readonly string[], ioIn: Pick<CliIo, "out" | "err">, env: Pick<StatusEnv, "nodeVersion" | "homeDir" | "xdgDataHome"> = { nodeVersion: process.versions.node, homeDir: homedir(), xdgDataHome: process.env["XDG_DATA_HOME"] }): Promise<number> {
  const io = { out: (l: string): void => ioIn.out(printableLine(l)), err: (l: string): void => ioIn.err(printableLine(l)) };
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) return io.out(STOP_USAGE), 0;
  if (argv.length > 0) return io.err("shm stop: takes no arguments"), io.err(STOP_USAGE), 2;
  const problem = nodeVersionProblem(env.nodeVersion);
  if (problem !== undefined) return io.err(`shm stop: ${problem}`), 1;
  const paths = homePaths(shmHome(env)), its = printable(paths.socket), again = saidNo(paths.home) ? "shm serve starts it again" : "your next Claude Code session starts it again, or shm start";
  const came = await endService(paths.socket);
  if (came === "unasked") return io.err(`shm stop: the service on ${its} is of version 0.41.0 or older: press Ctrl-C in its terminal, or end it where your system starts it`), 1;
  if (came === "runs on") return io.err(`shm stop: the service on ${its} was asked to stop and still answers; try again in a moment`), 1;
  if (came === "none" || came === "busy") {
    let starting = false;
    if (pathFact(paths.home).kind === "dir") try { starting = stoppedEarly(paths.home); } catch { }
    if (came === "busy") return io.err(`shm stop: the service on ${its} is too busy to answer; it ends by itself within a minute (one of version 0.41.0 or older doesn't: press Ctrl-C in its terminal)`), 1;
    return io.out(starting ? `shm stop: SHM's service was still starting, and ends by itself; ${again}` : `shm stop: no service answers on ${its}`), 0;
  }
  return io.out(`shm stop: SHM's service has stopped; ${again}`), 0;
}
