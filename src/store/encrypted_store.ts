import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { chmod, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { removeStaleTempsIn, writeFileAtomic } from "./atomic_write.js";
import { requireDir } from "./require_dir.js";
import { tenantFilePath } from "./tenant_file.js";
import { assertStateDir, ensureStateDir } from "./state_dir.js";
import { basename, join } from "node:path";
import type { ExpectedSpace, LoadResult, PersistedRow, StoreHeader } from "./types.js";

const MAGIC = Buffer.from("SHM1", "ascii");
export const WRONG_KEY_REASON = "decryption/authentication failed (wrong key or tampered file)";

const ERASED_MAGIC = Buffer.from("SHME", "ascii");
const ERASED_KIND = "erased-entries";
export const MAX_ERASED_RECORD_BYTES = 16 * 1024 * 1024;
const OWED_MAGIC = Buffer.from("SHMO", "ascii");
const OWED_KIND = "host-owed";
const IV_LEN = 12;
const TAG_LEN = 16;
const KEY_LEN = 32;
const MAX_HEADER_LEN = 64 * 1024;

export type ErasedLoad =
  | { readonly state: "absent"; readonly legacy?: "another tenant's" }
  | { readonly state: "invalid"; readonly reason: string; readonly newerFormat?: number; readonly foreignTenant?: true; readonly legacy?: "unattributable"; readonly mayBeGood?: true }
  | { readonly state: "loaded"; readonly payload: Buffer; readonly legacy?: string };

export type HostOwedOpen =
  | { readonly state: "opened"; readonly payload: Buffer }
  | { readonly state: "newer"; readonly formatVersion: number }
  | { readonly state: "refused"; readonly reason: string };

export interface HostOwedCipher {
  seal(payload: Uint8Array): Promise<Uint8Array>;
  open(file: Uint8Array): Promise<HostOwedOpen>;
}

export interface EncryptedIndexStoreConfig {
  readonly dir: string;
  readonly tenantId?: string;
  readonly keyBytes?: Uint8Array;
}

export class EncryptedIndexStore {
  readonly tenantId: string;
  readonly dir: string;
  private readonly injectedKey: Buffer | undefined;
  private cachedKey: Buffer | undefined;
  private keyInFlight: Promise<Buffer> | undefined;
  private orphansRemoved = 0;
  private orphanFailures = 0;

  constructor(cfg: EncryptedIndexStoreConfig) {
    this.dir = requireDir("EncryptedIndexStore", cfg.dir);
    assertStateDir("EncryptedIndexStore", this.dir);
    this.tenantId = cfg.tenantId ?? "local";
    if (cfg.keyBytes !== undefined) {
      if (cfg.keyBytes.length !== KEY_LEN) {
        throw new Error(`keyBytes must be ${KEY_LEN} bytes, got ${cfg.keyBytes.length}`);
      }
      this.injectedKey = Buffer.from(cfg.keyBytes);
    }
  }

  get filePath(): string {
    return join(this.dir, "index.v1.enc");
  }

  get keyPath(): string {
    return join(this.dir, "index.key");
  }

  get erasedPath(): string {
    return tenantFilePath(this.dir, "erased.v1.", this.tenantId, ".enc");
  }

  get legacyErasedPath(): string {
    return join(this.dir, "erased.v1.enc");
  }

  async loadErased(): Promise<ErasedLoad> {
    const own = await this.readErasedFile(this.erasedPath);
    if (own.state !== "absent") return own;
    const legacy = await this.readErasedFile(this.legacyErasedPath);
    if (legacy.state === "absent") return legacy;
    if (legacy.state === "loaded") {
      try {
        await rename(this.legacyErasedPath, this.erasedPath);
        return { ...legacy, legacy: "moved" };
      } catch (e) {
        return { ...legacy, legacy: `read, not moved (${(e as NodeJS.ErrnoException)?.code ?? "error"})` };
      }
    }
    if (legacy.foreignTenant === true) return { state: "absent", legacy: "another tenant's" };
    return { state: "invalid", reason: `the fixed-name record does not authenticate under this tenant (${legacy.reason}): left as it is`, legacy: "unattributable", ...(legacy.mayBeGood === true ? { mayBeGood: true as const } : {}) };
  }

  private async readErasedFile(path: string): Promise<ErasedLoad> {
    assertStateDir("EncryptedIndexStore", this.dir);
    let file: Buffer;
    try {
      const st = await stat(path);
      if (st.size > MAX_ERASED_RECORD_BYTES + MAX_HEADER_LEN + 64) return { state: "invalid", reason: `larger than ${MAX_ERASED_RECORD_BYTES} bytes`, mayBeGood: true };
      file = await readFile(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return { state: "absent" };
      return { state: "invalid", reason: `unreadable: ${(e as NodeJS.ErrnoException)?.code ?? "error"}`, mayBeGood: true };
    }
    const env = parseEnvelope(file, ERASED_MAGIC);
    if (typeof env === "string") return { state: "invalid", reason: env };
    const h = env.header as { formatVersion?: unknown; kind?: unknown; tenantId?: unknown } | null;
    if (typeof h !== "object" || h === null) return { state: "invalid", reason: "header not an object" };
    if (h.formatVersion !== 1) {
      const newer = typeof h.formatVersion === "number" && Number.isSafeInteger(h.formatVersion) && h.formatVersion > 1;
      return { state: "invalid", reason: `unsupported formatVersion ${String(h.formatVersion)}`, ...(newer ? { newerFormat: h.formatVersion as number } : {}) };
    }
    if (h.kind !== ERASED_KIND) return { state: "invalid", reason: "not an erased-entry record" };
    if (h.tenantId !== this.tenantId) return { state: "invalid", reason: "tenant mismatch", foreignTenant: true };
    let key: Buffer;
    try {
      key = await this.getKey();
    } catch {
      return { state: "invalid", reason: "the store key could not be read", mayBeGood: true };
    }
    const payload = openEnvelope(key, env);
    if (payload === undefined) return { state: "invalid", reason: WRONG_KEY_REASON };
    return { state: "loaded", payload };
  }

  async saveErased(payload: Uint8Array): Promise<void> {
    if (payload.byteLength > MAX_ERASED_RECORD_BYTES) throw new Error(`refusing to persist the erased-entry record: ${payload.byteLength} B, over the ${MAX_ERASED_RECORD_BYTES} B it can be read back at`);
    const key = await this.getKey();
    const headerBytes = Buffer.from(JSON.stringify({ formatVersion: 1, kind: ERASED_KIND, tenantId: this.tenantId }), "utf8");
    if (headerBytes.length > MAX_HEADER_LEN) throw new Error(`refusing to persist the erased-entry record: header is ${headerBytes.length} B, over the ${MAX_HEADER_LEN} B this store can read back`);
    await this.atomicWrite(this.erasedPath, sealEnvelope(key, ERASED_MAGIC, headerBytes, Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength)));
  }

  hostOwedCipher(): HostOwedCipher {
    return {
      seal: async (payload) => {
        const key = await this.getKey();
        const headerBytes = Buffer.from(JSON.stringify({ formatVersion: 1, kind: OWED_KIND, tenantId: this.tenantId }), "utf8");
        if (headerBytes.length > MAX_HEADER_LEN) throw new Error(`refusing to persist the owed-id log: header is ${headerBytes.length} B, over the ${MAX_HEADER_LEN} B this store can read back`);
        return sealEnvelope(key, OWED_MAGIC, headerBytes, Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength));
      },
      open: async (file) => {
        const env = parseEnvelope(Buffer.from(file.buffer, file.byteOffset, file.byteLength), OWED_MAGIC);
        if (typeof env === "string") return { state: "refused", reason: env };
        const h = env.header as { formatVersion?: unknown; kind?: unknown; tenantId?: unknown } | null;
        if (typeof h !== "object" || h === null) return { state: "refused", reason: "header not an object" };
        if (h.formatVersion !== 1) {
          const v = h.formatVersion;
          return typeof v === "number" && Number.isSafeInteger(v) && v > 1 ? { state: "newer", formatVersion: v } : { state: "refused", reason: `unsupported formatVersion ${String(v)}` };
        }
        if (h.kind !== OWED_KIND) return { state: "refused", reason: "not an owed-id log" };
        if (h.tenantId !== this.tenantId) return { state: "refused", reason: "tenant mismatch" };
        const payload = openEnvelope(await this.getKey(), env);
        return payload === undefined ? { state: "refused", reason: WRONG_KEY_REASON } : { state: "opened", payload };
      },
    };
  }

  async load(expect: ExpectedSpace): Promise<LoadResult> {
    assertStateDir("EncryptedIndexStore", this.dir);
    let file: Buffer;
    try {
      file = await readFile(this.filePath);
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return { state: "absent" };
      return { state: "invalid", reason: `unreadable: ${String(e)}` };
    }

    const env = parseEnvelope(file, MAGIC);
    if (typeof env === "string") return { state: "invalid", reason: env };
    const header = env.header as StoreHeader;
    if (typeof header !== "object" || header === null) return { state: "invalid", reason: "header not JSON" };
    if (header.formatVersion !== 1) {
      return { state: "invalid", reason: `unsupported formatVersion ${String(header.formatVersion)}` };
    }
    if (header.tenantId !== this.tenantId) {
      return { state: "invalid", reason: `tenant mismatch: file "${header.tenantId}" vs store "${this.tenantId}"` };
    }
    if (header.modelId !== expect.modelId || header.dim !== expect.dim) {
      return {
        state: "invalid",
        reason: `model space mismatch: file ${header.modelId}/${header.dim} vs live ${expect.modelId}/${expect.dim}`,
      };
    }
    if (!Number.isInteger(header.count) || header.count < 0) {
      return { state: "invalid", reason: "bad header count" };
    }

    const key = await this.getKey();
    const payload = openEnvelope(key, env);
    if (payload === undefined) return { state: "invalid", reason: WRONG_KEY_REASON };

    const parsed = decodeRows(payload, header.dim);
    if (typeof parsed === "string") return { state: "invalid", reason: parsed };
    if (parsed.length !== header.count) {
      return { state: "invalid", reason: `row count ${parsed.length} != header count ${header.count}` };
    }
    return { state: "loaded", header, rows: parsed };
  }

  async save(rows: readonly PersistedRow[], space: ExpectedSpace): Promise<void> {
    const key = await this.getKey();
    const header: StoreHeader = {
      formatVersion: 1,
      modelId: space.modelId,
      dim: space.dim,
      count: rows.length,
      tenantId: this.tenantId,
      builtEpoch: Math.floor(Date.now() / 3_600_000),
    };
    const headerBytes = Buffer.from(JSON.stringify(header), "utf8");
    if (headerBytes.length > MAX_HEADER_LEN) {
      throw new Error(
        `refusing to persist index: header is ${headerBytes.length} B, over the ${MAX_HEADER_LEN} B this store can read back`,
      );
    }

    const payload = encodeRows(rows, space.dim);
    await this.atomicWrite(this.filePath, sealEnvelope(key, MAGIC, headerBytes, payload));
    await this.sweepOrphanTemps();
  }

  private async sweepOrphanTemps(): Promise<void> {
    try {
      const names = await readdir(this.dir);
      const r = await removeStaleTempsIn(this.dir, names, (target) => target === basename(this.filePath));
      this.orphansRemoved += r.removed;
      this.orphanFailures += r.failed;
    } catch {
      this.orphanFailures++;
    }
  }

  get orphanTempSweep(): { readonly removed: number; readonly failures: number } {
    return { removed: this.orphansRemoved, failures: this.orphanFailures };
  }

  async clear(): Promise<void> {
    await rm(this.filePath, { force: true });
  }

  private getKey(): Promise<Buffer> {
    if (this.injectedKey) return Promise.resolve(this.injectedKey);
    if (this.cachedKey) return Promise.resolve(this.cachedKey);
    try {
      assertStateDir("EncryptedIndexStore", this.dir);
    } catch (e) {
      return Promise.reject(e);
    }
    if (this.keyInFlight === undefined) {
      const p = this.readOrCreateKey();
      const done = (): void => {
        if (this.keyInFlight === p) this.keyInFlight = undefined;
      };
      this.keyInFlight = p;
      p.then(done, done);
    }
    return this.keyInFlight;
  }

  private async readOrCreateKey(): Promise<Buffer> {
    try {
      const raw = await readFile(this.keyPath);
      if (raw.length !== KEY_LEN) {
        throw new Error(
          `corrupt key file ${this.keyPath} (${raw.length} bytes, want ${KEY_LEN}). ` +
            `The store is a rebuildable cache: delete ${this.dir} to reset.`,
        );
      }
      const st = await stat(this.keyPath);
      if ((st.mode & 0o077) !== 0) await chmod(this.keyPath, 0o600);
      this.cachedKey = raw;
      return raw;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e;
    }
    const fresh = randomBytes(KEY_LEN);
    await this.atomicWrite(this.keyPath, fresh);
    this.cachedKey = fresh;
    return fresh;
  }

  private async atomicWrite(path: string, data: Buffer): Promise<void> {
    await ensureStateDir("EncryptedIndexStore", this.dir);
    await writeFileAtomic(path, data);
  }
}

