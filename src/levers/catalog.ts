import { SERVICE_LEVERS, SERVICE_RECIPES, type ServiceRecipe } from "./recipes.js";

export type LeverWhere = "openMemorySession" | "proactiveInjector" | "HostHookAdapter" | "runHostHook" | "CrossEncoderReranker";

export type LeverValue = boolean | number | string | readonly string[];

export type LeverAllowed =
  | { readonly kind: "boolean" }
  | { readonly kind: "enum"; readonly values: readonly string[] }
  | { readonly kind: "integer"; readonly min: number; readonly max?: number }
  | {
      readonly kind: "number";
      readonly min?: number;
      readonly minExclusive?: boolean;
      readonly max?: number;
      readonly maxExclusive?: boolean;
    }
  | { readonly kind: "list"; readonly of: readonly string[] }
  | { readonly kind: "literal"; readonly value: string | boolean }
  | { readonly kind: "oneOf"; readonly options: readonly LeverAllowed[] }
  | { readonly kind: "instance"; readonly of: string };

export interface Lever {
  readonly name: string;
  readonly where: LeverWhere;
  readonly type: string;
  readonly default: LeverValue | null;
  readonly allowed: LeverAllowed;
  readonly requires: readonly string[];
  readonly hotSwappable: boolean;
  readonly since: string;
  readonly tradeOff: string;
  readonly note?: string;
}

export interface RecipeSetting {
  readonly where: LeverWhere;
  readonly name: string;
  readonly value: LeverValue;
}

export interface LeverRecipe {
  readonly name: string;
  readonly purpose: string;
  readonly requires: readonly string[];
  readonly settings: readonly RecipeSetting[];
}

export interface LeverCatalog {
  readonly levers: readonly Lever[];
  readonly recipes: readonly LeverRecipe[];
  readonly service: { readonly recipes: readonly ServiceRecipe[]; readonly levers: readonly string[] };
}

const INDEX_BUILD_NOTE = "Read when the index is built, so a change takes a session reopen.";
const BUDGET_NOTE = "Set it inside budget next to maxItems; a budget passed to assemble replaces this whole budget.";
const ITEM_CAP_MAX_NOTE = "A larger value is held to the maximum: past it a reply costs more time for no more shown.";
const MORE_BYTES_NOTE =
  "None by default where the channel's maxBytes is set, since a cap that is set holds for all of a reply and such entries come within it; both together are held to the largest maxBytes.";
const BYTE_CAP_MAX_NOTE = "A larger value, and the number Infinity, is held to the maximum.";

