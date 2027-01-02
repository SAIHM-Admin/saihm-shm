import type { HostHookArrival } from "./adapter.js";
import type { HostHookReply } from "./reply.js";
import type { HookHandler } from "./session_brief.js";

type Reply = HostHookReply<string>;

export interface BesideOptions {
  readonly withinMs: number;
  readonly when?: (payload: unknown, first: string | undefined) => boolean;
  readonly around?: (payload: unknown, first: string | undefined, ask: () => Promise<Reply | undefined>) => Promise<Reply | undefined>;
  readonly join: (payload: unknown, first: string, second: string) => string | undefined;
}

const MARGIN_MS = 100, LEAST_MS = 50;

export function oneBehindTheOther(first: HookHandler, second: HookHandler, o: BesideOptions): HookHandler {
  const made = new WeakMap<object, readonly (readonly [HookHandler, Reply])[]>();
  const tell = (how: "flushed" | "unflushed", of: readonly (readonly [HookHandler, Reply])[]): void => {
    for (const [route, reply] of of) {
      try { route[how]?.(reply); } catch { }
    }
  };
  const report = (how: "flushed" | "unflushed") => (reply: Reply): void => {
    const of = made.get(reply);
    made.delete(reply);
    if (of !== undefined) tell(how, of);
  };
  return {
    get deadlineMs(): number | undefined {
      return first.deadlineMs;
    },
    async handle(payload: unknown, arrival?: HostHookArrival): Promise<Reply | undefined> {
      const came = arrival?.arrivedAt ?? performance.now(), one = await first.handle(payload, arrival);
      const deadlineMs = first.deadlineMs, by = Math.min(arrival?.replyBy ?? Infinity, came + (deadlineMs !== undefined && deadlineMs > 0 ? deadlineMs : Infinity));
      const wait = Math.min(o.withinMs, by - performance.now() - MARGIN_MS);
      let two: Reply | undefined;
      if (wait >= LEAST_MS && o.when?.(payload, one?.hookSpecificOutput.additionalContext) !== false) {
        let timer: NodeJS.Timeout | undefined, late = false;
        const ask = (): Promise<Reply | undefined> => second.handle(payload, arrival);
        const its = (o.around?.(payload, one?.hookSpecificOutput.additionalContext, ask) ?? ask()).then((r) => {
          if (late && r !== undefined) tell("unflushed", [[second, r]]);
          return r;
        }, () => undefined);
        two = await Promise.race([its, new Promise<undefined>((go) => (timer = setTimeout(() => ((late = true), go(undefined)), wait)))]);
        clearTimeout(timer);
      }
      const both = one === undefined || two === undefined ? undefined : o.join(payload, one.hookSpecificOutput.additionalContext, two.hookSpecificOutput.additionalContext);
      if (one !== undefined && two !== undefined && both === undefined) {
        tell("unflushed", [[second, two]]);
        two = undefined;
      }
      const of = [...(one !== undefined ? [[first, one] as const] : []), ...(two !== undefined ? [[second, two] as const] : [])];
      if (of.length === 0) return undefined;
      const reply = one === undefined || both === undefined ? { ...of[0]![1] } : { ...one, hookSpecificOutput: { ...one.hookSpecificOutput, additionalContext: both } };
      if (arrival?.reportsFlush === true) made.set(reply, of);
      return reply;
    },
    flushed: report("flushed"),
    unflushed: report("unflushed"),
  };
}
