import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listedUnder, parseFrontmatter, unquote } from "../adapter/frontmatter.js";
import type { HeldBack } from "../adapter/markdown_dir_port.js";
import { EACH, OF, OR, PART, keyCalled, keyName, namesIn } from "./source_names.js";
import type { KnownErased } from "../saihm_client/cells_port.js";
import { writeFileAtomicSync } from "../store/atomic_write.js";

export const MADE_FROM_FILE = "made-from.json";
const AN_ID = /(?<![0-9a-z])(?:[0-9a-f]{64}|[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|office-msg-[0-9a-z]+)(?![0-9a-z])/gi;
const idOf = (written: string): string => (/^office/i.test(written) ? written : written.replace(/-/g, "")).toLowerCase();
const AWAY_MS = 30 * 24 * 3_600_000;
const A_DAY_MS = 24 * 3_600_000;
const AHEAD_MS = 3_600_000;
const MOST_KEPT = 200;
const MOST_NAMED = 100;
const NOTE = "note:", FREE = "free:", AS = "as:", VERSION = 1;
const NONE: readonly string[] = [];
function firstOf(ways: string, to: (name: string) => readonly string[]): { readonly by: number; readonly whole: boolean; readonly notes: readonly string[] } {
  for (const [by, way] of ways.split(OR).entries()) {
    const whole = !way.startsWith(PART), notes = to(whole ? way : way.slice(PART.length));
    if (notes.length > 0) return { by, whole, notes };
  }
  return { by: Infinity, whole: false, notes: NONE };
}

export function madeFrom(text: string): readonly string[] {
  const { frontmatter, metadata, sources } = parseFrontmatter(text), all = new Set<string>(), called = frontmatter.get("name") ?? "";
  for (const keys of [frontmatter, metadata]) for (const item of listedUnder({ keys }, "free_of")) for (const id of item.match(AN_ID) ?? []) all.add(FREE + idOf(id));
  for (const item of sources) {
    const ids = item.match(AN_ID) ?? [];
    for (const id of ids) all.add(idOf(id));
    if (ids.length > 0 && !/[\p{L}\p{N}]/u.test(item.replace(AN_ID, ""))) continue;
    for (const ways of namesIn(item, AN_ID)) all.add(NOTE + ways);
  }
  if (called.trim() !== "") all.add(AS + keyCalled(called));
  return [...all];
}
export function calledIn(text: string): readonly string[] {
  const end = /^\uFEFF?---/.test(text) ? text.indexOf("\n---", 3) : -1, name = end < 0 ? undefined : /^["']?name["']?[ \t]*:[ \t]*(.*\S)/im.exec(text.slice(0, end))?.[1];
  return name === undefined ? [] : [AS + keyCalled(unquote(name))];
}
export const namesSource = (from: readonly string[]): boolean => from.some((f) => !f.startsWith(FREE) && !f.startsWith(AS));

interface Known {
  readonly ids: Set<string>;
  readonly notes: ReadonlySet<string>;
  readonly free: ReadonlySet<string>;
  readonly as?: string;
  readonly away?: number;
}
function readFrom(from: readonly string[]): { readonly ids: Set<string>; readonly notes: Set<string>; readonly free: Set<string>; as?: string } {
  const said: ReturnType<typeof readFrom> = { ids: new Set(), notes: new Set(), free: new Set() };
  for (const f of from) {
    if (f.startsWith(NOTE)) said.notes.add(f.slice(NOTE.length));
    else if (f.startsWith(FREE)) said.free.add(f.slice(FREE.length));
    else if (f.startsWith(AS)) said.as = f.slice(AS.length);
    else said.ids.add(f);
  }
  return said;
}

interface Listed {
  has: ReadonlySet<string>;
  readonly gone: Set<string>;
  asOf?: string | undefined;
}

interface State {
  readonly version: number;
  readonly names: Readonly<Record<string, { readonly ids: readonly string[]; readonly notes?: readonly string[]; readonly free?: readonly string[]; readonly as?: string; readonly away?: string }>>;
  readonly erased: readonly string[];
  readonly lists: Readonly<Record<string, { readonly asOf?: string; readonly has: readonly string[]; readonly gone: readonly string[] }>>;
}

export interface MadeFromOptions {
  readonly home: string;
  readonly erased: KnownErased;
  readonly readOnly?: boolean;
  readonly now?: () => number;
  readonly onError?: (err: unknown) => void;
}

type Docs = readonly { readonly cellId: string; readonly from: readonly string[] }[];
export interface HeldNote {
  readonly note: string;
  readonly because: readonly string[];
  readonly through: readonly string[];
  readonly before: boolean;
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string"), sorted = (ids: Iterable<string>): string[] => [...ids].sort();
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const addTo = (to: Map<string, string[]>, key: string, one: string): void => void (to.get(key)?.push(one) ?? to.set(key, [one]));

export class MadeFrom implements HeldBack {
  private readonly names = new Map<string, Known>();
  private readonly erased = new Set<string>();
  private readonly lists = new Map<string, Listed>();
  private here: ReadonlySet<string> = new Set();
  private kept = false;
  private called = new Map<string, string[]>();
  private heard: ReadonlyMap<string, readonly string[]> = new Map();
  private led: ReadonlyMap<string, ReadonlyMap<string, { readonly by: number; readonly whole: boolean; readonly since: ReadonlyMap<string, number> }>> = new Map();
  private readonly now: () => number;
  private saved = "";
  private unsaved = false;
  private learned = 0;
  private heldAt: { readonly mark: string; readonly by: ReadonlyMap<string, ReadonlySet<string>> } | undefined;
  readonly damaged: boolean;
  notRead: string | undefined;

  constructor(private readonly o: MadeFromOptions) {
    this.now = o.now ?? Date.now;
    this.damaged = !this.load();
  }

  private load(): boolean {
    let text: string;
    this.notRead = undefined;
    try {
      text = readFileSync(join(this.o.home, MADE_FROM_FILE), "utf8");
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "error";
      if (code !== "ENOENT") this.notRead = code;
      return true;
    }
    try {
      const s = JSON.parse(text) as unknown;
      if (!isObject(s) || s["version"] !== VERSION || !strings(s["erased"]) || !isObject(s["names"]) || !isObject(s["lists"])) return false;
      const { names, erased, lists } = s as unknown as State;
      if (!Object.values(names).every((k) => isObject(k) && strings(k.ids) && strings(k.notes ?? []) && strings(k.free ?? [])) || !Object.values(lists).every((l) => isObject(l) && strings(l.has) && strings(l.gone))) return false;
      for (const [key, k] of Object.entries(names)) {
        const away = Date.parse(k.away ?? "");
        this.names.set(key, { ids: new Set(k.ids), notes: new Set(k.notes), free: new Set(k.free), ...(typeof k.as === "string" ? { as: k.as } : {}), ...(Number.isFinite(away) ? { away } : {}) });
      }
      for (const id of erased) this.erased.add(id);
      for (const [agent, l] of Object.entries(lists)) this.lists.set(agent, { has: new Set(l.has), gone: new Set(l.gone), ...(typeof l.asOf === "string" ? { asOf: l.asOf } : {}) });
      this.saved = this.namesNow();
      this.kept = true;
      this.nameThem();
      return true;
    } catch {
      return false;
    }
  }

  private namesNow(): string {
    return JSON.stringify(Object.fromEntries([...this.names].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, { ids, notes, free, as, away }]) => [key, {
      ids: sorted(ids), ...(notes.size > 0 ? { notes: sorted(notes) } : {}), ...(free.size > 0 ? { free: sorted(free) } : {}), ...(as !== undefined ? { as } : {}), ...(away !== undefined ? { away: new Date(away).toISOString() } : {}),
    }])), null, 1);
  }
  private save(): void {
    const names = this.namesNow();
    if (this.o.readOnly === true || this.notRead !== undefined || (!this.unsaved && names === this.saved) || !this.any) return;
    this.kept = true;
    this.unsaved = false;
    this.saved = names;
    const rest: Omit<State, "names"> = { version: VERSION, erased: sorted(this.erased), lists: Object.fromEntries([...this.lists].map(([agent, { has, gone, asOf }]) => [agent, { ...(asOf !== undefined ? { asOf } : {}), has: sorted(has), gone: sorted(gone) }])) };
    try {
      writeFileAtomicSync(join(this.o.home, MADE_FROM_FILE), `${JSON.stringify(rest, null, 1).slice(0, -2)},\n "names": ${names}\n}\n`);
    } catch (e) {
      this.o.onError?.(e);
    }
  }

  get unread(): string | undefined {
    return this.o.erased.failed;
  }

  get any(): boolean {
    return this.names.size > 0 || this.kept;
  }

  listed(ids: ReadonlySet<string>, agentIdHash: string, asOf?: string): void {
    const time = (at: string | undefined): number | undefined => (at === undefined || Date.parse(at) > this.now() + AHEAD_MS ? undefined : Date.parse(at));
    const its = this.lists.get(agentIdHash), at = time(asOf), last = time(its?.asOf);
    if (at !== undefined && last !== undefined && at < last) return;
    const gone = new Set(its?.gone);
    for (const id of its?.has ?? []) if (!ids.has(id)) gone.add(id);
    for (const id of gone) if (ids.has(id)) gone.delete(id);
    let moved = false;
    for (const [other, l] of this.lists) if (other !== agentIdHash) for (const id of l.gone) if (ids.has(id)) moved = l.gone.delete(id);
    const same = !moved && its !== undefined && its.has.size === ids.size && gone.size === its.gone.size && [...ids].every((id) => its.has.has(id));
    this.lists.set(agentIdHash, { has: same ? its.has : new Set(ids), gone, ...(at !== undefined ? { asOf } : {}) });
    if (same) return;
    this.learned++;
    this.unsaved = true;
    this.save();
  }

  private isErased(id: string): boolean {
    if (!this.erased.has(id) && this.o.erased.holds(id)) {
      this.erased.add(id);
      this.unsaved = true;
    }
    return this.erased.has(id) || this.unread !== undefined || [...this.lists.values()].some(({ gone }) => gone.has(id));
  }

  private namedBy(): Map<string, string[]> {
    const by = new Map<string, string[]>();
    for (const [key, { notes }] of this.names) for (const n of notes) addTo(by, n, key);
    return by;
  }
  private leads(name: string): readonly string[] {
    if (name.includes(EACH) || name.includes(OF)) {
      const each = name.split(EACH).map((ways) => firstOf(ways.replaceAll(OF, OR), (one) => this.leads(one)).notes);
      return each.every((its) => its.length > 0) ? [...new Set(each.flat())] : NONE;
    }
    const itself = this.here.has(name) || this.names.has(name), called = this.called.get(name), heard = this.heard.get(name);
    if (called === undefined && heard === undefined) return itself ? [name] : NONE;
    return [...new Set([...(itself ? [name] : []), ...(called ?? []), ...(heard ?? [])])];
  }
  private leadsFrom(key: string): (name: string) => readonly string[] {
    return (name) => {
      const its = this.leads(name);
      return its.includes(key) ? its.filter((n) => n !== key) : its;
    };
  }
  private nameThem(): void {
    this.called = new Map();
    for (const [key, { as }] of this.names) if (as !== undefined) addTo(this.called, as, key);
  }

  private *behind(key: string, id?: string): Iterable<Known> {
    const way = new Set([key]);
    for (const at of way) {
      const its = this.names.get(at);
      if (its === undefined || (id !== undefined && its.free.has(id))) continue;
      yield its;
      for (const n of its.notes) way.add(n);
    }
  }
  private restsOn(key: string, id: string): boolean {
    for (const { ids } of this.behind(key, id)) if (ids.has(id)) return true;
    return false;
  }
  private rootsOf(key: string): Set<string> {
    const all = new Set<string>(), freed = new Set<string>();
    for (const { ids, free } of this.behind(key)) {
      for (const id of ids) all.add(id);
      for (const id of free) freed.add(id);
    }
    for (const id of freed) if (all.has(id) && !this.restsOn(key, id)) all.delete(id);
    return all;
  }

  learn(docs: Docs, all: Iterable<string> = []): void {
    const here = new Map<string, ReturnType<typeof readFrom>>(), heard = new Map<string, string[]>();
    for (const { cellId, from } of docs) {
      const key = keyName(cellId), said = readFrom([...from]), its = here.get(key);
      if (its === undefined) here.set(key, said);
      else for (const what of ["ids", "notes", "free"] as const) for (const one of said[what]) its[what].add(one);
      if (said.as !== undefined && said.as !== key) addTo(heard, said.as, key);
    }
    this.here = new Set([...here.keys(), ...Array.from(all, keyName)]);
    this.heard = heard;
    const at = this.now(), was = this.led, led = new Map<string, Map<string, { readonly by: number; readonly whole: boolean; readonly since: Map<string, number> }>>(), now = new Map<string, Omit<ReturnType<typeof readFrom>, "notes"> & { readonly notes: Set<string> }>();
    for (const [key, said] of here) {
      const to = this.leadsFrom(key), before = was.get(key), known = this.names.get(key)?.notes, notes = new Set<string>(), its = new Map<string, { readonly by: number; readonly whole: boolean; readonly since: Map<string, number> }>();
      for (const ways of said.notes) {
        const { notes: first, ...how } = firstOf(ways, to), since = new Map<string, number>();
        for (const n of first) notes.add(n), since.set(n, before?.get(ways)?.since.get(n) ?? (known?.has(n) === true ? -Infinity : at));
        its.set(ways, { ...how, since });
      }
      if (its.size > 0) led.set(key, its);
      now.set(key, { ...said, notes });
    }
    this.led = led;
    const gaveWayOf = (key: string): ReadonlySet<string> => new Set([...(was.get(key) ?? [])].flatMap(([ways, { by, since }]) => {
      const now = led.get(key)?.get(ways);
      return now?.whole === true && now.by < by ? [...since].filter(([, from]) => at - from < A_DAY_MS).map(([n]) => n) : [];
    }));
    const by = this.namedBy();
    for (const [key, { notes }] of now) {
      const before = this.names.get(key)?.notes ?? new Set<string>(), left = [...before].filter((n) => !notes.has(n)), gaveWay = left.length > 0 ? gaveWayOf(key) : before;
      for (const n of left) if (!gaveWay.has(n)) this.leave(n, [key]);
    }
    for (const [key, { notes }] of now) for (const n of notes) if (this.names.get(n)?.notes !== undefined && !(by.get(n) ?? []).includes(key) && [...(now.get(n)?.free ?? [])].some((id) => !this.names.get(n)!.free.has(id))) {
      addTo(by, n, key);
      if (!this.names.has(key)) this.names.set(key, { ids: new Set(), notes: new Set(), free: new Set() });
    }
    for (const [key, { free }] of now) for (const id of free) if (this.names.get(key)?.free.has(id) === false && this.restsOn(key, id)) for (const other of by.get(key) ?? []) {
      const its = now.get(other);
      if (!this.names.get(other)!.free.has(id) || (its?.notes.has(key) === true && !its.free.has(id))) this.names.get(other)!.ids.add(id);
    }
    for (const [key, { ids, notes, free, as }] of now) {
      const all = new Set([...(this.names.get(key)?.ids ?? []), ...ids]);
      for (const id of free) all.delete(id);
      this.names.set(key, { ids: all, notes, free, ...(as !== undefined && as !== key ? { as } : {}) });
    }
    const rest = new Set([...this.names].filter(([, { ids }]) => ids.size > 0).map(([key]) => key)), since = this.namedBy();
    for (const key of rest) for (const other of since.get(key) ?? []) rest.add(other);
    for (const [key, its] of this.names) {
      if (!rest.has(key)) this.names.delete(key);
      else if ([...its.notes].some((n) => !rest.has(n))) this.names.set(key, { ...its, notes: new Set([...its.notes].filter((n) => rest.has(n))) });
    }
    this.nameThem();
    this.learned++;
  }
  private leave(key: string, to: readonly string[]): void {
    const ids = to.length === 0 ? [] : this.rootsOf(key);
    for (const other of to) for (const id of ids) if (!this.names.get(other)!.free.has(id)) this.names.get(other)!.ids.add(id);
  }

  private erasedOf(): string[] {
    const all = new Set<string>();
    for (const { ids } of this.names.values()) for (const id of ids) all.add(id);
    return [...all].filter((id) => this.isErased(id));
  }

  private held(): ReadonlyMap<string, ReadonlySet<string>> {
    const { unread } = this, mark = `${this.learned} ${this.o.erased.count ?? this.erasedOf().length} ${unread ?? ""}`;
    if (this.heldAt?.mark === mark) return this.heldAt.by;
    const named = this.namedBy(), first = new Map<string, string[]>(), held = new Map<string, Set<string>>(), met = new Map<string, string>();
    for (const [key, { ids }] of this.names) for (const id of ids) addTo(first, id, key);
    for (const [id, way] of first) {
      if (!this.isErased(id)) continue;
      for (let key = way.pop(); key !== undefined; key = way.pop()) {
        const its = held.get(key);
        if (unread !== undefined ? its !== undefined : met.get(key) === id || this.names.get(key)!.free.has(id)) continue;
        met.set(key, id);
        if (its === undefined) held.set(key, new Set([id]));
        else if (its.size < MOST_NAMED) its.add(id);
        for (const other of named.get(key) ?? []) way.push(other);
      }
    }
    this.heldAt = { mark, by: held };
    return held;
  }

  because(name: string, from: readonly string[]): readonly string[] {
    return this.why(name, from)?.because ?? [];
  }
  private why(name: string, from: readonly string[], held = this.held()): HeldNote | undefined {
    const key = keyName(name), its = this.names.get(key), said = readFrom(from), own = (ids: Iterable<string>): string[] => [...ids].filter((id) => !said.free.has(id) && this.isErased(id));
    const of = (notes: Iterable<string>): [note: string, ids: string[]][] => held.size === 0 ? [] : [...new Set(Array.from(notes).flatMap((ways) => firstOf(ways, this.leadsFrom(key)).notes))].map((n) => [n, [...(held.get(n) ?? [])].filter((id) => this.unread !== undefined || !said.free.has(id))]);
    const through = of(said.notes).filter(([, ids]) => ids.length > 0), now = new Set([...own(said.ids), ...through.flatMap(([, ids]) => ids)]), all = new Set([...now, ...own(its?.ids ?? []), ...of(its?.notes ?? []).flatMap(([, ids]) => ids)]);
    return all.size === 0 ? undefined : { note: name, because: [...all], through: through.map(([n]) => n), before: all.size > now.size };
  }

  readonly madeFrom = madeFrom;

  holds(cellId: string, from: readonly string[]): boolean {
    return this.because(cellId, from).length > 0;
  }

  among(docs: Docs): ReadonlySet<string> {
    if (this.notRead !== undefined) this.load();
    const at = this.now(), here = new Set(docs.map((d) => keyName(d.cellId)));
    if (docs.length > 0) for (const [key, its] of this.names) {
      if (its.away !== undefined || here.has(key)) continue;
      const ids = this.rootsOf(key);
      this.names.set(key, { ...its, ...(ids.size <= MOST_KEPT ? { ids, notes: new Set<string>() } : {}), away: at });
    }
    this.learn(docs);
    const over = [...this.names].filter(([, { away }]) => away !== undefined && at - away >= AWAY_MS).map(([key]) => key);
    if (over.length > 0) {
      const by = this.namedBy();
      for (const key of over) {
        const others = (by.get(key) ?? []).filter((other) => this.names.has(other));
        this.leave(key, others);
        for (const other of others) this.names.set(other, { ...this.names.get(other)!, notes: new Set([...this.names.get(other)!.notes].filter((n) => n !== key)) });
        this.names.delete(key);
      }
      this.nameThem();
      this.learned++;
    }
    const held = this.held(), shut = new Set(docs.filter((d) => this.why(d.cellId, d.from, held) !== undefined).map((d) => d.cellId));
    this.save();
    return shut;
  }

  version(): string {
    const erased = this.erasedOf().sort().join(" ");
    if (this.unsaved) this.save();
    return erased === "" ? "" : `|${createHash("sha256").update(erased).digest("base64url").slice(0, 16)}`;
  }

  heldOf(notes: readonly { readonly cellId: string; readonly text: string }[]): readonly HeldNote[] {
    const held = this.held();
    return notes.flatMap(({ cellId, text }) => this.why(cellId, madeFrom(text), held) ?? []);
  }

  private known(id: string): boolean {
    return this.lists.size === 0 || this.isErased(id) || [...this.lists.values()].some(({ has }) => has.has(id));
  }
  get unknown(): number {
    return [...this.names.values()].filter(({ ids, away }) => away === undefined && [...ids].some((id) => !this.known(id))).length;
  }
  unknownOf(notes: readonly { readonly cellId: string; readonly text: string }[]): readonly { readonly note: string; readonly ids: readonly string[] }[] {
    const known = this.known.bind(this);
    return notes.map(({ cellId, text }) => ({ note: cellId, ids: ((said) => [...said.ids].filter((id) => !said.free.has(id) && !known(id)))(readFrom(madeFrom(text))) })).filter(({ ids }) => ids.length > 0);
  }
}
