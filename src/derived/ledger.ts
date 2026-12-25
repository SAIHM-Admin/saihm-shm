import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, truncateSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { writeFileAtomic, writeFileAtomicSync } from "../store/atomic_write.js";
import { assertStateDir, ensureStateDir } from "../store/state_dir.js";
import { basename, dirname, join } from "node:path";
import type { EvidenceRef } from "../standing/standing_answers.js";
import type { DerivedKind, DerivedOwnership } from "./codec.js";

export interface MintedRecord {
  readonly cellId: string;
  readonly kind: DerivedKind;
  readonly sources: readonly EvidenceRef[];
  readonly derivedAtEpoch: number;
  readonly ownership: DerivedOwnership;
  readonly forgotten?: { readonly atEpoch: number; readonly because: string; readonly at?: string; readonly rule?: ForgottenByRule };
  readonly shareError?: string;
  readonly retires?: readonly string[];
  readonly threads?: readonly string[];
  readonly attestation?: DestructionAttestation;
  readonly erase?: DeveloperErase;
  readonly asked?: string;
  readonly judged?: LastAnswer;
}

export interface LastAnswer {
  readonly effect: "serve" | "hide";
  readonly at: string;
  readonly by?: readonly string[];
}

export interface DeveloperErase {
  readonly because: string;
  readonly at: string;
}

export interface DestructionAttestation {
  readonly state: "pending" | "attested" | "not-found";
  readonly tries: number;
}

export interface ForgottenByRule {
  readonly row: number;
  readonly original: string;
}

export interface ForgottenExtra {
  readonly at?: string;
  readonly rule?: ForgottenByRule;
}

export interface FoundGone {
  readonly at: string;
  readonly held?: true;
}

export interface MintedLedger {
  add(rec: MintedRecord): Promise<void>;
  get(cellId: string): Promise<MintedRecord | undefined>;
  all(): Promise<readonly MintedRecord[]>;
  citing(sourceCellId: string): Promise<readonly MintedRecord[]>;
  markForgotten(cellId: string, atEpoch: number, because: string, attestation?: DestructionAttestation, extra?: ForgottenExtra): Promise<void>;
  updateSources?(cellId: string, sources: readonly EvidenceRef[], read?: readonly EvidenceRef[]): Promise<void>;
  readonly looseOrders?: ReadonlyMap<string, string>;
  dropOrders?(originals: readonly string[]): Promise<void>;
  readonly foundGone?: ReadonlyMap<string, FoundGone>;
  noteFound?(changes: ReadonlyMap<string, FoundGone | undefined>): Promise<void>;
  setErase?(cellId: string, erase: DeveloperErase): Promise<void>;
  noteAsked?(cellId: string, at: string): Promise<void>;
  setJudged?(answers: ReadonlyMap<string, LastAnswer>): Promise<void>;
  deleteForgotten?(cellIds: readonly string[]): Promise<void>;
  reopen?(rec: MintedRecord): Promise<void>;
  setAttestation(cellId: string, attestation: DestructionAttestation): Promise<void>;
  setShareError(cellId: string, error: string | undefined): Promise<void>;
  lineageOf(cellId: string): readonly string[] | undefined;
  retirements(): ReadonlyMap<string, string>;
  readonly setAside?: LedgerSetAside | undefined;
}

export interface LedgerSetAside {
  readonly file: string;
  readonly aside: string;
  readonly reason: string;
  readonly read?: number;
  readonly carried?: number;
  readonly kept?: readonly { readonly file: string; readonly why: string }[];
  readonly uncleared?: string;
}

export class InMemoryMintedLedger implements MintedLedger {
  protected readonly records = new Map<string, MintedRecord>();
  protected readonly order: string[] = [];

