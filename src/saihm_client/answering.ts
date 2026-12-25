import type { RecallFailing } from "./types.js";

export const LAST_ANSWER_AFTER_MS = 2_000;
const RECENT = 8;

const ASK_LOST_MS = 30_000;

export class Answering {
  private readonly asked = new Set<{ readonly at: number }>();
  private answeredAt = Number.NEGATIVE_INFINITY;
  private failed: RecallFailing | undefined;
  private readonly took: number[] = [];

  async recall<T>(call: () => Promise<T>): Promise<T> {
    const t0 = performance.now();
    try {
      const got = await this.wait(call);
      this.failed = undefined;
      this.took.push(performance.now() - t0);
      if (this.took.length > RECENT) this.took.shift();
      return got;
    } catch (e) {
      const at = performance.now();
      this.failed = { at, ms: at - t0, inARow: (this.failed?.inARow ?? 0) + 1 };
      throw e;
    }
  }

  async wait<T>(call: () => Promise<T>): Promise<T> {
    const one = { at: performance.now() };
    this.asked.add(one);
    try {
      const got = await call();
      this.answeredAt = performance.now();
      return got;
    } finally {
      this.asked.delete(one);
    }
  }

  get failures(): RecallFailing | undefined {
    return this.failed;
  }

  get failing(): RecallFailing | undefined {
    if (this.failed !== undefined) return this.failed;
    const now = performance.now();
    for (const one of this.asked) {
      if (now - one.at < ASK_LOST_MS) break;
      this.asked.delete(one);
    }
    const [oldest] = this.asked;
    const waited = oldest === undefined ? 0 : now - Math.max(oldest.at, this.answeredAt);
    return waited >= Math.min(ASK_LOST_MS / 2, Math.max(LAST_ANSWER_AFTER_MS, ...this.took.map((ms) => 2 * ms))) ? { at: now, ms: waited, inARow: 1, waiting: true } : undefined;
  }
}
