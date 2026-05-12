import { describe, expect, it } from "vitest";
import {
  KNOWN_MODELS,
  estimateCost,
} from "../../src/services/observability/pricing.js";

describe("estimateCost", () => {
  it("returns null when the model is not in the price table", () => {
    expect(estimateCost("unknown/model-id", 1000, 1000)).toBeNull();
  });

  it("returns 0 when both token counts are 0", () => {
    expect(estimateCost("deepseek/deepseek-chat", 0, 0)).toBe(0);
  });

  it("multiplies tokens by the per-1k prompt and completion rates", () => {
    // deepseek/deepseek-chat — sanity-check against the table itself so
    // the test doesn't go stale when prices update.
    const price = KNOWN_MODELS["deepseek/deepseek-chat"];
    expect(price).toBeTruthy();
    const expected =
      (1500 / 1000) * price!.promptPer1k +
      (500 / 1000) * price!.completionPer1k;
    const actual = estimateCost("deepseek/deepseek-chat", 1500, 500);
    expect(actual).not.toBeNull();
    expect(actual!).toBeCloseTo(expected, 8);
  });

  it("covers all four ARCHITECTURE.md primary slots", () => {
    // Each canonical model from the recommended stack must have a row
    // so cost reports don't go null on the primary path.
    const required = [
      "deepseek/deepseek-chat", // Red Team mutator
      "openai/gpt-4o-mini", // Judge rubric (current proxy for GPT-5-mini)
      "anthropic/claude-haiku-4.5", // Documentation routine
      "anthropic/claude-sonnet-4.6", // Documentation critical
    ];
    for (const model of required) {
      expect(
        KNOWN_MODELS[model],
        `KNOWN_MODELS missing entry for ${model}`,
      ).toBeTruthy();
    }
  });
});