  async add(rec: MintedRecord): Promise<void> {
    if (this.records.has(rec.cellId)) throw new Error(`minted ledger: ${rec.cellId.slice(0, 12)}… is already recorded — a mint is recorded once`);
    this.records.set(rec.cellId, rec);
    this.order.push(rec.cellId);
    await this.persist();
  }
  async get(cellId: string): Promise<MintedRecord | undefined> {
    return this.records.get(cellId);
  }
  async all(): Promise<readonly MintedRecord[]> {
    return this.order.map((id) => this.records.get(id)!);
  }
  async citing(sourceCellId: string): Promise<readonly MintedRecord[]> {
    return (await this.all()).filter((r) => r.forgotten === undefined && r.sources.some((s) => s.cellId === sourceCellId));
  }
  async markForgotten(cellId: string, atEpoch: number, because: string, attestation?: DestructionAttestation, extra?: ForgottenExtra): Promise<void> {
    const r = this.records.get(cellId);
    if (r === undefined) throw new Error(`minted ledger: cannot mark unknown ${cellId.slice(0, 12)}… forgotten`);
    if (r.forgotten !== undefined) return;
    if (attestation !== undefined) checkAttestation(attestation);
    const forgotten = { atEpoch, because, ...(extra?.at !== undefined ? { at: extra.at } : {}), ...(extra?.rule !== undefined ? { rule: { row: extra.rule.row, original: extra.rule.original } } : {}) };
    this.records.set(cellId, { ...closedRecord(r), forgotten, ...(attestation !== undefined ? { attestation } : {}) });
    await this.persist();
  }
  async updateSources(cellId: string, sources: readonly EvidenceRef[], read?: readonly EvidenceRef[]): Promise<void> {
    const r = this.records.get(cellId);
    if (r === undefined || (r.forgotten !== undefined && !lostAtSaihm(r))) return;
    if (sources.length !== r.sources.length || sources.some((s, i) => s.cellId !== r.sources[i]!.cellId)) throw new Error(`minted ledger: ${cellId.slice(0, 12)}…'s sources are its own: only their versions and orders change`);
    const next = { ...r, sources: r.sources.map((held, i) => mergeSource(held, sources[i]!, read?.[i])) };
    this.records.set(cellId, next.forgotten !== undefined ? closedRecord(next) : next);
    await this.persist();
  }
  readonly foundGone = new Map<string, FoundGone>();
  async noteFound(changes: ReadonlyMap<string, FoundGone | undefined>): Promise<void> {
    const before = new Map([...changes.keys()].map((id) => [id, this.foundGone.get(id)] as const));
    const put = (all: ReadonlyMap<string, FoundGone | undefined>): void => all.forEach((f, id) => void (f === undefined ? this.foundGone.delete(id) : this.foundGone.set(id, { at: f.at, ...(f.held === true ? { held: true as const } : {}) })));
    put(changes);
    try {
      await this.persist();
    } catch (e) {
      put(before);
      throw e;
    }
  }
  async setErase(cellId: string, erase: DeveloperErase): Promise<void> {
    const r = this.records.get(cellId);
    if (r === undefined || (r.forgotten !== undefined && !onlyMissed(r))) return;
    if (typeof erase.because !== "string" || erase.because === "" || typeof erase.at !== "string") throw new Error("minted ledger: an answer to erase states why and when");
    const answer: DeveloperErase = { because: erase.because, at: erase.at };
    this.records.set(cellId, { ...r, erase: answer });
    try {
      await this.persist();
    } catch (e) {
      const now = this.records.get(cellId);
      if (now?.erase === answer) {
        const { erase: _answer, ...rest } = now;
        this.records.set(cellId, r.erase !== undefined ? { ...rest, erase: r.erase } : rest);
      }
      throw e;
    }
  }
  async noteAsked(cellId: string, at: string): Promise<void> {
    const r = this.records.get(cellId);
    if (r === undefined || r.forgotten !== undefined) return;
    this.records.set(cellId, { ...r, asked: at });
    await this.persist();
  }
  async setJudged(answers: ReadonlyMap<string, LastAnswer>): Promise<void> {
    const before = new Map<string, MintedRecord>();
    const kept = new Map<string, LastAnswer>();
    for (const [cellId, a] of answers) {
      const r = this.records.get(cellId);
      if (r === undefined || r.forgotten !== undefined) continue;
      if (!isLastAnswer(a)) throw new Error("minted ledger: a last answer is serve or hide, and says since when");
      const judged: LastAnswer = { effect: a.effect, at: a.at, ...(a.by !== undefined ? { by: [...a.by] } : {}) };
      before.set(cellId, r);
      kept.set(cellId, judged);
      this.records.set(cellId, { ...r, judged });
    }
    if (before.size === 0) return;
    try {
      await this.persist();
    } catch (e) {
      for (const [cellId, r] of before) {
        const now = this.records.get(cellId);
        if (now === undefined || now.judged !== kept.get(cellId)) continue;
        const { judged: _judged, ...rest } = now;
        this.records.set(cellId, r.judged !== undefined ? { ...rest, judged: r.judged } : rest);
      }
      throw e;
    }
  }
  async deleteForgotten(cellIds: readonly string[]): Promise<void> {
    const gone = new Set(cellIds.filter((id) => this.records.get(id)?.forgotten !== undefined));
    if (gone.size === 0) return;
    for (const id of gone) this.records.delete(id);
    const kept = this.order.filter((id) => !gone.has(id));
    this.order.length = 0;
    this.order.push(...kept);
    await this.persist();
  }
  async reopen(rec: MintedRecord): Promise<void> {
    const r = this.records.get(rec.cellId);
    if (r === undefined || r.forgotten === undefined || r.attestation?.state === "pending" || rec.forgotten !== undefined) return;
    const { attestation: _a, ...open } = rec;
    this.records.set(rec.cellId, { ...open, ...(r.erase !== undefined && open.erase === undefined ? { erase: r.erase } : {}), ...(r.shareError !== undefined && open.shareError === undefined ? { shareError: r.shareError } : {}) });
    await this.persist();
  }
  async setAttestation(cellId: string, attestation: DestructionAttestation): Promise<void> {
    const r = this.records.get(cellId);
    if (r === undefined) throw new Error(`minted ledger: unknown ${cellId.slice(0, 12)}…`);
    if (r.forgotten === undefined) throw new Error(`minted ledger: ${cellId.slice(0, 12)}… is not forgotten — an attestation follows a forget`);
    checkAttestation(attestation);
    this.records.set(cellId, { ...r, attestation });
    await this.persist();
  }
  async setShareError(cellId: string, error: string | undefined): Promise<void> {
    const r = this.records.get(cellId);
    if (r === undefined) throw new Error(`minted ledger: unknown ${cellId.slice(0, 12)}…`);
    const { shareError: _drop, ...rest } = r;
    this.records.set(cellId, error === undefined ? rest : { ...rest, shareError: error });
    await this.persist();
  }
  lineageOf(cellId: string): readonly string[] | undefined {
    const r = this.records.get(cellId);
    return r === undefined ? undefined : r.sources.map((s) => s.cellId);
  }
  retirements(): ReadonlyMap<string, string> {
    const out = new Map<string, string>();
    for (const id of this.order) {
      const r = this.records.get(id)!;
      if (r.forgotten !== undefined || r.retires === undefined) continue;
      for (const src of r.retires) out.set(src, r.cellId);
    }
    return out;
  }
  protected async persist(): Promise<void> {}
}

