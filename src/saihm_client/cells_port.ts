import { hourlyEpoch } from "../adapter/epoch.js";
import { isDerivedLabel } from "../derived/codec.js";
import { storedText } from "../retrieval/inside.js";
import { listsFirstLines } from "./mcp_client.js";
import { SaihmTransportError, type FirstLineRow, type FirstLinesPage, type IndexEntry, type ListingPage, type OwnCellRead, type RecalledBody, type SaihmReadPort, type StoredText } from "./types.js";

export interface CellsClient {
  status(): Promise<Readonly<Record<string, unknown>>>;
  firstLinesPage(after?: string, opts?: { readonly signal?: AbortSignal }): Promise<FirstLinesPage>;
  listVersionsPage?(after?: string, opts?: { readonly signal?: AbortSignal }): Promise<ListingPage>;
  recallOwn(cellId: string): Promise<{ readonly found: OwnCellRead | null }>;
}

export interface KnownErased {
  holds(cellId: string): boolean;
  readonly failed?: string | undefined;
  readonly count?: number;
}

export type Wants = (firstLine: string, cut: boolean) => boolean | undefined;

export interface SaihmCellsPortOptions {
  readonly erasedOf: (agentIdHash: string) => KnownErased;
  readonly wants?: Wants;
  readonly onList?: (ids: ReadonlySet<string>, agentIdHash: string, asOf?: string) => void;
  readonly goodForMs?: number;
  readonly now?: () => number;
}

export interface CellsState {
  readonly lookedAt?: number;
  readonly failed?: string;
  readonly shown: number;
  readonly unread: number;
  readonly notHeld: number;
  readonly unwanted: number;
  readonly waiting?: number;
}

interface Listed {
  readonly rows: ReadonlyMap<string, FirstLineRow>;
  readonly whole: boolean;
  readonly asOf: string | undefined;
  readonly every: boolean;
}

interface Held {
  readonly seq: string | null;
  readonly entry: IndexEntry;
  wanted: boolean | undefined;
  text?: { readonly body: RecalledBody; readonly stored: StoredText };
}

export const CELLS_TIER = "saihm";
export const CELLS_GOOD_FOR_MS = 24 * 3_600_000;
export const TEXT_PAUSE_MS = 20;
const MOST_FAILURES = 3, AFTER_FAILURES_MS = 30_000;
const JUST_LISTED_MS = 2 * 60_000;
const CUT_AT = 120;
const isCut = (line: string): boolean => [...line.replace(/…$/, "")].length >= CUT_AT;
const firstLineOf = (text: string): string => text.trimStart().split(/[\r\n\u2028\u2029\u0085\v\f\x1c-\x1e]/, 1)[0]!.trim();
const heldBy = ({ total, notLoaded }: FirstLinesPage): number | undefined => (total === undefined || notLoaded === undefined ? undefined : total - notLoaded);
const heldIn = (rows: ReadonlyMap<string, FirstLineRow>): number => [...rows.values()].filter(({ copy }) => copy === undefined).length;
const READS_A_LIST = 10;
export const MOST_TEXTS = 300;
const SLOWLY = 50;
export const MOST_PAGES = 20_000;
const A_DAY = /(?<!\d)(20\d\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?!\d)/;

export const earlier = (a: string | undefined, b: string | undefined): string | undefined => (a === undefined || (b !== undefined && Date.parse(b) < Date.parse(a)) ? b : a);

export class SaihmCellsPort implements SaihmReadPort {
  readonly tenantId = "local";
  private identity: string | undefined;
  private erased: KnownErased | undefined;
  private held: ReadonlyMap<string, Held> = new Map();
  private version = 0;
  private looking: Promise<void> | undefined;
  private reading: Promise<void> | undefined;
  private client: CellsClient | undefined;
  private last: { readonly lookedAt?: number; readonly failed?: string; readonly notHeld: number; readonly unwanted: number } = { notHeld: 0, unwanted: 0 };
  private rows: ReadonlyMap<string, FirstLineRow> = new Map();
  private thoroughAt = -Infinity;
  private listedAt = -Infinity;
  private readsSince = 0;
  private unlisted = 0;
  private lastOff = 0;
  private listing: Promise<unknown> | undefined;
  private wants: Wants | undefined;
  private failures = 0;
  private failedAt = -Infinity;
  private readonly coming = new Map<string, Promise<RecalledBody | undefined>>();
  private readonly goodForMs: number;
  private readonly now: () => number;

