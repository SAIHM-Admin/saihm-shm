import { parseArgs } from "node:util";
import type { HostHookClientOptions, HostHookTarget } from "../host/client.js";

export function parseHookArgs(argv: readonly string[]): Omit<HostHookClientOptions, "input" | "output"> | undefined {
  let values: { port?: string; socket?: string; "off-file"?: string; "timeout-ms"?: string; path?: string; "project-dir"?: string; "say-when-down"?: boolean };
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        port: { type: "string" },
        socket: { type: "string" },
        "off-file": { type: "string" },
        "timeout-ms": { type: "string" },
        path: { type: "string" },
        "project-dir": { type: "string" },
        "say-when-down": { type: "boolean" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    return undefined;
  }
  if ((values.socket === undefined) === (values.port === undefined)) return undefined;
  if (values["project-dir"] === undefined || values["project-dir"] === "") return undefined;
  const target: HostHookTarget = values.socket !== undefined ? { socketPath: values.socket } : { port: Number(values.port) };
  return {
    target,
    projectDir: values["project-dir"],
    places: () => import("./places.js"),
    ...(values["off-file"] !== undefined ? { offFile: values["off-file"] } : {}),
    ...(values["timeout-ms"] !== undefined ? { timeoutMs: Number(values["timeout-ms"]) } : {}),
    ...(values.path !== undefined ? { path: values.path } : {}),
    ...(values["say-when-down"] === true ? { whenDown: async () => (await import("../host/down_notice.js")).downNotice(values.socket) } : {}),
    start: async (fresh) => (await import("../host/start_service.js")).startAndSay(values.socket, fresh),
    brief: async (began) => (await import("../host/corrections.js")).briefFor(values.socket, began),
  };
}

export async function runHook(argv: readonly string[]): Promise<void> {
  try {
    const opts = parseHookArgs(argv);
    if (opts === undefined) return;
    const { runHostHook } = await import("../host/client.js");
    await runHostHook({ ...opts, input: process.stdin, output: process.stdout });
  } catch {
  } finally {
    process.stdin.destroy();
  }
}