export class FileMintedLedger extends InMemoryMintedLedger {
  private loaded = false;
  private loading: Promise<void> | undefined;
  constructor(private readonly path: string) {
    super();
    assertStateDir("FileMintedLedger", dirname(path));
  }

  load(): Promise<void> {
    if (this.loaded) return Promise.resolve();
    this.loading ??= this.read().finally(() => {
      this.loading = undefined;
    });
    return this.loading;
  }

  private async read(): Promise<void> {
    assertStateDir("FileMintedLedger", dirname(this.path));
    let raw: string | undefined;
    try {
      raw = textOf(await readFile(this.path));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw this.unreadable(e);
    }
    this.take(raw);
  }

  private loadNow(again = 3): void {
    if (this.loaded) return;
    assertStateDir("FileMintedLedger", dirname(this.path));
    let raw: string | undefined;
    try {
      raw = readText(this.path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw this.unreadable(e);
    }
    this.take(raw, again);
  }

  private unreadable(e: unknown): Error {
    const code = (e as NodeJS.ErrnoException).code;
    return new Error(`minted ledger: ${this.path} could not be read (${code ?? (e as Error).message}) — left as it is, since its records may be good: make it readable, then open again`, { cause: e });
  }

  get setAside(): LedgerSetAside | undefined {
    return this.asideNow;
  }
  private asideNow: (LedgerSetAside & { readonly read: number; readonly carried: number }) | undefined;

  private take(raw: string | undefined, again = 3): void {
    if (this.loaded) return;
    let read: LedgerFile = { records: [], orders: [], carriedFrom: [], found: [] };
    if (raw !== undefined) {
      try {
        read = parseLedger(raw, this.path);
      } catch (e) {
        if (!(e instanceof LedgerDamage)) throw e;
        if (!this.moveAside(e.message, again > 0 ? raw : undefined)) return this.loadNow(again - 1);
      }
    }
    for (const r of read.records) {
      const held = this.records.get(r.cellId);
      if (held === undefined) this.order.push(r.cellId);
      const one = held === undefined ? r : strictest(held, r);
      this.records.set(r.cellId, one.forgotten !== undefined ? closedRecord(one) : one);
      if (r.forgotten !== undefined && r.sources.some((s) => s.fingerprint !== "")) this.unwritten = true;
    }
    for (const [original, why] of read.orders) this.looseOrders.set(original, why);
    for (const name of read.carriedFrom) this.carriedFrom.add(name);
    for (const [id, f] of read.found) this.foundGone.set(id, f);
    this.settleAside();
    if (raw === undefined && again > 0 && (this.asideNow?.carried ?? 0) === 0 && existsSync(this.path)) {
      this.asideNow = undefined;
      return this.loadNow(again - 1);
    }
    if (this.unwritten) {
      try {
        writeFileAtomicSync(this.path, this.text());
        this.unwritten = false;
      } catch {
      }
    }
    this.loaded = true;
  }

  private moveAside(reason: string, read: string | undefined): boolean {
    const at = Date.now();
    let aside = `${this.path}.damaged-${at}`;
    for (let n = 1; existsSync(aside); n++) aside = `${this.path}.damaged-${at}-${n}`;
    try {
      if (read !== undefined && readText(this.path) !== read) return false;
      renameSync(this.path, aside);
    } catch (e) {
      if (read !== undefined && (e as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw new Error(`minted ledger: ${this.path} is damaged (${reason}) and could not be set aside (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}) — rename it yourself, then open again`, { cause: e });
    }
    this.asideNow = { file: this.path, aside, reason, read: 0, carried: 0 };
    return true;
  }

  private settleAside(): void {
    const dir = dirname(this.path);
    const own = `${basename(this.path)}.damaged-`;
    let names: string[];
    try {
      names = readdirSync(dir).filter((n) => n.startsWith(own)).map((n) => n.slice(own.length));
    } catch {
      return;
    }
    const failed: string[] = [];
    const kept: { file: string; why: string }[] = [];
    const because = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? (e as Error).message;
    for (const n of names) {
      if (!/^\d+(?:-\d+)?\.tmp\.\d+\.[0-9a-f]{12}$/.test(n)) continue;
      try {
        rmSync(join(dir, own + n), { force: true });
      } catch {
      }
    }
    const order = (n: string): readonly number[] => n.split("-").map(Number);
    const newest = names.filter((x) => /^\d+(?:-\d+)?$/.test(x)).sort((a, b) => order(b)[0]! - order(a)[0]! || (order(b)[1] ?? 0) - (order(a)[1] ?? 0));
    for (const n of newest) {
      const aside = join(dir, own + n);
      try {
        const raw = readText(aside);
        if (raw === "" || raw.startsWith(CLEARED)) continue;
        if (!NEWER_VERSION(raw) && !OF_A_LEDGER.test(raw)) {
          kept.push({ file: aside, why: "nothing in it is a ledger's" });
          continue;
        }
        const said = whyDamaged(raw, aside);
        if (said === NEWER && this.carriedFrom.has(own + n)) {
          kept.push({ file: aside, why: NEWER });
          continue;
        }
        const now = this.asideNow ?? { file: this.path, aside, reason: `at an earlier open: ${said}`, read: 0, carried: 0 };
        const { records: read, orders, carriedFrom, found } = recordsIn(raw, aside);
        for (const name of carriedFrom) this.carriedFrom.add(name);
        for (const [id, f] of found) if (!this.foundGone.has(id)) this.foundGone.set(id, f), (this.unwritten = true);
        if (said === NEWER) {
          this.carriedFrom.add(own + n);
          this.unwritten = true;
        }
        const carried = read.filter((r) => this.carry(r)).length + [...orders].filter(([original, why]) => this.carryOrder(original, why)).length;
        this.asideNow = { ...now, read: now.read + read.length, carried: now.carried + carried };
        try {
          if (this.unwritten) writeFileAtomicSync(this.path, this.text());
          this.unwritten = false;
        } catch (e) {
          failed.push(`${aside} (kept, since ${this.path} could not be written: ${because(e)})`);
          continue;
        }
        if (said === NEWER) {
          kept.push({ file: aside, why: NEWER });
          continue;
        }
        clearContents(aside, JSON.stringify({ setAside: "shm-ledger:v1", reason: said, size: Buffer.byteLength(raw), records: read.map(idsAndTimes) }));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") failed.push(`${aside} (${because(e)})`);
      }
    }
    if (failed.length + kept.length > 0)
      this.asideNow = {
        ...(this.asideNow ?? { file: this.path, aside: kept[0]?.file ?? join(dir, own + newest[0]!), reason: "set aside at an earlier open", read: 0, carried: 0 }),
        ...(kept.length > 0 ? { kept } : {}),
        ...(failed.length > 0 ? { uncleared: failed.join(", ") } : {}),
      };
  }
  private readonly carriedFrom = new Set<string>();
  private unwritten = false;

  private carry(r: MintedRecord): boolean {
    const held = this.records.get(r.cellId);
    const pending = r.attestation?.state === "pending" ? r.attestation : undefined;
    let next: MintedRecord | undefined;
    if (held === undefined) {
      if (r.forgotten !== undefined) next = closedRecord(r);
      else if (r.erase !== undefined || r.asked !== undefined || r.sources.some((s) => s.order !== undefined)) next = r;
    } else if (held.forgotten !== undefined) {
      if (pending !== undefined && held.attestation === undefined) next = { ...held, attestation: pending };
    } else {
      const orders = new Map(r.sources.flatMap((s) => (s.order !== undefined ? [[s.cellId, s.order] as const] : [])));
      const erase = held.erase ?? r.erase ?? (pending !== undefined ? { because: r.forgotten!.because, at: r.forgotten!.at ?? new Date().toISOString() } : undefined);
      if (erase !== held.erase || held.sources.some((s) => s.order === undefined && orders.has(s.cellId)))
        next = { ...held, sources: held.sources.map((s) => (s.order === undefined && orders.has(s.cellId) ? { ...s, order: orders.get(s.cellId)! } : s)), ...(erase !== undefined ? { erase } : {}) };
    }
    if (next === undefined) return false;
    if (held === undefined) this.order.push(r.cellId);
    this.records.set(r.cellId, next);
    this.unwritten = true;
    return true;
  }

  private carryOrder(original: string, why: string): boolean {
    if (this.looseOrders.has(original)) return false;
    this.looseOrders.set(original, why);
    this.unwritten = true;
    return true;
  }

  private text(): string {
    return JSON.stringify({ version: 1, ...(this.foundGone.size > 0 ? { found: Object.fromEntries(this.foundGone) } : {}), records: this.order.map((id) => this.records.get(id)!), ...(this.looseOrders.size > 0 ? { orders: Object.fromEntries(this.looseOrders) } : {}), ...(this.carriedFrom.size > 0 ? { carriedFrom: [...this.carriedFrom] } : {}) });
  }

  override async add(rec: MintedRecord): Promise<void> {
    await this.load();
    return super.add(rec);
  }
  override async get(cellId: string): Promise<MintedRecord | undefined> {
    await this.load();
    return super.get(cellId);
  }
  override async all(): Promise<readonly MintedRecord[]> {
    await this.load();
    return super.all();
  }
  override async citing(sourceCellId: string): Promise<readonly MintedRecord[]> {
    await this.load();
    return super.citing(sourceCellId);
  }
  override async markForgotten(cellId: string, atEpoch: number, because: string, attestation?: DestructionAttestation, extra?: ForgottenExtra): Promise<void> {
    await this.load();
    return super.markForgotten(cellId, atEpoch, because, attestation, extra);
  }
  override async updateSources(cellId: string, sources: readonly EvidenceRef[], read?: readonly EvidenceRef[]): Promise<void> {
    await this.load();
    return super.updateSources(cellId, sources, read);
  }
  readonly looseOrders = new Map<string, string>();
  async dropOrders(originals: readonly string[]): Promise<void> {
    await this.load();
    let dropped = false;
    for (const o of originals) dropped = this.looseOrders.delete(o) || dropped;
    if (dropped) await this.persist();
  }
  override async noteFound(changes: ReadonlyMap<string, FoundGone | undefined>): Promise<void> {
    await this.load();
    return super.noteFound(changes);
  }
  override async setErase(cellId: string, erase: DeveloperErase): Promise<void> {
    await this.load();
    return super.setErase(cellId, erase);
  }
  override async noteAsked(cellId: string, at: string): Promise<void> {
    await this.load();
    return super.noteAsked(cellId, at);
  }
  override async setJudged(answers: ReadonlyMap<string, LastAnswer>): Promise<void> {
    await this.load();
    return super.setJudged(answers);
  }
  override async deleteForgotten(cellIds: readonly string[]): Promise<void> {
    await this.load();
    return super.deleteForgotten(cellIds);
  }
  override async reopen(rec: MintedRecord): Promise<void> {
    await this.load();
    return super.reopen(rec);
  }
  override async setAttestation(cellId: string, attestation: DestructionAttestation): Promise<void> {
    await this.load();
    return super.setAttestation(cellId, attestation);
  }
  override async setShareError(cellId: string, error: string | undefined): Promise<void> {
    await this.load();
    return super.setShareError(cellId, error);
  }
  override lineageOf(cellId: string): readonly string[] | undefined {
    this.loadNow();
    return super.lineageOf(cellId);
  }
  override retirements(): ReadonlyMap<string, string> {
    this.loadNow();
    return super.retirements();
  }

  protected override persist(): Promise<void> {
    if (this.nextWrite !== undefined) return this.nextWrite;
    const last = this.lastWrite;
    const next = (async () => {
      await last?.catch(() => undefined);
      this.nextWrite = undefined;
      await this.writeFile();
    })();
    this.nextWrite = next;
    this.lastWrite = next;
    return next;
  }
  private nextWrite: Promise<void> | undefined;
  private lastWrite: Promise<void> | undefined;

  protected async writeFile(): Promise<void> {
    if (!this.loaded) throw new Error(`minted ledger: ${this.path} was not read — refusing to write over records that have no other source`);
    await ensureStateDir("FileMintedLedger", dirname(this.path));
    await writeFileAtomic(this.path, this.text());
    this.unwritten = false;
  }
}

class LedgerDamage extends Error {}

interface LedgerFile {
  readonly records: readonly MintedRecord[];
  readonly orders: readonly (readonly [string, string])[];
  readonly carriedFrom: readonly string[];
  readonly found: readonly (readonly [string, FoundGone])[];
}

function parseLedger(raw: string, path: string): LedgerFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    let where = "not JSON";
    try {
      const end = raw.length <= LOCATE_MAX ? readJson(raw, 0).end : undefined;
      if (end !== undefined) where += `: ${raw.trimEnd().length <= end ? "it ends too early" : `damaged after character ${end}`}`;
    } catch {
    }
    throw new LedgerDamage(`${where}, ${raw.length} characters long`);
  }
  const version = (parsed as { version?: unknown } | null)?.version;
  if (typeof version === "number" && version > 1) {
    throw new Error(`minted ledger: ${path} was written by a newer version of SHM (ledger version ${version}) — left as it is: open it with that version or a later one`);
  }
  if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as { records?: unknown }).records)) throw new LedgerDamage(NO_LEDGER);
  const recs = (parsed as { records: MintedRecord[] }).records;
  for (const r of recs) {
    if (typeof r?.cellId !== "string" || !Array.isArray(r.sources) || r.sources.some((s) => typeof s?.cellId !== "string")) throw new LedgerDamage("a malformed record");
    if (r.attestation !== undefined && (r.forgotten === undefined || !isAttestation(r.attestation))) throw new LedgerDamage("a malformed attestation");
    if (r.erase !== undefined && (typeof r.erase?.because !== "string" || typeof r.erase?.at !== "string")) throw new LedgerDamage("a malformed answer to erase");
    if (r.asked !== undefined && typeof r.asked !== "string") throw new LedgerDamage("a malformed time of an unanswered forget");
  }
  const records = recs.map((r) => {
    if (r.judged === undefined || isLastAnswer(r.judged)) return r;
    const { judged: _judged, ...rest } = r;
    return rest;
  });
  return { records, ...besideRecords(parsed as Record<string, unknown>) };
}

