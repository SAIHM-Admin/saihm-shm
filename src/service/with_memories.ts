import type { RecallHit, RecallResponse } from "./handlers.js";

export const MORE_MEMORIES = 2;

export function withMemories(notes: RecallResponse, memories: RecallResponse, o: { readonly k?: number; readonly undated?: (cellId: string) => boolean } = {}): RecallResponse {
  const own = (o.k === undefined ? memories.hits.slice(0, MORE_MEMORIES) : memories.hits).map((h): RecallHit => ({ ...h, saihm: true, ...(notes.asOfEpoch !== undefined && o.undated?.(h.cellId) === true ? { undated: true as const } : {}) }));
  const all: RecallHit[] = [];
  for (let i = 0, j = 0; i < notes.hits.length || j < own.length; ) {
    const a = notes.hits[i], b = own[j];
    const note = b === undefined || (a !== undefined && (a.score !== undefined && b.score !== undefined ? a.score >= b.score : i <= j));
    all.push(note ? a! : b);
    if (note) i++;
    else j++;
  }
  const hits = (o.k === undefined ? all : all.slice(0, o.k)).map((h, i) => ({ ...h, rank: i + 1 })), since = [...(notes.since ?? []), ...(memories.since ?? [])];
  return { ...notes, k: o.k ?? notes.k + own.length, ms: Math.max(notes.ms, memories.ms), hits, ...(since.length > 0 || notes.since !== undefined ? { since } : {}) };
}
