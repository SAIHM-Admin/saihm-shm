import type { Reranker, RerankCandidate } from "./types.js";
import { loadModelFiles, loadTransformers } from "../embed/transformers_runtime.js";

type Tokenizer = (text: string[], opts: unknown) => unknown;
type SeqModel = (inputs: unknown) => Promise<{ logits: { tolist(): number[][] } }>;

const MAX_QUERY_TOKENS = 380;

export function fitQuery(query: string, countTokens: (text: string) => number): string {
  const tokens = countTokens(query);
  if (tokens <= MAX_QUERY_TOKENS) return query;
  const half = Math.floor((query.length * MAX_QUERY_TOKENS) / tokens / 2);
  return `${query.slice(0, half)} ${query.slice(-half)}`;
}

export interface CrossEncoderConfig {
  readonly batchSize?: number;
}

export class CrossEncoderReranker implements Reranker {
  readonly modelId = "Xenova/ms-marco-MiniLM-L-6-v2";
  private readonly batchSize: number;
  private tok: Tokenizer | null = null;
  private model: SeqModel | null = null;

  constructor(cfg: CrossEncoderConfig = {}) {
    this.batchSize =
      Number.isFinite(cfg.batchSize) && (cfg.batchSize as number) >= 1
        ? Math.floor(cfg.batchSize as number)
        : 32;
  }

  private async load(): Promise<{ tokenizer: Tokenizer; model: SeqModel }> {
    if (this.tok && this.model) return { tokenizer: this.tok, model: this.model };
    const { lib, modelOptions } = await loadTransformers();
    const files = <T>(load: () => Promise<T>): Promise<T> => loadModelFiles(lib.env.cacheDir, this.modelId, load);
    const tokenizer = await files(() => lib.AutoTokenizer.from_pretrained(this.modelId));
    const model = await files(() => lib.AutoModelForSequenceClassification.from_pretrained(this.modelId, { dtype: "q8", ...modelOptions }));
    this.tok = tokenizer as unknown as Tokenizer;
    this.model = model as unknown as SeqModel;
    return { tokenizer: this.tok, model: this.model };
  }

  async score(query: string, candidates: readonly RerankCandidate[]): Promise<number[]> {
    if (candidates.length === 0) return [];
    const { tokenizer, model } = await this.load();
    const asked = fitQuery(query, (text) => (tokenizer([text], { add_special_tokens: false }) as { input_ids: { dims: number[] } }).input_ids.dims.at(-1) ?? 0);
    const scores: number[] = [];
    for (let i = 0; i < candidates.length; i += this.batchSize) {
      const batch = candidates.slice(i, i + this.batchSize);
      const inputs = tokenizer(
        batch.map(() => asked),
        { text_pair: batch.map((c) => c.text), padding: true, truncation: true },
      );
      const { logits } = await model(inputs);
      const rows = logits.tolist();
      for (const row of rows) {
        const logit = row[0];
        scores.push(typeof logit === "number" && Number.isFinite(logit) ? logit : Number.NEGATIVE_INFINITY);
      }
    }
    return scores;
  }
}