function besideRecords({ orders, carriedFrom, found }: { readonly orders?: unknown; readonly carriedFrom?: unknown; readonly found?: unknown }): Omit<LedgerFile, "records"> {
  const gone = typeof found === "object" && found !== null ? (Object.entries(found) as [string, Partial<Record<keyof FoundGone, unknown>> | null][]) : [];
  return {
    found: gone.flatMap(([id, f]) => (id.length <= ORDER_MAX && typeof f?.at === "string" && !Number.isNaN(Date.parse(f.at)) ? [[id, { at: f.at, ...(f.held === true ? { held: true as const } : {}) }] as const] : [])),
    orders: typeof orders === "object" && orders !== null ? Object.entries(orders).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length <= ORDER_MAX && e[0].length <= ORDER_MAX) : [],
    carriedFrom: Array.isArray(carriedFrom) ? carriedFrom.filter((n): n is string => typeof n === "string") : [],
  };
}
const LOCATE_MAX = 1_000_000;
const ORDER_MAX = 10_000;

function isLastAnswer(a: unknown): a is LastAnswer {
  if (typeof a !== "object" || a === null) return false;
  const { effect, at, by } = a as Record<string, unknown>;
  return (effect === "serve" || effect === "hide") && typeof at === "string" && (by === undefined || (Array.isArray(by) && by.every((x) => typeof x === "string")));
}

