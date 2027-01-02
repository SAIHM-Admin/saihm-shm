#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import type { OutputLoss } from "./serve.js";

export const USAGE = [
  "usage: shm <command> [options]",
  "",
  "commands:",
  "  setup    create SHM's home, store key and config, and add SHM's Claude Code hook entries to a project",
  "  status   show the Node version, SHM's home, whether the store key is present, and whether the service answers",
  "  serve    run the resident service on the unix socket in SHM's home",
  "  start    start the service in the background now, as a session does",
  "  stop     end the service, also one that SHM started by itself",
  "  hook     the hook client a coding host runs (reads the hook input on stdin)",
  "  recall   recall by meaning, from the local service",
  "  recipe   say by which recipe the notes are found, or switch to another: fast-and-lean, deep-recall and more",
  "  report   name the notes that are no longer shown, because a memory that they were made from has been erased",
  "  mcp      an MCP stdio server with one tool: recall by meaning",
  "  version  print SHM's version (also: shm --version)",
  "",
  "run `shm <command> --help` for a command's options",
].join("\n");

export const MCP_USAGE = "usage: shm mcp   (an MCP stdio server with one tool, recall by meaning; a host starts it)";

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
  confirm?: (question: string) => Promise<boolean>;
  readonly outputGone?: Promise<OutputLoss>;
}

export interface WatchedStream {
  readonly name: OutputLoss["stream"];
  readonly stream: NodeJS.EventEmitter;
}

export function watchOutput(streams: readonly WatchedStream[]): Promise<OutputLoss> {
  return new Promise<OutputLoss>((resolve) => {
    for (const { name, stream } of streams) {
      stream.on("error", (e: unknown) => {
        const code = (e as NodeJS.ErrnoException | undefined)?.code;
        if (code === "EPIPE") resolve({ stream: name, code });
      });
    }
  });
}

let processOutput: Promise<OutputLoss> | undefined;

export function watchProcessOutput(): Promise<OutputLoss> {
  processOutput ??= watchOutput([{ name: "stdout", stream: process.stdout }, { name: "stderr", stream: process.stderr }]);
  return processOutput;
}

export const ASK_AGAIN_MAX = 5;
export const PASTED_WITHIN_MS = 50;

export async function askYesNo(question: string, input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Promise<boolean> {
  const rl = createInterface({ input, output });
  const early: string[] = [];
  rl.on("line", (line) => void early.push(line));
  let ended = false;
  const end = new Promise<undefined>((resolve) => {
    rl.once("close", () => {
      ended = true;
      setImmediate(resolve, undefined);
    });
  });
  let pasted = false;
  const next = async (): Promise<string | undefined> => {
    pasted = early.length > 0;
    if (pasted) return early.shift();
    if (ended) return undefined;
    const t0 = performance.now();
    const line = await Promise.race([rl.question(question), end]);
    pasted = performance.now() - t0 < PASTED_WITHIN_MS;
    return line;
  };
  try {
    for (let asked = 0; asked <= ASK_AGAIN_MAX; asked += 1) {
      if (asked > 0) output.write("Please answer y or n.\n");
      const answer = (await next())?.trim();
      if (answer === undefined || /^no?$/i.test(answer) || (answer === "" && !pasted)) return false;
      if (/^y(es)?$/i.test(answer)) return true;
    }
    return false;
  } catch (e) {
    if ((e as { readonly code?: unknown }).code !== "ABORT_ERR") throw e;
    output.write("\n");
    return false;
  } finally {
    rl.close();
  }
}

export function processIo(): CliIo {
  const io: CliIo = {
    out: (line) => void process.stdout.write(`${line}\n`),
    err: (line) => void process.stderr.write(`${line}\n`),
    outputGone: watchProcessOutput(),
  };
  if (process.stdin.isTTY === true && process.stdout.isTTY === true) {
    return { ...io, confirm: (question) => askYesNo(question, process.stdin, process.stdout) };
  }
  return io;
}

export async function main(argv: readonly string[], io: CliIo = processIo()): Promise<number | undefined> {
  const [command, ...rest] = argv;
  switch (command) {
    case "setup":
      return (await import("./setup.js")).runSetup(rest, io);
    case "status":
      return (await import("./status.js")).runStatus(rest, io);
    case "serve":
      return (await import("./serve.js")).runServe(rest, io, io.outputGone !== undefined ? { outputGone: io.outputGone } : {});
    case "start":
      return (await import("./start.js")).runStart(rest, io);
    case "stop":
      return (await import("./stop.js")).runStop(rest, io);
    case "hook":
      await (await import("./hook.js")).runHook(rest);
      return 0;
    case "recall": {
      const code: unknown = await (await import("./recall.js")).runRecall([...rest], { start: async (socket, deps) => (await import("./start.js")).startAndWait(socket, { ...deps, withinMs: 30_000 }) });
      return typeof code === "number" ? code : undefined;
    }
    case "recipe":
      return (await import("./recipe.js")).runRecipe([...rest], { start: async (socket, deps) => (await import("./start.js")).startAndWait(socket, { ...deps, withinMs: 30_000 }) });
    case "report":
      return (await import("./report.js")).runReport(rest);
    case "mcp": {
      if (rest.length === 1 && (rest[0] === "--help" || rest[0] === "-h")) {
        io.out(MCP_USAGE);
        return 0;
      }
      if (rest.length > 0) {
        io.err("shm mcp: takes no arguments");
        io.err(MCP_USAGE);
        return 2;
      }
      const code: unknown = await (await import("./mcp.js")).runMcp({ start: async (socket, fresh) => ["started", "starting"].includes(await (await import("../host/start_service.js")).startService(socket, fresh)) });
      return typeof code === "number" ? code : undefined;
    }
    case "version":
    case "--version": {
      const { packageRoot, packageVersion } = await import("./home.js");
      io.out(`shm ${packageVersion(packageRoot())}`);
      return 0;
    }
    case "help":
    case "--help":
    case "-h":
      io.out(USAGE);
      return 0;
    case undefined:
      io.err(USAGE);
      return 2;
    default:
      io.err(`shm: unknown command ${JSON.stringify(command)}`);
      io.err(USAGE);
      return 2;
  }
}

export function exitWhenFlushed(
  streams: readonly NodeJS.WritableStream[] = [process.stdout, process.stderr],
  exit: () => void = () => process.exit(),
): void {
  let waiting = streams.length;
  if (waiting === 0) {
    exit();
    return;
  }
  for (const s of streams) {
    s.write("", () => {
      waiting -= 1;
      if (waiting === 0) exit();
    });
  }
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  const hook = process.argv[2] === "hook";
  const serve = process.argv[2] === "serve";
  main(process.argv.slice(2)).then(
    (code) => {
      if (hook) process.exitCode = 0;
      else if (code !== undefined) process.exitCode = code;
      if (serve) exitWhenFlushed();
    },
    (e: unknown) => {
      if (hook) {
        process.exitCode = 0;
        return;
      }
      process.stderr.write(`shm: ${(e as Error)?.message ?? String(e)}\n`);
      process.exitCode = 1;
      if (serve) exitWhenFlushed();
    },
  );
}
