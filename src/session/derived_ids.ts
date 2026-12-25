import { FederatedReadPort } from "../saihm_client/federated_port.js";
import type { IndexEntry, SaihmReadPort } from "../saihm_client/types.js";
import { ruleCheckResult, type RuleCheckInput, type RuleCheckResult } from "../derived/store.js";
import { isDerivedLabel } from "../derived/codec.js";

export interface DerivedStoreWiring {
  readonly onSourceErased: (cellId: string) => void | Promise<void>;
  readonly cascade?: (cellId: string, why?: string, at?: string) => Promise<{ readonly forgotten: readonly string[] }>;
  noteOrders?(cellIds: readonly string[]): Promise<string>;
  readonly keepsOrders?: boolean;
  readonly lineageOf?: (cellId: string) => readonly string[] | undefined;
  readonly retirements?: () => ReadonlyMap<string, string>;
  list?(): Promise<readonly { readonly cellId: string; readonly sources: readonly { readonly cellId: string; readonly fingerprint?: string; readonly version?: string; readonly order?: string }[] }[]>;
  verify?(cellId: string): Promise<{ readonly status: string } | undefined>;
  ruleCheck?(input: RuleCheckInput): Promise<(RuleCheckResult & { readonly notRun?: string }) | undefined>;
  foundByMark?(index: readonly IndexEntry[]): readonly string[];
  watchOrders?(watcher: (cellIds: readonly string[], erased: boolean) => void): () => void;
}

export interface DerivedIdsStatus {
  readonly member: string | undefined;
  readonly how: "port" | "inferred" | "unresolved" | "ambiguous";
}

const ERASED_COPY = "a copy, under another federation member, of a summary the erase rule erased: the forget reached the store's own member only";