const LEVERS = [
  {
    name: "reranker",
    where: "openMemorySession",
    type: "Reranker",
    default: null,
    allowed: { kind: "instance", of: "Reranker" },
    requires: [],
    hotSwappable: false,
    since: "0.1.0",
    tradeOff:
      "Reorders each query's retrieved pool with a reranking model, which adds scoring time to every query; the bundled local cross-encoder also loads its model on first use.",
    note: "Pass an object such as new CrossEncoderReranker(); a JSON setting cannot carry one.",
  },
  {
    name: "rerankK",
    where: "openMemorySession",
    type: "number",
    default: 30,
    allowed: { kind: "integer", min: 1 },
    requires: ["reranker"],
    hotSwappable: true,
    since: "0.1.0",
    tradeOff: "Sets how many retrieved memories the reranker scores per query; a wider pool scores more pairs, so each query takes longer.",
  },
  {
    name: "rerankOnBody",
    where: "openMemorySession",
    type: "boolean",
    default: false,
    allowed: { kind: "boolean" },
    requires: ["reranker"],
    hotSwappable: true,
    since: "0.1.0",
    tradeOff:
      "Off by default; turning it on has the reranker read a window of each candidate's body instead of its short label, which changes ranking and reads more text per query, so answers come slower.",
    note:
      "It fetches every candidate's body at query time, which is slow until the body cache is warm; a relevance floor chosen on label scores does not carry over to body scores.",
  },
  {
    name: "rerankBodyWindowChars",
    where: "openMemorySession",
    type: "number",
    default: 256,
    allowed: { kind: "integer", min: 1 },
    requires: ["reranker", "rerankOnBody"],
    hotSwappable: true,
    since: "0.1.0",
    tradeOff:
      "Sets how many characters of each body the reranker reads when body reranking is on; a longer window reads more text per candidate, so queries take longer.",
  },
  {
    name: "queryExpansion",
    where: "openMemorySession",
    type: "boolean",
    default: false,
    allowed: { kind: "boolean" },
    requires: [],
    hotSwappable: true,
    since: "0.2.0",
    tradeOff:
      "Off by default; turning it on runs a second retrieval for each query with words harvested from the first results added, which changes ranking and costs that second retrieval.",
  },
  {
    name: "queryExpansionN",
    where: "openMemorySession",
    type: "number",
    default: 10,
    allowed: { kind: "integer", min: 1 },
    requires: ["queryExpansion"],
    hotSwappable: true,
    since: "0.2.0",
    tradeOff: "Sets how many top first-pass results the expansion harvests words from; more results draw on a wider, looser set of words.",
  },
  {
    name: "queryExpansionM",
    where: "openMemorySession",
    type: "number",
    default: 10,
    allowed: { kind: "integer", min: 1 },
    requires: ["queryExpansion"],
    hotSwappable: true,
    since: "0.2.0",
    tradeOff:
      "Sets how many harvested words are added to the query; more words widen the second retrieval and move it further from the original wording.",
  },
  {
    name: "rrf.k",
    where: "openMemorySession",
    type: "number",
    default: 60,
    allowed: { kind: "number", min: 0, minExclusive: true },
    requires: [],
    hotSwappable: false,
    since: "0.1.0",
    tradeOff:
      "Sets the damping constant that fuses the keyword and meaning-based result lists; a larger value spreads weight more evenly between top and lower ranks.",
    note: "Read when the index is built, so a change takes a session reopen; the code does not check the value, so keep it positive.",
  },
  {
    name: "rrf.recencyTiebreak",
    where: "openMemorySession",
    type: "boolean",
    default: false,
    allowed: { kind: "boolean" },
    requires: [],
    hotSwappable: false,
    since: "0.1.0",
    tradeOff: "Off by default; turning it on breaks ties in the fused ranking in favor of newer memories, which changes ranking.",
    note: INDEX_BUILD_NOTE,
  },
  {
    name: "rrf.lexicalScoring",
    where: "openMemorySession",
    type: '"count" | "idf"',
    default: "count",
    allowed: { kind: "enum", values: ["count", "idf"] },
    requires: [],
    hotSwappable: false,
    since: "0.1.0",
    tradeOff:
      "Chooses how the keyword channel scores shared words, by plain count or weighted toward rare words; the weighted mode is off by default and changes ranking.",
    note: INDEX_BUILD_NOTE,
  },
  {
    name: "rrf.lexicalTermSelection",
    where: "openMemorySession",
    type: "number",
    default: 0,
    allowed: { kind: "number", min: 0, max: 1, maxExclusive: true },
    requires: [],
    hotSwappable: false,
    since: "0.7.0",
    tradeOff:
      "Off by default; a fraction above zero drops that share of the query's words, the ones most common across memory labels, from the keyword channel only, which removes memories matched only through those words and changes ranking.",
    note: "Read when the index is built, so a change takes a session reopen; a value outside the range turns it off.",
  },
  {
    name: "excludeNamespaces",
    where: "openMemorySession",
    type: "Namespace[]",
    default: [],
    allowed: {
      kind: "list",
      of: ["policy", "operational", "learning", "strategy", "comms", "reference", "feedback", "derived", "generic", "unknown"],
    },
    requires: [],
    hotSwappable: false,
    since: "0.1.0",
    tradeOff:
      "Keeps memories whose label category is listed out of the index entirely, so they cannot be retrieved or injected until the session is reopened without them.",
  },
  {
    name: "threadLifecycle",
    where: "openMemorySession",
    type: "boolean",
    default: false,
    allowed: { kind: "boolean" },
    requires: [],
    hotSwappable: true,
    since: "0.3.0",
    tradeOff:
      "Off by default; turning it on reorders each query's final pool by the thread, status and kind stamps in memory labels, which changes ranking, and changes nothing when no memory carries a stamp.",
    note: "Stamps come from the labels unless stampOf supplies them.",
  },
  {
    name: "threadJoin",
    where: "openMemorySession",
    type: "boolean",
    default: true,
    allowed: { kind: "boolean" },
    requires: ["threadLifecycle"],
    hotSwappable: true,
    since: "0.5.0",
    tradeOff:
      "Groups memories that share a thread next to the thread's top-ranked member, which can lift a lower-ranked member into view and push other memories down.",
  },
  {
    name: "threadDemote",
    where: "openMemorySession",
    type: 'false | "floor" | number',
    default: false,
    allowed: {
      kind: "oneOf",
      options: [
        { kind: "literal", value: false },
        { kind: "literal", value: "floor" },
        { kind: "integer", min: 1 },
      ],
    },
    requires: ["threadLifecycle"],
    hotSwappable: true,
    since: "0.5.0",
    tradeOff:
      "Off by default; turning it on sinks closed work items, either to the bottom of the pool or by a set number of places, which changes ranking.",
    note:
      "The bottom-of-pool mode ignores relevance; a number moves a closed work item down that many places, so choose it against how many results you show.",
  },
  {
    name: "threadPoolK",
    where: "openMemorySession",
    type: "number",
    default: 30,
    allowed: { kind: "integer", min: 1 },
    requires: ["threadLifecycle"],
    hotSwappable: true,
    since: "0.3.0",
    tradeOff:
      "Sets how deep into the pool the thread reorder reaches; a deeper pool lets the join lift members from further down, further past what is shown.",
    note: "With a reranker, a value above rerankK makes the session refuse to open unless allowThreadPoolWiderThanRerank is set.",
  },
  {
    name: "threadMaxGroup",
    where: "openMemorySession",
    type: "number",
    default: 5,
    allowed: { kind: "integer", min: 1 },
    requires: ["threadLifecycle"],
    hotSwappable: true,
    since: "0.3.0",
    tradeOff: "Caps how many members of one thread are grouped at its top-ranked member; the rest stay at their own rank.",
  },
  {
    name: "allowThreadPoolWiderThanRerank",
    where: "openMemorySession",
    type: "boolean",
    default: false,
    allowed: { kind: "boolean" },
    requires: ["threadLifecycle", "reranker"],
    hotSwappable: true,
    since: "0.5.0",
    tradeOff:
      "Permits a thread pool deeper than the reranker pool, which widens what the reranker scores on every query, so ranking changes even on memories without stamps.",
  },
  {
    name: "entitlementTimeoutMs",
    where: "openMemorySession",
    type: "number",
    default: 15_000,
    allowed: { kind: "number", min: 0, minExclusive: true },
    requires: [],
    hotSwappable: false,
    since: "0.30.0",
    tradeOff:
      "Sets how long each try of the account status check may take when the session opens; a longer wait tolerates a slow start of the account service, and a dead connection takes longer to report.",
    note: "In milliseconds; a value that is not a positive finite number makes opening the session fail.",
  },
  {
    name: "entitlementAttempts",
    where: "openMemorySession",
    type: "number",
    default: 3,
    allowed: { kind: "integer", min: 1, max: 10 },
    requires: [],
    hotSwappable: false,
    since: "0.40.0",
    tradeOff:
      "Sets how many times the account status check is tried when a try times out or fails; more tries ride out a slow first start, and a dead connection takes longer to report.",
    note: "An answer from the account service is never retried; a value outside the range makes opening the session fail.",
  },
  {
    name: "bodyConfig.recallConcurrency",
    where: "openMemorySession",
    type: "number",
    default: 4,
    allowed: { kind: "integer", min: 1 },
    requires: [],
    hotSwappable: false,
    since: "0.1.0",
    tradeOff: "Sets how many memory bodies may be fetched from the protocol at the same time; more fetches overlap, using more of the machine at once.",
  },
  {
    name: "refreshMs",
    where: "openMemorySession",
    type: "number",
    default: 60_000,
    allowed: { kind: "number", min: 0 },
    requires: [],
    hotSwappable: false,
    since: "0.40.0",
    tradeOff:
      "Sets the longest an open session goes without reading the index again; a shorter time shows changes and erasures made elsewhere sooner, and each read takes time in the background while the session is open.",
    note: "In milliseconds; zero turns the refresh off, and a negative number makes opening the session fail.",
  },
  {
    name: "openSettleMs",
    where: "openMemorySession",
    type: "number",
    default: 2_000,
    allowed: { kind: "number", min: 0 },
    requires: [],
    hotSwappable: false,
    since: "0.40.0",
    tradeOff:
      "Sets how long opening a session waits for the reads that settle derived memories whose sources changed while no session was open; a longer wait lets the first answers use the ones found unchanged, and opening takes longer when those reads are slow.",
    note: "In milliseconds; zero does not wait, and those derived memories are held back until their read returns; a negative number makes opening the session fail.",
  },
  {
    name: "relevanceFloor",
    where: "proactiveInjector",
    type: "number",
    default: null,
    allowed: { kind: "number" },
    requires: ["reranker"],
    hotSwappable: false,
    since: "0.1.0",
    tradeOff: "Lets proactive injection hold back candidates whose reranker score falls below this value, so a turn can inject fewer memories or none.",
    note: "Without a reranker it has no effect; a value chosen on label scores does not carry over to body reranking.",
  },
  {
    name: "cueTimeMs",
    where: "proactiveInjector",
    type: "number",
    default: null,
    allowed: { kind: "number", min: 0 },
    requires: ["reranker"],
    hotSwappable: false,
    since: "0.41.0",
    tradeOff: "Sets how long the parts of a text of several lines or many words may be asked one after another; a longer time asks more of them, and a shorter one answers sooner.",
    note: "In milliseconds, for a cue deriver that returns several cues; until each group has been asked once, three quarters more count, and the text as a whole comes last, if there is time left.",
  },
  {
    name: "budget.maxItems",
    where: "proactiveInjector",
    type: "number",
    default: 5,
    allowed: { kind: "integer", min: 0 },
    requires: [],
    hotSwappable: false,
    since: "0.1.0",
    tradeOff: "Caps how many memories one injection may carry; more items put more text into the context each turn, and zero injects nothing.",
    note: "A budget passed to assemble, as the host hook adapter does, replaces this whole budget.",
  },
  {
    name: "budget.maxChars",
    where: "proactiveInjector",
    type: "number",
    default: null,
    allowed: { kind: "integer", min: 1 },
    requires: [],
    hotSwappable: false,
    since: "0.1.0",
    tradeOff: "Caps the total characters one injection may carry; lower-ranked memories are dropped once the cap is reached.",
    note: BUDGET_NOTE,
  },
  {
    name: "budget.maxTokens",
    where: "proactiveInjector",
    type: "number",
    default: null,
    allowed: { kind: "integer", min: 1 },
    requires: [],
    hotSwappable: false,
    since: "0.9.0",
    tradeOff:
      "Caps the estimated tokens one injection may carry, counted with a rough character-based estimate unless you pass your model's tokenizer as tokenEstimate; lower-ranked memories are dropped at the cap.",
    note: BUDGET_NOTE,
  },
  {
    name: "turn.maxItems",
    where: "HostHookAdapter",
    type: "number",
    default: 2,
    allowed: { kind: "integer", min: 1, max: 1000 },
    requires: [],
    hotSwappable: false,
    since: "0.20.0",
    tradeOff: "Caps how many memories a prompt's hook reply may show; more items add more text to the conversation each turn.",
    note: ITEM_CAP_MAX_NOTE,
  },
  {
    name: "turn.maxBytes",
    where: "HostHookAdapter",
    type: "number",
    default: 4096,
    allowed: { kind: "integer", min: 1, max: 5120 },
    requires: [],
    hotSwappable: false,
    since: "0.38.4",
    tradeOff:
      "Caps the bytes a prompt's hook reply may add to the context; a long memory is cut to its head, and a lower-ranked one waits for a later turn when no useful head fits.",
    note: BYTE_CAP_MAX_NOTE,
  },
  {
    name: "turn.moreBytes",
    where: "HostHookAdapter",
    type: "number",
    default: 1024,
    allowed: { kind: "integer", min: 0, max: 1024 },
    requires: [],
    hotSwappable: false,
    since: "0.42.0",
    tradeOff:
      "So many bytes more a prompt's hook reply may add where a long memory has several entries that it can mean, such as last Friday's and next Friday's; without them only the likeliest is shown.",
    note: MORE_BYTES_NOTE,
  },
  {
    name: "turn.enabled",
    where: "HostHookAdapter",
    type: "boolean",
    default: true,
    allowed: { kind: "boolean" },
    requires: [],
    hotSwappable: false,
    since: "0.20.0",
    tradeOff: "Turning it off silences the per-prompt channel, so prompts get no proactive memories.",
  },
  {
    name: "action.maxItems",
    where: "HostHookAdapter",
    type: "number",
    default: 2,
    allowed: { kind: "integer", min: 1, max: 1000 },
    requires: [],
    hotSwappable: false,
    since: "0.20.0",
    tradeOff: "Caps how many standing-guidance memories a tool call's hook reply may show; more items add more text before each action.",
    note: ITEM_CAP_MAX_NOTE,
  },
  {
    name: "action.maxBytes",
    where: "HostHookAdapter",
    type: "number",
    default: 4096,
    allowed: { kind: "integer", min: 1, max: 5120 },
    requires: [],
    hotSwappable: false,
    since: "0.38.4",
    tradeOff:
      "Caps the bytes a tool call's hook reply may add to the context; a long memory is cut to its head, and a lower-ranked one waits when no useful head fits.",
    note: BYTE_CAP_MAX_NOTE,
  },
  {
    name: "action.moreBytes",
    where: "HostHookAdapter",
    type: "number",
    default: 1024,
    allowed: { kind: "integer", min: 0, max: 1024 },
    requires: [],
    hotSwappable: false,
    since: "0.42.0",
    tradeOff:
      "So many bytes more a tool call's hook reply may add where a long memory has several entries that it can mean, such as last Friday's and next Friday's; without them only the likeliest is shown.",
    note: MORE_BYTES_NOTE,
  },
  {
    name: "action.enabled",
    where: "HostHookAdapter",
    type: "boolean",
    default: true,
    allowed: { kind: "boolean" },
    requires: [],
    hotSwappable: false,
    since: "0.20.0",
    tradeOff: "Turning it off silences the pre-action channel, so tool calls get no standing guidance.",
    note: "The channel also stays silent until action.scope names which memories may fire there.",
  },
  {
    name: "action.cue.maxChars",
    where: "HostHookAdapter",
    type: "number",
    default: 600,
    allowed: { kind: "integer", min: 1 },
    requires: [],
    hotSwappable: false,
    since: "0.20.0",
    tradeOff:
      "Caps how much of a pending tool call's text becomes the search cue; a longer cue carries more of the call, a shorter one keeps only its start.",
  },
  {
    name: "action.cue.maxDepth",
    where: "HostHookAdapter",
    type: "number",
    default: 4,
    allowed: { kind: "integer", min: 0 },
    requires: [],
    hotSwappable: false,
    since: "0.20.0",
    tradeOff:
      "Sets how deep into a tool call's nested input the cue looks for text; deeper reaches more fields, shallower keeps to the top-level ones.",
  },
  {
    name: "overfetch",
    where: "HostHookAdapter",
    type: "number",
    default: 15,
    allowed: { kind: "integer", min: 1, max: 1000 },
    requires: [],
    hotSwappable: false,
    since: "0.20.0",
    tradeOff:
      "Sets how many candidates each hook turn retrieves before dropping the ones already shown, so a new memory below the item cap can still appear; a larger value retrieves more per turn.",
    note: ITEM_CAP_MAX_NOTE,
  },
  {
    name: "deadlineMs",
    where: "HostHookAdapter",
    type: "number",
    default: 1500,
    allowed: { kind: "integer", min: 1, max: 2147483646 },
    requires: [],
    hotSwappable: false,
    since: "0.40.0",
    tradeOff:
      "Sets how long one hook reply may take: a reply that would come later is not given and records nothing as shown, so its memories can appear on a later turn, while a longer deadline gives slow retrievals a chance; SHM's own hook client declares a timeout that still bounds every reply, but a client of your own that declares none can be sent a reply after it stopped waiting, with its memories recorded as shown though never seen, and its unfinished body can hold back requests that carry no send time for as long as the deadline.",
    note: "A value above the maximum, like the number Infinity in code, turns this deadline off, while a timeout the hook client declares still bounds the reply.",
  },
  {
    name: "windows",
    where: "HostHookAdapter",
    type: "number",
    default: 32,
    allowed: { kind: "integer", min: 1 },
    requires: [],
    hotSwappable: false,
    since: "0.20.0",
    tradeOff:
      "Sets how many context windows' shown-memory histories are kept at once; when a history is dropped, its memories may be shown again, never withheld.",
  },
  {
    name: "timeoutMs",
    where: "runHostHook",
    type: "number",
    default: 2000,
    allowed: { kind: "integer", min: 1, max: 600000 },
    requires: [],
    hotSwappable: false,
    since: "0.20.0",
    tradeOff:
      "Sets how long the hook command waits to read its input and, separately, for the service's reply before staying silent; a longer wait lets a slow reply through but can hold up the prompt.",
    note: "In milliseconds; the hook command takes it as --timeout-ms, and a larger value is held to the maximum.",
  },
  {
    name: "batchSize",
    where: "CrossEncoderReranker",
    type: "number",
    default: 32,
    allowed: { kind: "integer", min: 1 },
    requires: [],
    hotSwappable: false,
    since: "0.1.0",
    tradeOff:
      "Sets how many query and memory pairs the local reranker scores in one model call; larger batches hold more memory at once, smaller ones make more calls.",
  },
] as const satisfies readonly Lever[];