function whyDamaged(raw: string, path: string): string {
  if (NEWER_VERSION(raw)) return NEWER;
  try {
    parseLedger(raw, path);
  } catch (e) {
    return e instanceof LedgerDamage ? e.message : NEWER;
  }
  return "not known: this version can read it";
}

const CLEARED = '{"setAside":"shm-ledger:v1",';

const NEWER_VERSION = (raw: string): boolean => Number(/^\s*\{\s*"version"\s*:\s*(\d+)/.exec(raw)?.[1]) > 1;

const NEWER = "a newer version of SHM wrote it";

const NO_LEDGER = "not a ledger file";

const OF_A_LEDGER = /"derivedAtEpoch"\s*:|"cellId"\s*:\s*"[^"]*"\s*,\s*"kind"\s*:\s*"[a-z]+"\s*,\s*"sources"\s*:|"found"\s*:\s*\{\s*"[^"\\]+"\s*:\s*\{\s*"at"\s*:\s*"\d{4}-\d\d-\d\dT/;

function clearContents(aside: string, copy: string): void {
  const file = realpathSync(aside);
  try {
    writeFileAtomicSync(file, copy);
  } catch {
    if (!readFileSync(file, "utf8").startsWith(CLEARED)) truncateSync(file);
  }
}

function readText(file: string): string {
  return textOf(readFileSync(file));
}
function textOf(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return Buffer.from(bytes.subarray(2, bytes.length - (bytes.length % 2))).swap16().toString("utf16le");
  return bytes.toString("utf8").replace(/^\ufeff/, "");
}

const HEX_ID = /^(?:[0-9a-f]{32}|[0-9a-f]{64})$/;
const TIMES = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/;

function idsAndTimes(r: MintedRecord): object {
  const id = (x: string): { readonly id?: string } => (HEX_ID.test(x) ? { id: x } : {});
  const at = (words: string | undefined): { readonly at?: string } => {
    const t = TIMES.exec(words ?? "")?.[0];
    return t !== undefined ? { at: t } : {};
  };
  const orders = r.sources.flatMap((s) => (s.order !== undefined ? [{ ...id(s.cellId), ...at(s.order) }] : []));
  const f = r.forgotten;
  const receipt = /, receipt ([0-9a-zA-Z_-]{1,128})\b/.exec(f?.because ?? "")?.[1];
  return {
    ...id(r.cellId),
    ...(Number.isSafeInteger(r.derivedAtEpoch) ? { derivedAtEpoch: r.derivedAtEpoch } : {}),
    ...(orders.length > 0 ? { orders } : {}),
    ...(r.erase !== undefined ? { erase: at(r.erase.at) } : {}),
    ...(r.asked !== undefined ? { asked: at(r.asked).at } : {}),
    ...(f !== undefined ? { erased: { ...at(f.at), ...(receipt !== undefined ? { receipt } : {}), ...(Number.isSafeInteger(f.rule?.row) ? { row: f.rule!.row } : {}), ...(typeof f.rule?.original === "string" ? { original: id(f.rule.original).id } : {}) } } : {}),
    ...(r.attestation !== undefined ? { attestation: { state: r.attestation.state, tries: r.attestation.tries } } : {}),
  };
}

function recordsIn(raw: string, path: string): { readonly records: MintedRecord[]; readonly orders: ReadonlyMap<string, string>; readonly carriedFrom: readonly string[]; readonly found: LedgerFile["found"] } {
  const out = new Map<string, MintedRecord>();
  const beside = besideRecords({ orders: memberIn(raw, "orders", "{"), carriedFrom: memberIn(raw, "carriedFrom", "["), found: Object.fromEntries([...raw.matchAll(FOUND_ENTRY)].map(([, id, at, held]) => [id, { at, held: held === "true" }])) });
  const orders = new Map<string, string>(beside.orders);
  const start = /\{\s*"threads"\s*:|[{,]\s*(?="cellId"\s*:)/g;
  for (let m = start.exec(raw); m !== null; m = start.exec(raw)) {
    let value: unknown;
    let stop: Readonly<Record<string, unknown>> | undefined;
    try {
      const r = m[0].startsWith(",") ? readJson(raw, start.lastIndex, true) : readJson(raw, m.index);
      ({ value, stop } = r);
      if (typeof (value as { cellId?: unknown } | undefined)?.cellId !== "string") continue;
      start.lastIndex = Math.max(start.lastIndex, r.end);
      const rec = r.whole ? (r.value as MintedRecord) : cutRecord(r.value as Record<string, unknown>, r.cut);
      if (rec?.sources === undefined) throw new LedgerDamage("no whole record");
      for (const x of parseLedger(JSON.stringify({ version: 1, records: [rec] }), path).records) out.set(x.cellId, out.has(x.cellId) ? strictest(out.get(x.cellId)!, x) : x);
    } catch {
      for (const [original, why] of ordersOf(value)) orders.set(original, why);
      if (typeof stop?.["cellId"] !== "string" || "kind" in stop || "order" in stop) continue;
      ORDER_AFTER.lastIndex = start.lastIndex;
      const words = ORDER_AFTER.exec(raw)?.[1];
      if (words !== undefined) orders.set(stop["cellId"], JSON.parse(words) as string);
    }
  }
  return { records: [...out.values()], orders, carriedFrom: beside.carriedFrom, found: beside.found };
}

const FOUND_ENTRY = /"([^"\\]+)"\s*:\s*\{\s*"at"\s*:\s*"([^"\\]+)"\s*(?:,\s*"held"\s*:\s*(true)\s*)?\}/g;

const ORDER_AFTER = /(?:(?!"cellId"|[}\]])[^])*?"order"\s*:\s*("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")/y;

function ordersOf(value: unknown): [string, string][] {
  if (typeof value !== "object" || value === null) return [];
  const { cellId, order, sources } = value as { readonly cellId?: unknown; readonly order?: unknown; readonly sources?: unknown };
  const own: [string, string][] = typeof cellId === "string" && typeof order === "string" ? [[cellId, order]] : [];
  return Array.isArray(sources) ? [...own, ...sources.flatMap(ordersOf)] : own;
}

function memberIn(raw: string, name: string, open: "{" | "["): unknown {
  const named = new RegExp(`,\\s*"${name}"\\s*:\\s*(?=\\${open})`, "g");
  let at = -1;
  while (named.exec(raw) !== null) at = named.lastIndex;
  return (at < 0 ? undefined : readJson(raw, at).value) ?? (open === "{" ? {} : []);
}

function strictest(a: MintedRecord, b: MintedRecord): MintedRecord {
  if (a.forgotten !== undefined || b.forgotten !== undefined) {
    const closed = [a, b].filter((r) => r.forgotten !== undefined);
    return closed.find((r) => r.attestation?.state === "pending") ?? closed[0]!;
  }
  const order = new Map([...a.sources, ...b.sources].flatMap((s) => (s.order !== undefined ? [[s.cellId, s.order] as const] : [])));
  const erase = b.erase ?? a.erase;
  const asked = b.asked ?? a.asked;
  return { ...b, sources: b.sources.map((s) => (s.order === undefined && order.has(s.cellId) ? { ...s, order: order.get(s.cellId)! } : s)), ...(erase !== undefined ? { erase } : {}), ...(asked !== undefined ? { asked } : {}) };
}

function mergeSource(held: EvidenceRef, given: EvidenceRef, read: EvidenceRef | undefined): EvidenceRef {
  if (read === undefined) return { ...held, ...given, fingerprint: held.fingerprint };
  const version = given.version !== read.version ? given.version : held.version;
  const voided = given.order === undefined && held.order === read.order;
  const order = given.order === read.order || (given.order === undefined && !voided) ? held.order : given.order;
  const { version: _version, order: _order, ...own } = held;
  return { ...own, ...(version !== undefined ? { version } : {}), ...(order !== undefined ? { order } : {}) };
}

function cutRecord(r: Record<string, unknown>, cut: string | undefined): MintedRecord | undefined {
  const own = ["cellId", "kind", "sources", "derivedAtEpoch", "ownership"];
  if (own.some((k) => !(k in r) || k === cut)) return undefined;
  const base = Object.fromEntries(own.map((k) => [k, r[k]])) as unknown as MintedRecord;
  const text = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
  const e = (r["erase"] ?? {}) as Record<string, unknown>;
  const answer = "erase" in r ? { erase: { because: text(e["because"]) ?? "the developer's answer: erase", at: text(e["at"]) ?? new Date().toISOString() } } : {};
  if ("forgotten" in r || (base.sources.length > 0 && base.sources.every((s) => s?.fingerprint === ""))) {
    const f = (r["forgotten"] ?? {}) as Record<string, unknown>;
    const rule = cut !== "forgotten" ? (f["rule"] as ForgottenByRule | undefined) : undefined;
    const tries = (r["attestation"] as { tries?: unknown } | undefined)?.tries;
    return { ...base, ...answer, forgotten: { atEpoch: base.derivedAtEpoch, because: text(f["because"]) ?? "erased; the rest of its record was damaged", ...(text(f["at"]) !== undefined ? { at: text(f["at"])! } : {}), ...(rule !== undefined ? { rule } : {}) }, attestation: { state: "pending", tries: Number.isSafeInteger(tries) ? (tries as number) : 1 } };
  }
  return { ...base, ...answer };
}

const TOKEN = /[ \t\n\r]*("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?(?=[ \t\n\r,\]}])|true|false|null|[{}[\]:,])/y;

interface JsonRead {
  readonly value?: unknown;
  readonly end: number;
  readonly whole: boolean;
  readonly cut?: string;
  readonly stop?: Readonly<Record<string, unknown>>;
}

function readJson(raw: string, at: number, inside = false): JsonRead {
  const token = (from: number): { readonly t: string; readonly end: number } | undefined => {
    TOKEN.lastIndex = from;
    const m = TOKEN.exec(raw);
    return m === null ? undefined : { t: m[1]!, end: TOKEN.lastIndex };
  };
  const open = inside ? { t: "{", end: at } : token(at);
  if (open === undefined || /^[}\]:,]$/.test(open.t)) return { end: at, whole: false };
  if (open.t !== "{" && open.t !== "[") return { value: JSON.parse(open.t), end: open.end, whole: true };
  const named = open.t === "{";
  const members: [string, unknown][] = [];
  const soFar = (): unknown => (named ? Object.fromEntries(members) : members.map(([, v]) => v));
  const cutAt = (end: number, more: Partial<JsonRead> = {}): JsonRead => {
    const value = soFar();
    return { value, end, whole: false, ...(named ? { stop: value as Record<string, unknown> } : {}), ...more };
  };
  let end = open.end;
  for (;;) {
    let next = token(end);
    if (next?.t === (named ? "}" : "]")) return { value: soFar(), end: next.end, whole: true };
    if (members.length > 0) {
      if (next?.t !== ",") return cutAt(end);
      end = next.end;
      next = token(end);
    }
    let name = "";
    if (named) {
      if (next?.t.startsWith('"') !== true) return cutAt(end);
      name = JSON.parse(next.t) as string;
      end = next.end;
      next = token(end);
      if (next?.t !== ":") return cutAt(end);
      end = next.end;
    }
    const v = readJson(raw, end);
    members.push([name, v.value]);
    end = v.end;
    if (!v.whole) return cutAt(end, { cut: name, ...(v.stop !== undefined ? { stop: v.stop } : {}) });
  }
}