interface Envelope {
  readonly headerBytes: Buffer;
  readonly header: unknown;
  readonly iv: Buffer;
  readonly tag: Buffer;
  readonly ciphertext: Buffer;
}

function parseEnvelope(file: Buffer, magic: Buffer): Envelope | string {
  if (file.length < magic.length + 4) return "truncated envelope";
  if (!file.subarray(0, magic.length).equals(magic)) return "bad magic";
  const headerLen = file.readUInt32LE(magic.length);
  if (headerLen === 0 || headerLen > MAX_HEADER_LEN) return `implausible header length ${headerLen}`;
  const headerStart = magic.length + 4;
  const ivStart = headerStart + headerLen;
  const ctStart = ivStart + IV_LEN + TAG_LEN;
  if (file.length < ctStart) return "truncated header/iv/tag";
  const headerBytes = file.subarray(headerStart, ivStart);
  let header: unknown;
  try {
    header = JSON.parse(headerBytes.toString("utf8"));
  } catch {
    return "header not JSON";
  }
  return { headerBytes, header, iv: file.subarray(ivStart, ivStart + IV_LEN), tag: file.subarray(ivStart + IV_LEN, ctStart), ciphertext: file.subarray(ctStart) };
}

function openEnvelope(key: Buffer, env: Envelope): Buffer | undefined {
  try {
    const d = createDecipheriv("aes-256-gcm", key, env.iv);
    d.setAAD(env.headerBytes);
    d.setAuthTag(env.tag);
    return Buffer.concat([d.update(env.ciphertext), d.final()]);
  } catch {
    return undefined;
  }
}

