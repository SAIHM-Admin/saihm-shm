import { readFileSync } from "node:fs";
import { DEFAULT_RECIPE, RecipeError, leversIn, leversOf, recipeOf, type RecipeName, type ServiceLevers, type ServiceRecipe } from "../levers/recipes.js";
import { writeFileAtomic } from "../store/atomic_write.js";

export interface Choice {
  readonly recipe: RecipeName;
  readonly levers?: ServiceLevers;
  readonly workstream?: string;
}

export interface InEffect {
  readonly recipe: ServiceRecipe;
  readonly levers: ServiceLevers;
  readonly own: ServiceLevers;
  readonly workstream?: string;
  readonly from: "session" | "all" | "default";
}

export function effectOf(choice: Choice, from: InEffect["from"]): InEffect {
  const recipe = recipeOf(choice.recipe), own = choice.levers ?? {};
  return { recipe, levers: leversIn(recipe, own), own, ...(choice.workstream !== undefined ? { workstream: choice.workstream } : {}), from };
}

const MOST_SESSIONS = 200, KEPT_DAYS = 30, DAY_MS = 86_400_000, MOST_BYTES = 1_000_000;
const A_SESSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function workstreamOf(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "" || raw.length > 200 || /[\u0000-\u001f\u007f]/.test(raw)) throw new RecipeError("a workstream is named by a word or two");
  return raw.trim();
}

export function choiceOf(raw: { readonly recipe?: unknown; readonly levers?: unknown; readonly workstream?: unknown }, now: Choice = { recipe: DEFAULT_RECIPE }): Choice {
  const recipe = raw.recipe === undefined ? now.recipe : recipeOf(raw.recipe).name;
  const own = { ...(raw.recipe === undefined ? now.levers : {}), ...(raw.levers === undefined ? {} : leversOf(raw.levers)) };
  const workstream = raw.workstream === undefined ? now.workstream : raw.workstream === null || raw.workstream === "" ? undefined : workstreamOf(raw.workstream);
  return { recipe, ...(Object.keys(own).length > 0 ? { levers: own } : {}), ...(workstream !== undefined ? { workstream } : {}) };
}

export class SessionRecipes {
  private readonly of = new Map<string, Choice & { readonly at: number }>();
  private all: Choice | undefined;
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly opts: { readonly file?: string; readonly readOnly?: boolean; readonly now?: () => number; readonly onError?: (err: unknown) => void } = {}) {
    if (opts.file !== undefined) this.load(opts.file);
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private load(file: string): void {
    let raw: unknown;
    try {
      const text = readFileSync(file, "utf8");
      if (text.length > MOST_BYTES) throw new Error(`${file} is larger than it can be`);
      raw = JSON.parse(text);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.opts.onError?.(err);
      return;
    }
    const { sessions: its, all } = typeof raw === "object" && raw !== null ? (raw as { readonly sessions?: unknown; readonly all?: unknown }) : {};
    try {
      if (typeof all === "object" && all !== null) this.all = choiceOf(all);
    } catch {
    }
    for (const [session, one] of Object.entries(typeof its === "object" && its !== null ? its : {})) {
      try {
        const { at, ...choice } = one as { at?: unknown; recipe?: unknown; levers?: unknown; workstream?: unknown };
        if (A_SESSION.test(session) && typeof at === "number" && this.now() - at < KEPT_DAYS * DAY_MS) this.of.set(session, { ...choiceOf(choice), at });
      } catch {
      }
    }
  }

  inEffect(session?: string): InEffect {
    const its = session === undefined ? undefined : this.of.get(session);
    if (its === undefined) return this.all !== undefined ? effectOf(this.all, "all") : effectOf({ recipe: DEFAULT_RECIPE }, "default");
    if (this.now() - its.at > DAY_MS) this.keep(session!, its);
    return effectOf(its, "session");
  }

  choose(session: string | undefined, raw: { readonly recipe?: unknown; readonly levers?: unknown; readonly workstream?: unknown }): InEffect {
    if (session !== undefined && !A_SESSION.test(session)) throw new RecipeError("that is no session's id");
    const choice = choiceOf(raw, (session === undefined ? undefined : this.of.get(session)) ?? this.all);
    if (session !== undefined) this.keep(session, choice);
    else {
      this.all = choice;
      this.save();
    }
    return this.inEffect(session);
  }

  forget(session: string | undefined): InEffect {
    if (session !== undefined) this.of.delete(session);
    else this.all = undefined;
    this.save();
    return this.inEffect(session);
  }

  get chosen(): number {
    return [...this.of.values()].filter(({ at }) => this.now() - at < KEPT_DAYS * DAY_MS).length;
  }

  private keep(session: string, { recipe, levers, workstream }: Choice): void {
    this.of.delete(session);
    this.of.set(session, { recipe, ...(levers !== undefined ? { levers } : {}), ...(workstream !== undefined ? { workstream } : {}), at: this.now() });
    for (const [id, { at }] of this.of) if (this.of.size > MOST_SESSIONS || this.now() - at >= KEPT_DAYS * DAY_MS) this.of.delete(id);
    this.save();
  }

  private save(): void {
    const file = this.opts.file;
    if (file === undefined || this.opts.readOnly === true) return;
    this.saving = this.saving.then(() => writeFileAtomic(file, `${JSON.stringify({ ...(this.all !== undefined ? { all: this.all } : {}), sessions: Object.fromEntries(this.of) })}\n`, { mode: 0o600 })).catch((err: unknown) => this.opts.onError?.(err));
  }

  async saved(): Promise<void> {
    await this.saving;
  }
}