  constructor(private readonly o: SaihmCellsPortOptions) {
    this.wants = o.wants;
    this.goodForMs = o.goodForMs ?? CELLS_GOOD_FOR_MS;
    this.now = o.now ?? Date.now;
  }

  get agentIdHash(): string | undefined {
    return this.identity;
  }

  get state(): CellsState {
    let shown = 0, unread = 0, waiting = 0, unwanted = this.last.unwanted;
    for (const [, h] of this.known()) {
      if (h.wanted === true) shown++;
      if (h.wanted === true && h.text === undefined) unread++;
      if (h.wanted === false) unwanted++;
      if (h.wanted === undefined) waiting++;
    }
    return { ...this.last, shown, unread, unwanted, ...(waiting > 0 ? { waiting } : {}) };
  }

  choose(wants: Wants | undefined): void {
    this.wants = wants;
    this.thoroughAt = -Infinity;
    for (const h of this.held.values()) h.wanted = this.verdict(h);
    this.version++;
  }
  private verdict({ entry, text }: Pick<Held, "entry" | "text">): boolean | undefined {
    return this.wants === undefined ? true : text !== undefined ? this.wants(firstLineOf(text.body.plaintext), false) : this.wants(entry.label, isCut(entry.label));
  }

  look(client: CellsClient, o: { readonly signal?: AbortSignal } = {}): Promise<void> {
    this.looking ??= this.goThrough(client, o.signal)
      .catch((e: unknown) => void (this.last = { ...this.last, failed: saidOf(e) }))
      .finally(() => (this.looking = undefined));
    return this.looking;
  }

  private async goThrough(client: CellsClient, signal: AbortSignal | undefined): Promise<void> {
    const status = await client.status(), its = status["agentIdHash"];
    if (typeof its !== "string" || !/^[0-9a-f]{64}$/.test(its)) throw new SaihmTransportError("SAIHM's status names no identity");
    if (this.client !== client) this.listedAt = -Infinity;
    this.client = client;
    if (its !== this.identity) {
      this.identity = its;
      this.erased = this.o.erasedOf(its);
      this.held = new Map();
      this.last = { notHeld: 0, unwanted: 0 };
    }
    if (!listsFirstLines(status)) throw new SaihmTransportError("this SAIHM client is older than 0.18.0 and has no free list of the memories");
    const { rows, whole, asOf, every } = (await this.sinceLast(client, signal)) ?? (await this.everyPage(client, signal));
    const at = this.now(), since = this.last.lookedAt === undefined ? 0 : hourlyEpoch(at), next = new Map<string, Held>(), wants = this.wants;
    let notHeld = 0, unwanted = 0, same = this.last.lookedAt !== undefined;
    for (const row of [...rows.values()].sort((a, b) => (a.cellId < b.cellId ? -1 : 1))) {
      const { cellId, seq, firstLine, copy } = row, asBefore = this.rows.get(cellId) === row;
      if (firstLine !== undefined && (isDerivedLabel(firstLine) || wants?.(firstLine, isCut(firstLine)) === false)) unwanted++;
      else if (firstLine === undefined || copy !== undefined) notHeld++;
      else {
        const before = this.held.get(cellId), known = before !== undefined && (seq === null ? before.seq : (before.text?.body.seq ?? before.seq)) === seq;
        const entry = before !== undefined && before.entry.label === firstLine ? before.entry : { cellId, label: firstLine, epoch: this.writtenAt(firstLine) ?? before?.entry.epoch ?? since, byteSize: Buffer.byteLength(firstLine, "utf8"), tier: CELLS_TIER, forgotten: false };
        if (!known || entry !== before.entry) same = false;
        next.set(cellId, known && (seq !== null || asBefore) ? (entry === before.entry ? before : { ...before, entry }) : { seq, entry, wanted: this.verdict({ entry }) });
      }
    }
    if (!same) this.version++;
    this.held = next;
    this.last = { lookedAt: at, notHeld, unwanted };
    if (wants !== this.wants) this.choose(this.wants);
    else if (every) this.thoroughAt = at;
    this.rows = rows;
    if (whole) this.o.onList?.(new Set(rows.keys()), its, asOf);
  }