export const LOST = "SAIHM no longer holds this summary";
export const lostAtSaihm = (r: MintedRecord): boolean => r.forgotten?.because?.startsWith(LOST) === true;
export const NOT_HELD = "SAIHM no longer held it";
export const onlyMissed = (r: MintedRecord): boolean => lostAtSaihm(r) || r.forgotten?.because?.includes(`; ${NOT_HELD}`) === true;

function closedRecord(r: MintedRecord): MintedRecord {
  const { threads: _threads, asked: _asked, judged: _judged, ...kept } = r;
  return { ...kept, sources: r.sources.map((s) => ({ cellId: s.cellId, fingerprint: "", ...(s.order !== undefined ? { order: s.order } : {}) })) };
}

const STATES: ReadonlySet<string> = new Set(["pending", "attested", "not-found"]);

function isAttestation(a: unknown): a is DestructionAttestation {
  if (typeof a !== "object" || a === null) return false;
  const { state, tries } = a as Record<string, unknown>;
  return typeof state === "string" && STATES.has(state) && Number.isSafeInteger(tries) && (tries as number) >= 1;
}

function checkAttestation(a: DestructionAttestation): void {
  if (!isAttestation(a)) throw new Error("minted ledger: an attestation is a known state and a whole number of tries from 1");
}
