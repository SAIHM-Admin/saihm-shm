import { Answering } from "./answering.js";
import { nothingInAPart, type IndexEntry, type RecalledBody, type RecallOptions, type SaihmReadPort, type RecallFailing, type StoredText } from "./types.js";
import type { LifecycleStamp, StampSource } from "../retrieval/thread_lifecycle.js";

export interface FederatedSource {
  readonly tag: string;
  readonly port: SaihmReadPort;
}

export interface FederatedReadPortOptions {
  readonly tenantId?: string;
  readonly separator?: string;
  readonly agentIdHash?: string;
}

export const DEFAULT_SEPARATOR = "::";

const SLOW_SOURCE_MS = 1_000;
const SLOW_SOURCE_PAUSE_MS = 5_000;

export class FederatedReadPort implements SaihmReadPort {
  readonly tenantId: string;
  readonly agentIdHash?: string | undefined;
  readonly identityNote: string;
  private readonly sources: readonly FederatedSource[];
  private readonly sep: string;
  get separator(): string {
    return this.sep;
  }
  get tags(): readonly string[] {
    return this.sources.map((s) => s.tag);
  }
  tagOf(port: unknown): string | undefined {
    return this.sources.find((s) => s.port === port)?.tag;
  }
  identityOf(tag: string): string | undefined {
    return this.sources.find((s) => s.tag === tag)?.port.agentIdHash;
  }
  readonly texts?: () => Iterable<StoredText>;
  private recallSourceFailures = 0;
  private readonly answering = new Map<string, Answering>();
  recallFailing(cellId: string): RecallFailing | undefined {
    for (const s of this.sources) {
      const p = `${s.tag}${this.sep}`;
      if (cellId.startsWith(p)) return this.answering.get(s.tag)!.failing ?? s.port.recallFailing?.(cellId.slice(p.length));
    }
    return undefined;
  }

  constructor(sources: readonly FederatedSource[], opts: FederatedReadPortOptions = {}) {
    if (sources.length === 0) throw new Error("FederatedReadPort needs >=1 source");
    this.sep = opts.separator ?? DEFAULT_SEPARATOR;
    if (this.sep.length === 0) throw new Error("FederatedReadPort separator must be non-empty");
    const seen = new Set<string>();
    for (const s of sources) {
      if (!s.tag) throw new Error("FederatedReadPort source tag must be non-empty");
      if (s.tag.includes(this.sep)) {
        throw new Error(`FederatedReadPort source tag "${s.tag}" must not contain the separator "${this.sep}"`);
      }
      if (seen.has(s.tag)) throw new Error(`FederatedReadPort duplicate source tag "${s.tag}"`);
      seen.add(s.tag);
      this.answering.set(s.tag, new Answering());
    }
    this.sources = [...sources];
    if (this.sources.some((s) => s.port.texts !== undefined)) this.texts = () => this.textsOfAll();
    this.tenantId = opts.tenantId ?? `federated(${this.sources.map((s) => s.tag).join("+")})`;
    if (opts.agentIdHash !== undefined) {
      if (!/^[0-9a-f]{64}$/.test(opts.agentIdHash)) throw new Error("FederatedReadPort agentIdHash must be a 64-hex agentIdHash");
      this.agentIdHash = opts.agentIdHash;
      this.identityNote = "identity given explicitly";
    } else {
      const carried = new Map<string, string[]>();
      for (const s of this.sources) if (s.port.agentIdHash !== undefined) carried.set(s.port.agentIdHash, [...(carried.get(s.port.agentIdHash) ?? []), s.tag]);
      if (carried.size === 1) {
        const [id, tags] = [...carried.entries()][0]!;
        this.agentIdHash = id;
        this.identityNote = `identity forwarded from source(s) ${tags.join(", ")}`;
      } else if (carried.size === 0) {
        this.identityNote = "no source carries an identity; pass agentIdHash to locate the erasure feed";
      } else {
        this.identityNote = `sources carry ${carried.size} distinct identities (${[...carried.values()].map((t) => t.join("+")).join(" vs ")}); none forwarded — pass agentIdHash explicitly`;
      }
    }
  }

  private *textsOfAll(): Iterable<StoredText> {
    for (const s of this.sources) for (const t of s.port.texts?.() ?? []) yield { ...t, cellId: this.prefix(s.tag, t.cellId) };
  }

  private prefix(tag: string, cellId: string): string {
    return `${tag}${this.sep}${cellId}`;
  }

  readsCurrentFor(cellId: string): boolean {
    for (const s of this.sources) {
      const p = `${s.tag}${this.sep}`;
      if (!cellId.startsWith(p)) continue;
      const inner = cellId.slice(p.length);
      return s.port.readsCurrentFor !== undefined ? s.port.readsCurrentFor(inner) : s.port.readsCurrent === true;
    }
    return false;
  }

  readonly stampOf = (cellId: string): LifecycleStamp => {
    for (const s of this.sources) {
      const p = this.prefix(s.tag, "");
      if (!cellId.startsWith(p)) continue;
      const src = s.port as Partial<StampSource>;
      if (typeof src.stamps !== "function") return {};
      return src.stamps().get(cellId.slice(p.length)) ?? {};
    }
    return {};
  };

  async readIndex(): Promise<IndexEntry[]> {
    const all: IndexEntry[] = [];
    for (const s of this.sources) {
      const entries = await s.port.readIndex();
      for (const e of entries) all.push({ ...e, cellId: this.prefix(s.tag, e.cellId) });
    }
    return all;
  }

  async recallByQuery(query: string, opts?: RecallOptions): Promise<RecalledBody[]> {
    const out: RecalledBody[] = [];
    for (const s of this.sources) out.push(...(await this.recallFrom(s, async (port) => {
      try {
        return await port.recallByQuery(query, opts);
      } catch (e) {
        if (port.recallOf === undefined) throw e;
        const none = nothingInAPart(e);
        this.recallSourceFailures++;
        return none;
      }
    })));
    return out;
  }

  async recallOf(cellId: string, query: string, opts?: RecallOptions): Promise<RecalledBody[]> {
    for (const s of this.sources) {
      const p = this.prefix(s.tag, "");
      if (cellId.startsWith(p)) return this.recallFrom(s, (port) => (port.recallOf !== undefined ? port.recallOf(cellId.slice(p.length), query, opts) : port.recallByQuery(query, opts)));
    }
    return [];
  }

  private async recallFrom(s: FederatedSource, recall: (port: SaihmReadPort) => Promise<RecalledBody[]>): Promise<RecalledBody[]> {
    const member = this.answering.get(s.tag)!;
    const was = member.failures;
    if (was !== undefined && was.ms >= SLOW_SOURCE_MS && performance.now() - was.at < SLOW_SOURCE_PAUSE_MS) {
      this.recallSourceFailures++;
      return [];
    }
    try {
      return (await member.recall(() => recall(s.port))).map((b) => ({ ...b, cellId: this.prefix(s.tag, b.cellId) }));
    } catch {
      this.recallSourceFailures++;
      return [];
    }
  }

  get stats(): { readonly recallSourceFailures: number } {
    return { recallSourceFailures: this.recallSourceFailures };
  }
}
