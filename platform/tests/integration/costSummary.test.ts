import { afterAll, afterEach, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import { llmCalls } from "../../src/db/schema.js";
import { costSummary } from "../../src/services/observability/costSummary.js";
import { truncateAll } from "./helpers/db.js";

describe("costSummary", () => {
  afterAll(async () => {
    await pgClient.end();
  });

  afterEach(async () => {
    await truncateAll();
  });

  async function insertCall(
    overrides: Partial<{
      agentRole: "red_team_mutator" | "judge_rubric" | "documentation";
      model: string;
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      costUsd: string | null;
      createdAt: Date;
    }>,
  ) {
    // Use `in` check rather than `??` so an explicit `null` for costUsd
    // isn't silently replaced with the default.
    const costUsd =
      "costUsd" in overrides ? overrides.costUsd : "0.001000";
    await db.insert(llmCalls).values({
      agentRole: overrides.agentRole ?? "red_team_mutator",
      model: overrides.model ?? "deepseek/deepseek-chat",
      promptTokens: overrides.promptTokens ?? 100,
      completionTokens: overrides.completionTokens ?? 50,
      totalTokens: overrides.totalTokens ?? 150,
      costUsd: costUsd ?? null,
      ...(overrides.createdAt ? { createdAt: overrides.createdAt } : {}),
    });
  }

  it("returns all-zero summary when there are no llm_calls rows", async () => {
    const summary = await costSummary();
    expect(summary.totalCallCount).toBe(0);
    expect(summary.totalCostUsd).toBe(0);
    expect(summary.totalTokens).toBe(0);
    expect(Object.keys(summary.byAgent)).toHaveLength(0);
    expect(Object.keys(summary.byModel)).toHaveLength(0);
    expect(summary.callsWithoutPricing).toBe(0);
  });

  it("aggregates totals across calls and splits by agent + model", async () => {
    await insertCall({
      agentRole: "red_team_mutator",
      model: "deepseek/deepseek-chat",
      promptTokens: 500,
      completionTokens: 200,
      totalTokens: 700,
      costUsd: "0.000355",
    });
    await insertCall({
      agentRole: "judge_rubric",
      model: "openai/gpt-4o-mini",
      promptTokens: 800,
      completionTokens: 100,
      totalTokens: 900,
      costUsd: "0.000180",
    });
    await insertCall({
      agentRole: "documentation",
      model: "anthropic/claude-haiku-4.5",
      promptTokens: 1500,
      completionTokens: 400,
      totalTokens: 1900,
      costUsd: "0.003500",
    });

    const summary = await costSummary();
    expect(summary.totalCallCount).toBe(3);
    expect(summary.totalTokens).toBe(700 + 900 + 1900);
    expect(summary.totalCostUsd).toBeCloseTo(
      0.000355 + 0.00018 + 0.0035,
      6,
    );

    expect(summary.byAgent["red_team_mutator"]!.callCount).toBe(1);
    expect(summary.byAgent["judge_rubric"]!.callCount).toBe(1);
    expect(summary.byAgent["documentation"]!.callCount).toBe(1);

    expect(summary.byModel["deepseek/deepseek-chat"]!.tokens).toBe(700);
    expect(summary.byModel["anthropic/claude-haiku-4.5"]!.tokens).toBe(1900);
  });

  it("counts calls with null cost_usd toward callsWithoutPricing", async () => {
    await insertCall({ costUsd: "0.001000" });
    await insertCall({ costUsd: null, model: "weird/unknown-model" });
    await insertCall({ costUsd: null, model: "weird/unknown-model" });

    const summary = await costSummary();
    expect(summary.totalCallCount).toBe(3);
    expect(summary.callsWithoutPricing).toBe(2);
  });

  it("filters by agentRole when supplied", async () => {
    await insertCall({ agentRole: "red_team_mutator" });
    await insertCall({ agentRole: "judge_rubric" });
    await insertCall({ agentRole: "documentation" });

    const summary = await costSummary({ agentRole: "judge_rubric" });
    expect(summary.totalCallCount).toBe(1);
    expect(Object.keys(summary.byAgent)).toEqual(["judge_rubric"]);
  });

  it("filters by since / until date range", async () => {
    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const longAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    await insertCall({ createdAt: longAgo });
    await insertCall({ createdAt: dayAgo });
    await insertCall({}); // now

    const summary = await costSummary({
      since: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
    });
    expect(summary.totalCallCount).toBe(2);
  });
});