function sealEnvelope(key: Buffer, magic: Buffer, headerBytes: Buffer, payload: Buffer): Buffer {
  const iv = randomBytes(IV_LEN);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(headerBytes);
  const ciphertext = Buffer.concat([c.update(payload), c.final()]);
  const tag = c.getAuthTag();
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(headerBytes.length, 0);
  return Buffer.concat([magic, lenBuf, headerBytes, iv, tag, ciphertext]);
}

function encodeRows(rows: readonly PersistedRow[], dim: number): Buffer {
  const enc = new TextEncoder();
  const parts: Buffer[] = [];
  const countBuf = Buffer.alloc(4);
  countBuf.writeUInt32LE(rows.length, 0);
  parts.push(countBuf);
  for (const r of rows) {
    if (r.vec.length !== dim) {
      throw new Error(`row ${r.cellId}: vec dim ${r.vec.length} != ${dim} (fail-closed)`);
    }
    const idBytes = enc.encode(r.cellId);
    if (idBytes.length === 0 || idBytes.length > 0xffff) {
      throw new Error(`row cellId length ${idBytes.length} out of range`);
    }
    if (!/^[0-9a-f]{64}$/.test(r.sourceHashHex)) {
      throw new Error(`row ${r.cellId}: sourceHashHex is not a sha256 hex digest`);
    }
    if (!Number.isFinite(r.epoch)) {
      throw new Error(`row ${r.cellId}: epoch ${String(r.epoch)} is not finite`);
    }
    const nsBytes = enc.encode(r.namespace);
    if (nsBytes.length > 0xffff) throw new Error(`row ${r.cellId}: namespace too long`);
    if (!Number.isInteger(r.flags) || r.flags < 0 || r.flags > 0xff) {
      throw new Error(`row ${r.cellId}: flags ${r.flags} out of u8 range`);
    }
    const buf = Buffer.alloc(2 + idBytes.length + 32 + 8 + 2 + nsBytes.length + 1 + dim * 4);
    let o = 0;
    buf.writeUInt16LE(idBytes.length, o);
    o += 2;
    buf.set(idBytes, o);
    o += idBytes.length;
    buf.set(Buffer.from(r.sourceHashHex, "hex"), o);
    o += 32;
    buf.writeDoubleLE(r.epoch, o);
    o += 8;
    buf.writeUInt16LE(nsBytes.length, o);
    o += 2;
    buf.set(nsBytes, o);
    o += nsBytes.length;
    buf.writeUInt8(r.flags, o);
    o += 1;
    for (let i = 0; i < dim; i++) {
      buf.writeFloatLE(r.vec[i]!, o);
      o += 4;
    }
    parts.push(buf);
  }
  return Buffer.concat(parts);
}

