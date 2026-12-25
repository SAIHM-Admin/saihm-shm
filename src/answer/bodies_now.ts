import type { RecalledBody } from "../saihm_client/types.js";
import type { BodySource } from "./types.js";

export type BodyNow = (cellId: string) => Promise<RecalledBody | undefined>;

export async function readNow(cellIds: readonly string[], bodyNow: BodyNow): Promise<{ readonly now: ReadonlyMap<string, RecalledBody>; readonly unread: ReadonlySet<string> }> {
  const now = new Map<string, RecalledBody>();
  const unread = new Set<string>();
  await Promise.all([...new Set(cellIds)].map(async (id) => {
    try {
      const body = await bodyNow(id);
      if (body && body.plaintext.trim() !== "") now.set(id, body);
    } catch {
      unread.add(id);
    }
  }));
  return { now, unread };
}

export function bodiesNow(own: BodySource, bodyNow: BodyNow): BodySource {
  return {
    async fetchByIds(cellIds, hint) {
      const { now, unread } = await readNow(cellIds, bodyNow);
      if (unread.size === 0) return [...now.values()];
      const kept = own.fetchByIds([...unread], hint);
      return [...now.values(), ...(now.size === 0 ? await kept : await kept.catch(() => []))];
    },
  };
}
