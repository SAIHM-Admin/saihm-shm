import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { lstat, readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import type { IndexEntry, RecalledBody, SaihmReadPort, StoredText } from "../saihm_client/types.js";
import type { LifecycleStamp, StampLookup, StampSource } from "../retrieval/thread_lifecycle.js";
import { isDerivedLabel } from "../derived/codec.js";
import { wordsOf } from "../retrieval/words.js";
import { describeDocument, truncateCodePoints } from "./frontmatter.js";
import { storedText } from "../retrieval/inside.js";
import { asId } from "../retrieval/replaced.js";
import { hourlyEpoch } from "./epoch.js";
import { freshnessOf, markdownSelection, posInt, selectedFileMeta, selectsEntry, selectsSize, type MarkdownSelection, type SelectedFileMeta } from "./markdown_files.js";

const DEFAULTS = {
  labelChars: 120,
  recallCap: 200,
  tier: "file",
} as const;

const NOT_GIVEN: ReadonlySet<string> = new Set(["EACCES", "EPERM", "EIO"]);

export interface MarkdownDirPortOptions {
  readonly dir: string;
  readonly tenantId?: string;
  readonly extensions?: readonly string[];
  readonly exclude?: readonly string[];
  readonly labelChars?: number;
  readonly maxFileBytes?: number;
  readonly recallCap?: number;
  readonly heldBack?: HeldBack;
}

export interface HeldBack {
  madeFrom(body: string): readonly string[];
  holds(cellId: string, from: readonly string[]): boolean;
  among(docs: readonly { readonly cellId: string; readonly from: readonly string[]; readonly body?: string; readonly mtimeNs?: bigint; readonly ctimeNs?: bigint }[]): ReadonlySet<string>;
  version(): string;
}

export interface MarkdownDirStats {
  readonly files: number;
  readonly skippedTooLarge: number;
  readonly unreadable: readonly string[];
  readonly skippedVanished: number;
  readonly stamped: number;
  readonly dated: number;
}

interface ReadText extends Omit<SelectedFileMeta, "name"> {
  readonly body: string;
  readonly epoch: number;
}

interface Doc extends ReadText {
  readonly cellId: string;
  readonly file: string;
  readonly label: string;
  readonly body: string;
  readonly stored: StoredText;
  readonly epoch: number;
  readonly byteSize: number;
  readonly from: readonly string[];
}

export { freshnessOf, markdownSelection, selectedFileMeta, selectsEntry, selectsSize, type MarkdownSelection, type SelectedFileMeta } from "./markdown_files.js";

export type { StampSource } from "../retrieval/thread_lifecycle.js";

export class MarkdownDirPort implements SaihmReadPort, StampSource {
  readonly tenantId: string;
  readonly readsCurrent = true;
  private scansBegun = 0;
  private docsScan = 0;
  private readonly dir: string;
  private readonly selection: MarkdownSelection;
  private readonly labelChars: number;
  private readonly recallCap: number;
  private readonly heldBack: HeldBack | undefined;
  private docs: readonly Doc[] = [];
  private docOf: ReadonlyMap<string, Doc> = new Map();
  private seenSince = new Map<string, ReadText | undefined>();
  private stampMap = new Map<string, LifecycleStamp>();
  private typeMap = new Map<string, string>();
  private skippedTooLarge = 0;
  private unreadable: readonly string[] = [];
  private skippedVanished = 0;
  private datedCount = 0;

  constructor(opts: MarkdownDirPortOptions) {
    this.dir = opts.dir;
    this.tenantId = opts.tenantId ?? "local";
    this.selection = markdownSelection(opts);
    this.labelChars = posInt(opts.labelChars, DEFAULTS.labelChars);
    this.recallCap = posInt(opts.recallCap, DEFAULTS.recallCap);
    this.heldBack = opts.heldBack;
  }

  private fromOf(body: string): readonly string[] {
    return this.heldBack?.madeFrom(body) ?? [];
  }
  private held(cellId: string, from: readonly string[]): boolean {
    return from.length > 0 && this.heldBack?.holds(cellId, from) === true;
  }

  freshness(): string {
    return `${freshnessOf(selectedFileMeta(this.dir, this.selection))}${this.heldBack?.version() ?? ""}`;
  }

  readonly stampOf: StampLookup = (cellId: string): LifecycleStamp => this.stampMap.get(cellId) ?? {};
  readonly typeOf = (cellId: string): string | undefined => this.typeMap.get(cellId);
  private changedMap: ReadonlyMap<string, number> = new Map();
  readonly changedAt = (cellId: string): number | undefined => this.changedMap.get(cellId);

  readonly fileOf = (cellId: string): string | undefined => this.docOf.get(cellId)?.file;

  readonly shown = (cellId: string): boolean => { const doc = this.docOf.get(cellId); return doc === undefined || !this.held(cellId, doc.from); };

  readonly bodyNow = async (cellId: string): Promise<RecalledBody | undefined> => {
    const doc = this.docOf.get(cellId);
    const held = this.seenSince.has(cellId) ? this.seenSince.get(cellId) : doc;
    const file = doc?.file ?? `${cellId}${this.selection.extensions[0] ?? ".md"}`;
    if (file !== basename(file) || this.selection.exclude.has(file)) return undefined;
    const answer = (t: ReadText | undefined): RecalledBody | undefined => t && !this.held(cellId, this.fromOf(t.body)) ? { cellId, plaintext: t.body, epoch: t.epoch, tier: DEFAULTS.tier } : undefined;
    const { seenSince } = this;
    const seen = (t: ReadText | undefined): RecalledBody | undefined => {
      if (doc !== undefined) seenSince.set(cellId, t);
      return answer(t);
    };
    try {
      const path = join(this.dir, file);
      const st = await lstat(path, { bigint: true });
      if (!st.isFile() || !selectsSize(this.selection, Number(st.size))) return seen(undefined);
      if (held !== undefined && held.size === st.size && held.mtimeNs === st.mtimeNs && held.ctimeNs === st.ctimeNs && held.ino === st.ino) return answer(held);
      const body = await readFile(path, "utf8");
      const epoch = describeDocument(body, this.labelChars).epoch ?? hourlyEpoch(Number(st.mtimeMs));
      return seen({ body, epoch, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs, ino: st.ino });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const gone = (code === "ENOENT" || code === "ENOTDIR") && (await stat(this.dir).then((d) => d.isDirectory(), () => false));
      return gone ? seen(undefined) : answer(held);
    }
  };

  stamps(): ReadonlyMap<string, LifecycleStamp> {
    return this.stampMap;
  }

  get stats(): MarkdownDirStats {
    let stamped = 0;
    for (const s of this.stampMap.values()) {
      if (s.thread !== undefined || s.status !== undefined || s.kind !== undefined) stamped++;
    }
    return {
      files: this.docs.length,
      skippedTooLarge: this.skippedTooLarge,
      unreadable: this.unreadable,
      skippedVanished: this.skippedVanished,
      stamped,
      dated: this.datedCount,
    };
  }

  async readIndex(): Promise<IndexEntry[]> {
    const scan = ++this.scansBegun;
    const entries = await readdir(this.dir, { withFileTypes: true });
    const names = entries
      .filter((d) => selectsEntry(this.selection, d))
      .map((d) => d.name)
      .sort();

    const read: Doc[] = [];
    const stamps = new Map<string, LifecycleStamp>();
    const types = new Map<string, string>(), newer = new Map<string, string>();
    const seen = new Map<string, string>();
    const unreadable: string[] = [];
    let skipped = 0;
    let vanished = 0;
    let dated = 0;

    for (const name of names) {
      const path = join(this.dir, name);
      let st;
      try {
        st = await lstat(path, { bigint: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") {
          vanished++;
          continue;
        }
        throw e;
      }
      if (!st.isFile()) {
        vanished++;
        continue;
      }
      if (!selectsSize(this.selection, Number(st.size))) {
        skipped++;
        continue;
      }
      const cellId = stemOf(name);
      const prior = seen.get(cellId);
      if (prior !== undefined) {
        throw new Error(
          `MarkdownDirPort: "${name}" and "${prior}" both map to cellId "${cellId}" in ${this.dir} — ` +
            `rename one, or narrow \`extensions\``,
        );
      }
      seen.set(cellId, name);
      let text: string;
      try {
        text = await readFile(path, "utf8");
      } catch (e) {
        const { code } = e as NodeJS.ErrnoException;
        if (code !== "ENOENT" && !NOT_GIVEN.has(code ?? "")) throw e;
        seen.delete(cellId);
        if (code === "ENOENT") vanished++;
        else unreadable.push(name);
        continue;
      }
      const { label: begins, stamp, body, epoch: authored, docType, title, supersedes, supersededBy } = describeDocument(text, this.labelChars), called = calledOf(cellId);
      const label = title === undefined ? begins : titled(begins, title || called, this.labelChars);
      if (authored !== undefined) dated++;
      const before = this.docOf.get(cellId);
      read.push({
        cellId,
        file: name,
        label,
        body: text,
        stored: before?.body === text ? before.stored : storedText(cellId, text, { start: text.length - body.length, name: called }),
        epoch: authored ?? hourlyEpoch(Number(st.mtimeMs)),
        byteSize: Buffer.byteLength(text, "utf8"),
        from: before?.body === text ? before.from : this.fromOf(text),
        size: st.size,
        mtimeNs: st.mtimeNs,
        ctimeNs: st.ctimeNs,
        ino: st.ino,
      });
      stamps.set(cellId, supersededBy === undefined ? stamp : { ...stamp, replacedBy: asId(supersededBy) });
      for (const older of supersedes ?? []) if (asId(older) !== cellId) newer.set(asId(older), cellId);
      if (docType !== undefined) types.set(cellId, docType);
    }

    const newest = scan > this.docsScan, held = newest ? this.heldBack?.among(read) : undefined;
    const docs = this.heldBack === undefined ? read : read.filter((d) => (held !== undefined ? !held.has(d.cellId) : !this.held(d.cellId, d.from)));
    if (docs.length < read.length) {
      const shown = new Set(docs.map((d) => d.cellId));
      for (const map of [stamps, types]) for (const id of [...map.keys()]) if (!shown.has(id)) map.delete(id);
      for (const [old, by] of newer) if (!shown.has(by)) newer.delete(old);
    }
    for (const [id, stamp] of stamps) {
      const by = stamp.replacedBy ?? newer.get(id.replace(/\s+/g, "_"));
      if (by !== undefined) stamps.set(id, { ...stamp, replacedBy: by });
    }

    if (newest) {
      this.docsScan = scan;
      this.docs = docs;
      this.docOf = new Map(docs.map((d) => [d.cellId, d]));
      this.seenSince = new Map();
      this.stampMap = stamps;
      this.typeMap = types;
      this.changedMap = new Map(docs.map((d) => [d.cellId, hourlyEpoch(Number(d.mtimeNs / 1_000_000n))]));
      this.skippedTooLarge = skipped;
      this.unreadable = unreadable;
      this.skippedVanished = vanished;
      this.datedCount = dated;
    }

    return docs.map((d) => ({
      cellId: d.cellId,
      label: d.label,
      epoch: d.epoch,
      byteSize: d.byteSize,
      tier: DEFAULTS.tier,
      forgotten: false,
    }));
  }

  *texts(): Iterable<StoredText> {
    for (const { cellId, from, stored } of this.docs) if (!this.held(cellId, from)) yield stored;
  }

  async recallByQuery(query: string): Promise<RecalledBody[]> {
    const q = query.toLowerCase().trim();
    if (q === "") return [];
    const out: RecalledBody[] = [];
    for (const d of this.docs) {
      if (out.length >= this.recallCap) break;
      if (this.held(d.cellId, d.from)) continue;
      if (d.stored.low!.includes(q, d.stored.start) || d.label.toLowerCase().includes(q)) {
        out.push({ cellId: d.cellId, plaintext: d.body, epoch: d.epoch, tier: DEFAULTS.tier });
      }
    }
    return out;
  }
}

const calledOf = (stem: string): string =>
  stem.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, " ").split(/(?<!\d)[-_.\s]+|[-_.\s]+(?!\d)/).filter((w) => w !== "" && !/^(?![a-f]+\d+$|\d+[a-f]+$)(?:(?=.*\d)(?=.*[a-f])[0-9a-f]{7,}|\d{9,})$/i.test(w)).join(" ");

const ANY_NAME = new Set("readme index untitled note notes doc docs document page draft copy file memo new".split(" "));
const DATE = /^\d{4}[-_. ]?[01]\d(?:[-_. ]?[0-3]\d)?$/;
function titled(begins: string, title: string, most: number): string {
  const said = new Set(wordsOf(begins)), news = DATE.test(title) ? !begins.includes(title) : wordsOf(title).some((w) => !said.has(w) && !ANY_NAME.has(w));
  return isDerivedLabel(begins) || !/[\p{L}\p{N}]/u.test(begins) || !news ? begins : truncateCodePoints(`${title}: ${begins}`, most);
}

function stemOf(name: string): string {
  const ext = extname(name);
  return ext === "" ? name : name.slice(0, -ext.length);
}

export { hourlyEpoch } from "./epoch.js";

export interface StampedSource {
  readonly tag: string;
  readonly port: StampSource;
}

export function federatedStampOf(
  sources: readonly StampedSource[],
  opts: { readonly separator?: string } = {},
): StampLookup {
  const prefixed = federatedPrefixes("federatedStampOf", sources, opts.separator);
  return (cellId: string): LifecycleStamp => {
    for (const p of prefixed) {
      if (cellId.startsWith(p.prefix)) return p.port.stamps().get(cellId.slice(p.prefix.length)) ?? {};
    }
    return {};
  };
}

export interface TypedSource {
  readonly tag: string;
  readonly port: { typeOf(cellId: string): string | undefined };
}

export function federatedTypeOf(
  sources: readonly TypedSource[],
  opts: { readonly separator?: string } = {},
): (cellId: string) => string | undefined {
  const prefixed = federatedPrefixes("federatedTypeOf", sources, opts.separator);
  return (cellId: string): string | undefined => {
    for (const p of prefixed) {
      if (cellId.startsWith(p.prefix)) return p.port.typeOf(cellId.slice(p.prefix.length));
    }
    return undefined;
  };
}

function federatedPrefixes<P>(who: string, sources: readonly { readonly tag: string; readonly port: P }[], separator: string | undefined): { readonly prefix: string; readonly port: P }[] {
  const sep = separator ?? "::";
  if (sep.length === 0) throw new Error(`${who}: separator must be non-empty`);
  const seen = new Set<string>();
  for (const s of sources) {
    if (s.tag.length === 0) throw new Error(`${who}: source tag must be non-empty`);
    if (s.tag.includes(sep)) throw new Error(`${who}: source tag "${s.tag}" must not contain "${sep}"`);
    if (seen.has(s.tag)) throw new Error(`${who}: duplicate source tag "${s.tag}"`);
    seen.add(s.tag);
  }
  return sources.map((s) => ({ prefix: `${s.tag}${sep}`, port: s.port }));
}