  private async page(client: CellsClient, after: string | undefined, signal: AbortSignal | undefined): Promise<FirstLinesPage> {
    const page = await client.firstLinesPage(after, signal !== undefined ? { signal } : undefined);
    this.readsSince = 0;
    this.listedAt = this.now();
    return page;
  }
  private async everyPage(client: CellsClient, signal: AbortSignal | undefined): Promise<Listed> {
    const rows = new Map<string, FirstLineRow>();
    let whole = true, asOf: string | undefined, pages = 0;
    for (let after: string | undefined; ; ) {
      signal?.throwIfAborted();
      const page = await this.page(client, after, signal);
      for (const row of page.rows) rows.set(row.cellId, row);
      whole &&= !(page.needNewer! > 0);
      asOf = earlier(asOf, page.asOf);
      if (page.next === null) {
        const off = (heldBy(page) ?? 0) - heldIn(rows);
        this.unlisted = off === this.lastOff ? off : 0;
        this.lastOff = off;
        break;
      }
      if (++pages >= MOST_PAGES) throw new SaihmTransportError("SAIHM's list of the memories doesn't end");
      after = page.next;
    }
    return { rows, whole, asOf, every: true };
  }
  private async sinceLast(client: CellsClient, signal: AbortSignal | undefined): Promise<Listed | undefined> {
    if (client.listVersionsPage === undefined || this.last.lookedAt === undefined || this.rows.size === 0 || this.now() - this.thoroughAt > this.goodForMs) return undefined;
    const versions = new Map<string, string | null>();
    let asOf: string | undefined, whole = true;
    for (let after: string | undefined, pages = 0; ; ) {
      signal?.throwIfAborted();
      const page = await client.listVersionsPage(after, signal !== undefined ? { signal } : undefined);
      whole &&= !(page.needNewer! > 0);
      for (const { cellId, seq } of page.cells) versions.set(cellId, seq);
      asOf = earlier(asOf, page.asOf);
      if (page.next === null) break;
      if (++pages >= MOST_PAGES) throw new SaihmTransportError("SAIHM's list of the memories doesn't end");
      after = page.next;
    }
    const isOther = (id: string, seq: string | null): boolean => !this.rows.has(id) || (seq !== null && this.rows.get(id)!.seq !== seq);
    const other = new Set([...versions].filter(([id, seq]) => isOther(id, seq)).map(([id]) => id)), rows = new Map<string, FirstLineRow>();
    let page: FirstLinesPage | undefined;
    if (other.size > 0 || this.last.notHeld > 0 || [...versions.values()].includes(null)) {
      page = await this.page(client, undefined, signal);
      for (const row of page.rows) if (other.delete(row.cellId) || (row.copy === undefined && this.rows.has(row.cellId) && (this.rows.get(row.cellId)!.copy !== undefined || this.rows.get(row.cellId)!.seq !== row.seq))) rows.set(row.cellId, row);
      for (const id of other) rows.set(id, { cellId: id, seq: versions.get(id) ?? null, copy: "none" });
    }
    for (const [id, row] of this.rows) if (!rows.has(id) && versions.has(id)) rows.set(id, row);
    if (page !== undefined && heldBy(page) !== heldIn(rows) + this.unlisted) return undefined;
    return { rows, whole, asOf, every: false };
  }

  private writtenAt(firstLine: string): number | undefined {
    const day = A_DAY.exec(firstLine), at = day === null ? NaN : Date.parse(`${day[0]}T12:00:00Z`);
    return at <= this.now() + 24 * 3_600_000 ? hourlyEpoch(at) : undefined;
  }

  readTexts(o: { readonly signal?: AbortSignal; readonly pauseMs?: number } = {}): Promise<void> {
    this.reading ??= this.readOn(o.signal, o.pauseMs ?? TEXT_PAUSE_MS).finally(() => (this.reading = undefined));
    return this.reading;
  }

  private async readOn(signal: AbortSignal | undefined, pauseMs: number): Promise<void> {
    const failed = new Set<string>();
    for (let inARow = 0; inARow < MOST_FAILURES && signal?.aborted !== true; ) {
      const all = new Map(this.known()), inOrder = [...new Set([...this.rows.keys(), ...all.keys()])].map((id) => [id, all.get(id)] as const).filter((its): its is [string, Held] => its[1] !== undefined && !failed.has(its[0]));
      const wanted = inOrder.filter(([, h]) => h.wanted !== false), soon = wanted.slice(0, MOST_TEXTS).find(([, h]) => h.text === undefined), next = soon ?? wanted.find(([, h]) => h.wanted === undefined);
      if (next === undefined) return;
      try {
        await this.read(next[0], next[1]);
        inARow = 0;
      } catch {
        failed.add(next[0]);
        inARow++;
      }
      if (pauseMs > 0) await new Promise((go) => setTimeout(go, soon === undefined ? pauseMs * SLOWLY : pauseMs).unref());
    }
  }

