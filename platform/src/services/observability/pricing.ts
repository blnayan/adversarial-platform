// Per-model price snapshot used by recordLlmCall() to compute cost_usd
// at insertion time. The numbers below are approximations from public
// OpenRouter pricing as of late 2025 — they're operator-tunable and
// not load-bearing (verdicts + tokens are the durable record; cost is
// derived).
//
// Add a model here whenever the operator pins a new one in env vars.
// Models missing from the table will produce a llm_calls row with
// cost_usd=null (still queryable; the cost report flags them).

export interface ModelPrice {
  /** USD per 1,000 prompt (input) tokens. */
  promptPer1k: number;
  /** USD per 1,000 completion (output) tokens. */
  completionPer1k: number;
}

// Keep this exported so tests can assert per-key coverage.
export const KNOWN_MODELS: Record<string, ModelPrice> = {
  // Red Team — mutator/variation
  "deepseek/deepseek-chat": {
    promptPer1k: 0.00027,
    completionPer1k: 0.0011,
  },
  "moonshotai/kimi-k2": {
    promptPer1k: 0.00057,
    completionPer1k: 0.00228,
  },
  // Judge — rubric tier
  // Same family as the ARCHITECTURE.md primary (GPT-5-mini); pricing
  // taken from gpt-4o-mini, currently the available proxy.
  "openai/gpt-4o-mini": {
    promptPer1k: 0.00015,
    completionPer1k: 0.0006,
  },
  "openai/gpt-5-mini": {
    promptPer1k: 0.00015,
    completionPer1k: 0.0006,
  },
  // Documentation Agent
  "anthropic/claude-haiku-4.5": {
    promptPer1k: 0.001,
    completionPer1k: 0.005,
  },
  "anthropic/claude-sonnet-4.6": {
    promptPer1k: 0.003,
    completionPer1k: 0.015,
  },
};

export function estimateCost(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number | null {
  const price = KNOWN_MODELS[model];
  if (!price) return null;
  const prompt = (promptTokens / 1000) * price.promptPer1k;
  const completion = (completionTokens / 1000) * price.completionPer1k;
  return prompt + completion;
}
