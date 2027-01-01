export const MOST_CANDIDATES = 200, MOST_PASSAGES = 200, MOST_HITS = 20, MOST_ITEMS = 20, LEAST_RECALL_TOKENS = 64, MOST_RECALL_TOKENS = 15_000;
export const MOST_TOKENS = 1280, LEAST_TOKENS = 450;

export interface ServiceLevers {
  readonly judge?: boolean;
  readonly candidates?: number;
  readonly fullText?: boolean;
  readonly passages?: number;
  readonly expand?: boolean;
  readonly keywords?: "all" | "rare";
  readonly threads?: boolean;
  readonly pointers?: boolean;
  readonly provenance?: boolean;
  readonly map?: boolean;
  readonly items?: number;
  readonly tokens?: number;
  readonly hits?: number;
  readonly recallTokens?: number;
}

export type RecipeName = "fast-and-lean" | "balanced" | "deep-recall" | "verbatim-archives" | "many-workstreams" | "compliance-first" | "fleet";

export interface ServiceRecipe {
  readonly name: RecipeName;
  readonly title: string;
  readonly does: string;
  readonly levers: ServiceLevers;
}

export const DEFAULT_RECIPE: RecipeName = "balanced";

export const SERVICE_RECIPES: readonly ServiceRecipe[] = [
  { name: "fast-and-lean", title: "Fast and lean", does: "the quickest answers in the fewest tokens", levers: { judge: false, candidates: 6, items: 1, tokens: 450, hits: 3, recallTokens: 400 } },
  { name: "balanced", title: "Balanced", does: "the usual one", levers: {} },
  { name: "deep-recall", title: "Deep recall", does: "reads full texts and follows pointers, for research and audits; slower", levers: { fullText: true, passages: 60, candidates: 60, expand: true, pointers: true, items: 4, tokens: 1280, hits: 10 } },
  { name: "verbatim-archives", title: "Verbatim archives", does: "rare words count for more, for transcripts kept word for word", levers: { keywords: "rare", fullText: true, passages: 30 } },
  { name: "many-workstreams", title: "Many workstreams", does: "keeps the notes of each workstream together and says where it stands", levers: { threads: true } },
  { name: "compliance-first", title: "Compliance first", does: "says when each note changed, what it was drawn from and what replaced it", levers: { provenance: true } },
  { name: "fleet", title: "Fleet", does: "says how many notes there are, which repeat others and how old they are", levers: { provenance: true, map: true } },
];

export class RecipeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecipeError";
  }
}

const letters = (s: string): string => s.toLowerCase().replace(/[^a-z]+/g, "");
const BY_LETTERS = new Map(SERVICE_RECIPES.map((r) => [letters(r.name), r]));

export function recipeOf(name: unknown): ServiceRecipe {
  const its = typeof name === "string" && name.length <= 100 ? BY_LETTERS.get(letters(name).replace(/recipe$/, "")) : undefined;
  if (its === undefined) throw new RecipeError(`no recipe ${typeof name === "string" ? JSON.stringify(name.slice(0, 100)) : "of that kind"}; there are ${SERVICE_RECIPES.map((r) => r.name).join(", ")}`);
  return its;
}

const whole = (lo: number, hi: number) => (v: unknown): string | undefined => (typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? undefined : `a whole number from ${lo} to ${hi}`);
const yesNo = (v: unknown): string | undefined => (typeof v === "boolean" ? undefined : "true or false");
const TAKES: { readonly [K in keyof Required<ServiceLevers>]: (v: unknown) => string | undefined } = {
  judge: yesNo,
  candidates: whole(1, MOST_CANDIDATES),
  fullText: yesNo,
  passages: whole(1, MOST_PASSAGES),
  expand: yesNo,
  keywords: (v) => (v === "all" || v === "rare" ? undefined : '"all" or "rare"'),
  threads: yesNo,
  pointers: yesNo,
  provenance: yesNo,
  map: yesNo,
  items: whole(1, MOST_ITEMS),
  tokens: whole(LEAST_TOKENS, MOST_TOKENS),
  hits: whole(1, MOST_HITS),
  recallTokens: whole(LEAST_RECALL_TOKENS, MOST_RECALL_TOKENS),
};
export const SERVICE_LEVERS = Object.keys(TAKES) as readonly (keyof ServiceLevers)[];

export function leversOf(raw: unknown): ServiceLevers {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new RecipeError("levers must be an object");
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(raw)) {
    const takes = Object.hasOwn(TAKES, name) ? TAKES[name as keyof ServiceLevers] : undefined;
    if (takes === undefined) throw new RecipeError(`no lever ${JSON.stringify(name.slice(0, 100))}; there are ${SERVICE_LEVERS.join(", ")}`);
    const wants = takes(value);
    if (wants !== undefined) throw new RecipeError(`the lever ${name} takes ${wants}`);
    out[name] = value;
  }
  return out as ServiceLevers;
}

export function leverTyped(text: string): ServiceLevers {
  const at = text.indexOf("="), name = at < 0 ? text : text.slice(0, at), value = at < 0 ? "on" : text.slice(at + 1);
  return leversOf({ [name]: /^(?:on|true|yes)$/i.test(value) ? true : /^(?:off|false|no)$/i.test(value) ? false : /^\d{1,9}$/.test(value) ? Number(value) : value });
}

export const leversIn = (recipe: ServiceRecipe, own: ServiceLevers = {}): ServiceLevers => ({ ...recipe.levers, ...own });