export function derivedInSessionIds(ds: DerivedStoreWiring, port: SaihmReadPort, known: (cellId: string) => boolean): { readonly store: DerivedStoreWiring; readonly status: () => DerivedIdsStatus | undefined } {
  if (!(port instanceof FederatedReadPort)) return { store: ds, status: () => undefined };
  const sep = port.separator;
  const tags = port.tags;
  const byPort = port.tagOf((ds as { readonly port?: unknown }).port);
  let member: string | undefined = byPort;
  let how: DerivedIdsStatus["how"] = byPort !== undefined ? "port" : "unresolved";
  const tagged = (id: string): boolean => tags.some((t) => id.startsWith(t + sep));
  let candidates: readonly string[] = [];
  let listed: readonly string[] = [];
  const decide = (found: ReadonlySet<string>): void => {
    if (found.size === 1) {
      member = [...found][0];
      how = "inferred";
    } else if (found.size > 1) {
      how = "ambiguous";
      candidates = [...found];
    }
  };
  const couldHold = (t: string): boolean => {
    const { issuer, port: own } = ds as { readonly issuer?: unknown; readonly port?: { readonly agentIdHash?: unknown } };
    const ours = [own?.agentIdHash, issuer].filter((id) => id !== undefined);
    const states = port.identityOf(t);
    if (states !== undefined && ours.length > 0 && !ours.includes(states)) return false;
    return how !== "ambiguous" || candidates.includes(t);
  };
  const unjudged = (index: readonly IndexEntry[]): string[] => {
    const ours = new Set(listed);
    for (const e of index) {
      if (!isDerivedLabel(e.label)) continue;
      const t = tags.find((x) => e.cellId.startsWith(x + sep));
      if (t === undefined) ours.add(e.cellId);
      else if (couldHold(t)) ours.add(e.cellId.slice(t.length + sep.length));
    }
    const indexed = new Set(index.map((e) => e.cellId));
    return [...ours].flatMap((id) => [id, ...tags.map((t) => t + sep + id)].filter((form) => indexed.has(form)));
  };
  const tellByPort = async (input: RuleCheckInput): Promise<void> => {
    const own = (ds as { readonly port?: { readonly readIndex?: unknown } }).port;
    const left = input.until - performance.now();
    if (typeof own?.readIndex !== "function" || left <= 0) return;
    const read = Promise.resolve().then(() => (own as { readIndex(): unknown }).readIndex());
    read.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((done) => {
      timer = setTimeout(() => done(undefined), left);
    });
    const theirs = await Promise.race([read, late]).catch(() => undefined).finally(() => clearTimeout(timer));
    if (!Array.isArray(theirs) || theirs.length === 0) return;
    const ownIds = new Set((theirs as readonly (IndexEntry | null)[]).flatMap((e) => (typeof e?.cellId === "string" ? [e.cellId] : [])));
    const matches = tags.filter((t) => {
      const under = new Set(input.index.filter((e) => e.cellId.startsWith(t + sep)).map((e) => e.cellId.slice(t.length + sep.length)));
      return under.size === ownIds.size && [...under].every((id) => ownIds.has(id));
    });
    if (matches.length === 1) {
      member = matches[0];
      how = "inferred";
    }
  };
  const failClosed = async (input: RuleCheckInput): Promise<RuleCheckResult & { readonly notRun: string }> => {
    const indexed = new Set(input.index.map((e) => e.cellId));
    const hidden = new Map<string, string>();
    const why = "the erase rule did not run: the federation member holding this summary could not be told";
    let unlisted: string | undefined;
    try {
      const left = Math.max(0, input.until - performance.now());
      const read = (async () => (await ds.list?.()) ?? [])();
      read.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new Error(`it did not answer by the check's deadline (${Math.round(left)} ms)`)), left);
      });
      const recs = await Promise.race([read, late]).finally(() => clearTimeout(timer));
      for (const r of recs) for (const t of tags) if (indexed.has(t + sep + r.cellId)) hidden.set(t + sep + r.cellId, why);
    } catch (e) {
      unlisted = e instanceof Error ? e.message : String(e);
    }
    for (const id of unjudged(input.index)) if (!hidden.has(id)) hidden.set(id, `${why}, and it is found by SHM's mark`);
    const told = how === "ambiguous" ? `they are found under ${candidates.join(", ")}, and the store's port is no member's` : "the store's port is no member's, and neither its records nor its port's index tell which";
    const notRun =
      `the federation member holding the derived store's summaries could not be told (${told})` +
      `${unlisted !== undefined ? `; the store's records could not be listed (${unlisted})` : ds.list === undefined ? "; the store lists no records" : ""}` +
      `: every summary the index marks as SHM's under a member that could be it (${tags.filter(couldHold).join(", ") || "none"}), a colleague's there too until it is known — every form of them is hidden (${hidden.size}), none judged or erased` +
      " — build the derived store on that member's own port object, the one given to the FederatedReadPort";
    return { hidden, served: new Set(), forgotten: [], gone: new Map(), missing: new Map(), failed: [], held: [], notRun };
  };
  const infer = (ownIds: Iterable<string>): void => {
    if (member !== undefined || how === "ambiguous") return;
    const found = new Set<string>();
    for (const id of ownIds) if (!tagged(id)) for (const t of tags) if (known(t + sep + id)) found.add(t);
    decide(found);
  };
  const toSession = (id: string): string => (member === undefined || tagged(id) ? id : member + sep + id);
  const toStore = (id: string): string => (member !== undefined && id.startsWith(member + sep) ? id.slice(member.length + sep.length) : id);
  const copiesIn = (indexed: ReadonlySet<string>, id: string): string[] => (tagged(id) ? [] : tags.filter((t) => t !== member && indexed.has(t + sep + id)).map((t) => t + sep + id));
  const storeView = (index: readonly IndexEntry[], own: string): IndexEntry[] => index.map((e) => (e.cellId.startsWith(own) ? { ...e, cellId: e.cellId.slice(own.length) } : { ...e, label: "" }));
  const formsOf = async (cellId: string): Promise<string[]> => {
    const bare = toStore(cellId);
    if (bare === cellId) return [cellId];
    if (ds.list === undefined) return [bare, cellId];
    const cited = new Set((await ds.list()).flatMap((r) => r.sources.map((s) => s.cellId)));
    return cited.has(cellId) ? (cited.has(bare) ? [bare, cellId] : [cellId]) : [bare];
  };
  const store: DerivedStoreWiring = {
    onSourceErased: async (cellId) => {
      for (const id of await formsOf(cellId)) await ds.onSourceErased(id);
    },
    ...(ds.cascade !== undefined
      ? {
          cascade: async (cellId: string, why?: string, at?: string) => {
            const forgotten: string[] = [];
            const failed: unknown[] = [];
            for (const id of await formsOf(cellId)) {
              try {
                forgotten.push(...(await ds.cascade!(id, why, at)).forgotten.map(toSession));
              } catch (e) {
                failed.push(e);
              }
            }
            if (failed.length > 0) throw failed.length === 1 ? failed[0] : new AggregateError(failed, `derived cascade of ${cellId}: ${failed.length} forms failed`);
            return { forgotten };
          },
        }
      : {}),
    ...(ds.keepsOrders !== undefined ? { keepsOrders: ds.keepsOrders } : {}),
    ...(ds.noteOrders !== undefined ? { noteOrders: (cellIds: readonly string[]) => ds.noteOrders!([...new Set(cellIds.flatMap((id) => [id, toStore(id)]))]) } : {}),
    ...(ds.lineageOf !== undefined
      ? {
          lineageOf: (cellId: string) => {
            if (member === undefined && how !== "ambiguous") {
              const found = new Set<string>();
              for (const t of tags) if (cellId.startsWith(t + sep) && ds.lineageOf!(cellId.slice(t.length + sep.length)) !== undefined) found.add(t);
              decide(found);
            }
            return ds.lineageOf!(toStore(cellId))?.map(toSession);
          },
        }
      : {}),
    ...(ds.retirements !== undefined ? { retirements: () => new Map([...ds.retirements!()].map(([src, by]) => [toSession(src), toSession(by)] as const)) } : {}),
    ...(ds.list !== undefined
      ? {
          list: async () => {
            const recs = await ds.list!();
            listed = recs.map((r) => r.cellId);
            infer(listed);
            return recs.map((r) => ({ ...r, cellId: toSession(r.cellId), sources: r.sources.map((s) => ({ ...s, cellId: toSession(s.cellId) })) }));
          },
        }
      : {}),
    ...(ds.verify !== undefined ? { verify: (cellId: string) => ds.verify!(toStore(cellId)) } : {}),
    ...(ds.ruleCheck !== undefined
      ? {
          ruleCheck: async (input: RuleCheckInput) => {
            if (member === undefined) await tellByPort(input);
            if (member === undefined) return failClosed(input);
            const own = member + sep;
            const r = await ds.ruleCheck!({
              index: storeView(input.index, own),
              listing: { complete: input.listing.complete, refused: input.listing.refused, commitment: (id: string) => input.listing.commitment(own + id), version: (id: string) => input.listing.version?.(own + id) },
              until: input.until,
              ...(input.readAt !== undefined ? { readAt: input.readAt } : {}),
            });
            if (r === undefined) return undefined;
            const keys = <V>(m: ReadonlyMap<string, V>): Map<string, V> => new Map([...m].map(([k, v]) => [toSession(k), v] as const));
            const indexed = new Set(input.index.map((e) => e.cellId));
            const hidden = keys(r.hidden);
            for (const [id, why] of r.hidden) if (!tagged(id)) for (const t of tags) if (t !== member && indexed.has(t + sep + id)) hidden.set(t + sep + id, why);
            for (const id of r.recordedErased ?? []) for (const c of copiesIn(indexed, id)) if (!hidden.has(c)) hidden.set(c, ERASED_COPY);
            const forms = (id: string): readonly string[] => [toSession(id), ...copiesIn(indexed, id)];
            return ruleCheckResult({
              hidden,
              served: new Set([...r.served].flatMap(forms)),
              forgotten: r.forgotten.map(toSession),
              notHeld: r.notHeld?.map(toSession),
              gone: keys(r.gone),
              missing: keys(r.missing),
              failed: r.failed.map((f) => ({ ...f, cellId: toSession(f.cellId) })),
              held: r.held.map(toSession),
              observedErased: (r.observedErased ?? []).flatMap(forms),
              unlisted: r.unlisted && new Map([...r.unlisted].flatMap(([id, of]) => forms(id).map((form) => [form, new Set([...of].flatMap(forms))] as const))),
              notFound: r.notFound?.map(toSession),
              foundById: r.foundById?.map(toSession),
              stillHeld: r.stillHeld?.map(toSession),
              notKept: r.notKept,
            });
          },
        }
      : {}),
    ...(ds.foundByMark !== undefined
      ? {
          foundByMark: (index: readonly IndexEntry[]) => {
            if (member === undefined) return unjudged(index);
            const indexed = new Set(index.map((e) => e.cellId));
            const found = ds.foundByMark!(storeView(index, member + sep)).flatMap((id) => [toSession(id), ...copiesIn(indexed, id)]);
            if (ds.lineageOf === undefined) return found;
            const copies = index.flatMap((e) => {
              const t = tags.find((x) => x !== member && e.cellId.startsWith(x + sep));
              return t !== undefined && ds.lineageOf!(e.cellId.slice(t.length + sep.length)) !== undefined ? [e.cellId] : [];
            });
            return [...new Set([...found, ...copies])];
          },
        }
      : {}),
    ...(ds.watchOrders !== undefined ? { watchOrders: (watcher: (cellIds: readonly string[], erased: boolean) => void) => ds.watchOrders!((ids, erased) => watcher(ids.flatMap((id) => (tagged(id) ? [id] : [id, ...tags.map((t) => t + sep + id)])), erased)) } : {}),
  };
  return { store, status: () => ({ member, how }) };
}

export function lineageInSessionIds(lookup: (cellId: string) => readonly string[] | undefined, port: SaihmReadPort): (cellId: string) => readonly string[] | undefined {
  if (!(port instanceof FederatedReadPort)) return lookup;
  const sep = port.separator;
  const tags = port.tags;
  return (cellId) => {
    const sources = lookup(cellId);
    const t = tags.find((tag) => cellId.startsWith(tag + sep));
    if (sources === undefined || t === undefined) return sources;
    return sources.map((src) => (tags.some((tag) => src.startsWith(tag + sep)) ? src : t + sep + src));
  };
}
