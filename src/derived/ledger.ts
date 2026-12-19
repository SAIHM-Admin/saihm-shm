import { existsSync, readFileSync, renameSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "../store/atomic_write.js";
import { assertStateDir, ensureStateDir } from "../store/state_dir.js";
import { dirname } from "node:path";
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

export interface MintedLedger {
  add(rec: MintedRecord): Promise<void>;
  get(cellId: string): Promise<MintedRecord | undefined>;
  all(): Promise<readonly MintedRecord[]>;
  citing(sourceCellId: string): Promise<readonly MintedRecord[]>;
  markForgotten(cellId: string, atEpoch: number, because: string, attestation?: DestructionAttestation, extra?: ForgottenExtra): Promise<void>;
  updateSources?(cellId: string, sources: readonly EvidenceRef[]): Promise<void>;
  setErase?(cellId: string, erase: DeveloperErase): Promise<void>;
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
  async updateSources(cellId: string, sources: readonly EvidenceRef[]): Promise<void> {
    const r = this.records.get(cellId);
    if (r === undefined || r.forgotten !== undefined) return;
    if (sources.length !== r.sources.length || sources.some((s, i) => s.cellId !== r.sources[i]!.cellId)) throw new Error(`minted ledger: ${cellId.slice(0, 12)}…'s sources are its own: only their versions and orders change`);
    this.records.set(cellId, { ...r, sources: sources.map((s, i) => ({ ...r.sources[i]!, ...s, fingerprint: r.sources[i]!.fingerprint })) });
    await this.persist();
  }
  async setErase(cellId: string, erase: DeveloperErase): Promise<void> {
    const r = this.records.get(cellId);
    if (r === undefined || r.forgotten !== undefined) return;
    if (typeof erase.because !== "string" || erase.because === "" || typeof erase.at !== "string") throw new Error("minted ledger: an answer to erase states why and when");
    this.records.set(cellId, { ...r, erase: { because: erase.because, at: erase.at } });
    await this.persist();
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
    this.records.set(rec.cellId, { ...open, ...(r.shareError !== undefined && open.shareError === undefined ? { shareError: r.shareError } : {}) });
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
      raw = await readFile(this.path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw this.unreadable(e);
    }
    this.take(raw);
  }

  private loadNow(): void {
    if (this.loaded) return;
    assertStateDir("FileMintedLedger", dirname(this.path));
    let raw: string | undefined;
    try {
      raw = readFileSync(this.path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw this.unreadable(e);
    }
    this.take(raw);
  }

  private unreadable(e: unknown): Error {
    const code = (e as NodeJS.ErrnoException).code;
    return new Error(`minted ledger: ${this.path} could not be read (${code ?? (e as Error).message}) — left as it is, since its records may be good: make it readable, then open again`, { cause: e });
  }

  get setAside(): LedgerSetAside | undefined {
    return this.asideNow;
  }
  private asideNow: LedgerSetAside | undefined;

  private take(raw: string | undefined): void {
    if (this.loaded) return;
    let recs: MintedRecord[] = [];
    if (raw !== undefined) {
      try {
        recs = parseLedger(raw, this.path);
      } catch (e) {
        if (!(e instanceof LedgerDamage)) throw e;
        this.moveAside(e.message);
      }
    }
    for (const r of recs) {
      if (!this.records.has(r.cellId)) this.order.push(r.cellId);
      this.records.set(r.cellId, r.forgotten !== undefined ? closedRecord(r) : r);
    }
    this.loaded = true;
  }

  private moveAside(reason: string): void {
    const at = Date.now();
    let aside = `${this.path}.damaged-${at}`;
    for (let n = 1; existsSync(aside); n++) aside = `${this.path}.damaged-${at}-${n}`;
    try {
      renameSync(this.path, aside);
    } catch (e) {
      throw new Error(`minted ledger: ${this.path} is damaged (${reason}) and could not be set aside (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}) — rename it yourself, then open again`, { cause: e });
    }
    this.asideNow = { file: this.path, aside, reason };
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
  override async updateSources(cellId: string, sources: readonly EvidenceRef[]): Promise<void> {
    await this.load();
    return super.updateSources(cellId, sources);
  }
  override async setErase(cellId: string, erase: DeveloperErase): Promise<void> {
    await this.load();
    return super.setErase(cellId, erase);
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

  protected override async persist(): Promise<void> {
    if (!this.loaded) throw new Error(`minted ledger: ${this.path} was not read — refusing to write over records that have no other source`);
    await ensureStateDir("FileMintedLedger", dirname(this.path));
    await writeFileAtomic(this.path, JSON.stringify({ version: 1, records: await this.all() }));
  }
}

class LedgerDamage extends Error {}

function parseLedger(raw: string, path: string): MintedRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new LedgerDamage(`not JSON: ${(e as Error).message}`);
  }
  const version = (parsed as { version?: unknown } | null)?.version;
  if (typeof version === "number" && version > 1) {
    throw new Error(`minted ledger: ${path} was written by a newer version of SHM (ledger version ${version}) — left as it is: open it with that version or a later one`);
  }
  if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as { records?: unknown }).records)) throw new LedgerDamage("not a ledger file");
  const recs = (parsed as { records: MintedRecord[] }).records;
  for (const r of recs) {
    if (typeof r?.cellId !== "string" || !Array.isArray(r.sources)) throw new LedgerDamage("a malformed record");
    if (r.attestation !== undefined && (r.forgotten === undefined || !isAttestation(r.attestation))) throw new LedgerDamage("a malformed attestation");
    if (r.erase !== undefined && (typeof r.erase?.because !== "string" || typeof r.erase?.at !== "string")) throw new LedgerDamage("a malformed answer to erase");
  }
  return recs;
}

function closedRecord(r: MintedRecord): MintedRecord {
  const { threads: _threads, erase: _erase, ...kept } = r;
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