const RECIPES = [
  {
    name: "default",
    purpose:
      "The library defaults as shipped: no reranker, one retrieval per query, no thread reordering, and the host hook's built-in caps.",
    requires: [],
    settings: [],
  },
  {
    name: "reranked",
    purpose:
      "Reorders each query's pool with a cross-encoder and lets proactive injection hold back weak matches, with the reranker pool and relevance floor of the shipped production profile.",
    requires: ["reranker"],
    settings: [
      { where: "openMemorySession", name: "rerankK", value: 30 },
      { where: "proactiveInjector", name: "relevanceFloor", value: -9 },
    ],
  },
  {
    name: "fuller-text-per-query",
    purpose:
      "Has the reranker read a window of each memory's body instead of its short label, which reads more text per query so answers come slower; it sets no relevance floor, because a floor chosen on label scores does not carry over.",
    requires: ["reranker"],
    settings: [{ where: "openMemorySession", name: "rerankOnBody", value: true }],
  },
  {
    name: "keyword-heavy-notes",
    purpose:
      "Weights rare shared words more heavily in the keyword channel, for notes whose labels are cut-off text or exact terms; it is read when the index is built, so reopen the session to apply it.",
    requires: [],
    settings: [{ where: "openMemorySession", name: "rrf.lexicalScoring", value: "idf" }],
  },
] as const satisfies readonly LeverRecipe[];

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export const LEVER_CATALOG = deepFreeze({ levers: LEVERS, recipes: RECIPES, service: { recipes: SERVICE_RECIPES, levers: SERVICE_LEVERS } } as const satisfies LeverCatalog);