  private read(cellId: string, h: Held): Promise<RecalledBody | undefined> {
    const key = `${cellId} ${h.seq}`, its = this.coming.get(key) ?? this.readNow(cellId, h).finally(() => this.coming.delete(key));
    this.coming.set(key, its);
    return its;
  }
  private async readNow(cellId: string, h: Held): Promise<RecalledBody | undefined> {
    const who = this.identity, { found } = await this.listFirst().then(() => this.client!.recallOwn(cellId)).then((its) => {
      this.failures = 0;
      return its;
    }, (e: unknown) => {
      this.failures++;
      this.failedAt = this.now();
      throw e;
    });
    const now = this.held.get(cellId);
    if (now !== undefined && now !== h && now.seq === h.seq) h = now;
    if (found === null || who !== this.identity) return void this.drop(cellId, h);
    const { seq, commitment, plaintext } = found;
    const text = { body: { cellId, plaintext, epoch: h.entry.epoch, tier: CELLS_TIER, seq, commitment }, stored: storedText(cellId, plaintext) }, before = h.wanted;
    h.wanted = this.verdict({ entry: h.entry, text });
    if (h.wanted !== before) this.version++;
    if (h.wanted !== true) return undefined;
    h.text = text;
    return text.body;
  }
  private async listFirst(): Promise<void> {
    if (this.readsSince >= READS_A_LIST || this.now() - this.listedAt > JUST_LISTED_MS) {
      await (this.listing ??= this.page(this.client!, undefined, undefined).then((page) => {
        if ((heldBy(page) ?? Infinity) >= heldIn(this.rows) + this.unlisted) return;
        this.thoroughAt = this.listedAt = -Infinity;
        throw new SaihmTransportError("this device holds fewer memories than at the last look");
      }).finally(() => (this.listing = undefined)));
    }
    this.readsSince++;
  }
  private drop(cellId: string, h: Held): void {
    if (this.held.get(cellId) === h) this.held = new Map([...this.held].filter(([id]) => id !== cellId));
  }

  private get open(): boolean {
    const { lookedAt } = this.last;
    return lookedAt !== undefined && this.now() - lookedAt <= this.goodForMs && (this.erased!.holds(""), this.erased!.failed === undefined);
  }
  private *known(): Iterable<[string, Held]> {
    if (!this.open) return;
    for (const its of this.held) if (!this.erased!.holds(its[0])) yield its;
  }
  private *shown(): Iterable<[string, Held]> {
    for (const its of this.known()) if (its[1].wanted === true) yield its;
  }
  private get(cellId: string): Held | undefined {
    const h = this.open && !this.erased!.holds(cellId) ? this.held.get(cellId) : undefined;
    return h?.wanted === true ? h : undefined;
  }

  readonly undated = (cellId: string): boolean => this.get(cellId)?.entry.epoch === 0;

  readonly holds = (cellId: string): boolean => this.get(cellId) !== undefined;

  freshness(): string {
    let n = 0;
    for (const _ of this.shown()) n++;
    return `${this.version}.${n}`;
  }

  async readIndex(): Promise<IndexEntry[]> {
    return Array.from(this.shown(), ([, h]) => h.entry);
  }

  *texts(): Iterable<StoredText> {
    for (const [, { text }] of this.shown()) if (text !== undefined) yield text.stored;
  }

  readonly bodyNow = async (cellId: string): Promise<RecalledBody | undefined> => {
    const h = this.get(cellId);
    if (h === undefined) return undefined;
    if (h.text === undefined && this.failures >= MOST_FAILURES && this.now() - this.failedAt < AFTER_FAILURES_MS) throw new SaihmTransportError("SAIHM doesn't give the texts now");
    if (h.text === undefined && this.now() - this.last.lookedAt! > JUST_LISTED_MS) throw new SaihmTransportError("the list is too old to read by");
    const body = h.text?.body ?? (await this.read(cellId, h));
    return this.holds(cellId) ? body : undefined;
  };

  async recallByQuery(query: string): Promise<RecalledBody[]> {
    const q = query.toLowerCase().trim();
    if (q === "") return [];
    const has = Array.from(this.shown()).filter(([, h]) => (h.text !== undefined ? h.text.stored.low!.includes(q) : h.entry.label.toLowerCase().includes(q))).slice(0, 200);
    return (await Promise.all(has.map(([id]) => this.bodyNow(id).catch(() => undefined)))).filter((b) => b !== undefined);
  }

  async recallOf(cellId: string): Promise<RecalledBody[]> {
    const body = await this.bodyNow(cellId);
    return body === undefined ? [] : [body];
  }
}

const saidOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 300);