function decodeRows(payload: Buffer, dim: number): PersistedRow[] | string {
  if (payload.length < 4) return "payload truncated (no row count)";
  const count = payload.readUInt32LE(0);
  let o = 4;
  const rows: PersistedRow[] = [];
  const dec = new TextDecoder("utf-8", { fatal: true });
  for (let i = 0; i < count; i++) {
    if (o + 2 > payload.length) return `row ${i}: truncated at cellIdLen`;
    const idLen = payload.readUInt16LE(o);
    o += 2;
    if (idLen === 0) return `row ${i}: empty cellId`;
    if (o + idLen + 32 + 8 + 2 > payload.length) return `row ${i}: truncated at cellId/hash/epoch`;
    let cellId: string;
    try {
      cellId = dec.decode(payload.subarray(o, o + idLen));
    } catch {
      return `row ${i}: cellId not UTF-8`;
    }
    o += idLen;
    const sourceHashHex = payload.subarray(o, o + 32).toString("hex");
    o += 32;
    const epoch = payload.readDoubleLE(o);
    o += 8;
    const nsLen = payload.readUInt16LE(o);
    o += 2;
    if (o + nsLen + 1 + dim * 4 > payload.length) return `row ${i}: truncated at namespace/vec`;
    let namespace: string;
    try {
      namespace = dec.decode(payload.subarray(o, o + nsLen));
    } catch {
      return `row ${i}: namespace not UTF-8`;
    }
    o += nsLen;
    const flags = payload.readUInt8(o);
    o += 1;
    const vec = new Float32Array(dim);
    for (let j = 0; j < dim; j++) {
      vec[j] = payload.readFloatLE(o);
      o += 4;
    }
    rows.push({ cellId, sourceHashHex, epoch, namespace, flags, vec });
  }
  if (o !== payload.length) return `trailing ${payload.length - o} bytes after last row`;
  return rows;
}
