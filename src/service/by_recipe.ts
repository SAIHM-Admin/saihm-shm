import type { ServiceLevers } from "../levers/recipes.js";
import type { PathLevers } from "../tuning/lever_stack.js";
import type { StampLookup } from "../retrieval/thread_lifecycle.js";
import { threadJoin, threadKey } from "../retrieval/thread_lifecycle.js";
import { dayOf } from "../adapter/epoch.js";
import { listedUnder, parseFrontmatter } from "../adapter/frontmatter.js";
import type { MemorySession } from "../session/memory_session.js";
import type { FleetReport } from "../fleet/knowledge.js";

export function pathOf(l: ServiceLevers, channel: "recall" | "prompt"): PathLevers {
  return {
    ...(l.judge === false && channel === "recall" ? { rerank: false } : {}),
    ...(l.candidates === undefined ? {} : channel === "recall" ? { rerankK: l.candidates } : { poolAtMost: l.candidates }),
    ...(l.fullText === undefined ? {} : { everywhere: l.fullText }),
    ...(l.passages === undefined ? {} : { insidePool: l.passages }),
    ...(l.expand === undefined ? {} : { queryExpansion: l.expand, queryExpansionBeside: true }),
    ...(l.keywords === undefined ? {} : { rare: l.keywords === "rare" }),
  };
}

const FUSED = 60;
export function byBoth<T extends { readonly cellId: string }>(hits: readonly T[], passages: readonly { readonly cellId: string }[], hitsOf: (cellIds: ReadonlySet<string>) => readonly T[]): readonly T[] {
  const byId = new Map(hits.map((h) => [h.cellId, h])), texts = [...new Set(passages.map((p) => p.cellId))], points = new Map<string, number>();
  for (const h of hitsOf(new Set(texts.filter((id) => !byId.has(id))))) byId.set(h.cellId, h);
  for (const list of [texts.filter((id) => byId.has(id)), hits.map((h) => h.cellId)]) list.forEach((id, i) => points.set(id, (points.get(id) ?? 0) + 1 / (FUSED + i + 1)));
  return [...points].sort(([, a], [, b]) => b - a).map(([id]) => byId.get(id)!);
}

export const ofWorkstream = (thread: string | undefined, named: string): boolean => thread !== undefined && threadKey(thread) === threadKey(named);

const TOGETHER = 5;
export const together = <T extends { readonly cellId: string }>(hits: readonly T[], stampOf: StampLookup): readonly T[] => threadJoin(hits, stampOf, TOGETHER);

export function sharedOut(sizes: readonly number[], total: number, most: number): number[] {
  let left = total;
  return sizes.map((size, i) => {
    const its = Math.min(most, Math.max(LEAST_CHARS, Math.floor(left / (sizes.length - i))));
    left = Math.max(0, left - Math.min(size, its));
    return its;
  });
}
const LEAST_CHARS = 120;

const named = (text: string, key: string): readonly string[] => listedUnder(parseFrontmatter(text), key).filter((s) => s.length <= 200 && !/[\p{C}<>]/u.test(s)).slice(0, MOST_NAMED);
const MOST_NAMED = 20;

export function provenanceOf(text: string, epoch: number | undefined): { readonly changed?: string; readonly sources?: readonly string[] } {
  const sources = named(text, "sources");
  return { ...(epoch !== undefined && Number.isFinite(epoch) && epoch > 0 && epoch < 8.64e15 / 3_600_000 ? { changed: dayOf(epoch) } : {}), ...(sources.length > 0 ? { sources } : {}) };
}

export interface WorkstreamNow {
  readonly workstream: string;
  readonly notes: number;
  readonly status: string | null;
}
export function workstreamsOf(session: Pick<MemorySession, "threads" | "thread">, cellIds: readonly string[], stampOf: StampLookup): readonly WorkstreamNow[] {
  const its = [...new Set(cellIds.flatMap((id) => stampOf(id).thread ?? []))], all = its.length > 0 ? session.threads() : new Map<string, number>();
  return its.map((workstream) => ({ workstream, notes: all.get(workstream) ?? 0, status: session.thread(workstream).status ?? null }));
}

const LARGEST = 3;
export function mapLines(r: FleetReport, nowEpoch: number): readonly string[] {
  const { fleet: f, concentration: c } = r, days = (epoch: number): string => { const d = Math.max(0, Math.round((nowEpoch - epoch) / 24)); return d === 0 ? "today" : d === 1 ? "a day ago" : `${d} days ago`; }, n = (k: number, one: string, many = `${one}s`): string => `${k} ${k === 1 ? one : many}`;
  return [
    `${n(f.cells, "note")} in ${n(r.threads.length, "workstream")}, ${r.unthreaded} in none${f.newest !== undefined && f.oldest !== undefined ? `; the newest changed ${days(f.newest)}, the oldest ${days(f.oldest)}` : ""}`,
    ...(f.superseded + f.retired > 0 ? [`${n(f.superseded + f.retired, "note")} with another that took its place`] : []),
    ...(c.status !== "computed" ? [] : c.redundantCells === 0 ? ["no two notes are described nearly alike"] : [`${n(c.redundantCells, "note")} described nearly as another one: ${c.largest.slice(0, LARGEST).map((l) => l.cellIds.slice(0, 4).join(" = ")).join("; ")}`]),
  ];
}

export interface Pointed {
  readonly from: string;
  readonly to: string;
  readonly lines: readonly [number, number];
  readonly text: string;
}
export const MOST_FOLLOWED = 12, MOST_POINTED = 3;
const A_POINTER = /\[\[([^[\]|#\n]{1,200})(?:[|#][^[\]\n]{0,200})?\]\]|\]\(<?([^()<>\n]{1,300}?\.(?:md|markdown|mdx))(?:#[^()<>\n]*)?>?\)|(?<![\p{L}\p{N}_/.-])((?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.(?:md|markdown|mdx))(?![\p{L}\p{N}])/gu;
const AN_ID = /^[0-9a-f]{32,64}$|^office-msg-/;
export function pointersIn(text: string): readonly string[] {
  const all = [...text.matchAll(A_POINTER)].map((m) => m[1] ?? m[2] ?? m[3]!), plain = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };
  return [...new Set([...all, ...["sources", "mentions", "supersedes", "superseded_by"].flatMap((key) => named(text, key)).filter((s) => !AN_ID.test(s))].map((s) => plain(s).trim()).filter((s) => s !== ""))];
}
const PART_CHARS = 900, BEFORE_CHARS = 300;
export function partOf(text: string, passage?: string): Pick<Pointed, "lines" | "text"> {
  const begins = text.length - parseFrontmatter(text).body.length, at = passage === undefined ? -1 : text.indexOf(passage, 0), above = at < 0 ? "" : text.slice(Math.max(begins, at - BEFORE_CHARS), at);
  const heading = above.lastIndexOf("\n#") + 1, blank = above.lastIndexOf("\n\n"), from = at < 0 ? begins : at - above.length + (heading > 0 ? heading : blank < 0 ? 0 : blank + 2), most = Math.min(text.length, Math.max(from + PART_CHARS, at + (passage?.length ?? 0)));
  const end = most === text.length ? most : Math.max(text.lastIndexOf("\n", most), at + (passage?.length ?? 0), from + 1), lead = /^\s*/.exec(text.slice(from, end))![0].length, part = text.slice(from + lead, end).trimEnd();
  const line = (n: number): number => text.slice(0, n).split("\n").length;
  return { lines: [line(from + lead), line(from + lead + Math.max(0, part.length - 1))], text: part };
}
