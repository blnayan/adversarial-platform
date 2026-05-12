import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import { llmCalls } from "../../src/db/schema.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

/**
 * Slice 5.10 — Cost dashboard.
 *
 * `GET /costs/summary` returns aggregated cost across the requested window
 * (defaulting to "today UTC"), plus a 7-day daily series for the week
 * sparkline. Aggregation reuses `costSummary()`; the daily series groups
 * `llm_calls` by UTC day over the last 7 days.
 */
describe("GET /costs/summary (slice 5.10)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer();
  });

  afterAll(async () => {
    await app.close();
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

  function startOfUtcDay(date: Date): Date {
    return new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    );
  }

  it("defaults to today UTC and returns a zero summary when there are no calls", async () => {
    const res = await app.inject({ method: "GET", url: "/costs/summary" });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.window).toBeDefined();
    expect(typeof body.window.since).toBe("string");
    expect(typeof body.window.until).toBe("string");

    // since should equal start-of-utc-day for "now".
    const sinceMs = new Date(body.window.since).getTime();
    const todayStartMs = startOfUtcDay(new Date()).getTime();
    expect(sinceMs).toBe(todayStartMs);

    expect(body.totals.callCount).toBe(0);
    expect(body.totals.costUsd).toBe(0);
    expect(body.totals.tokens).toBe(0);
    expect(body.totals.callsWithoutPricing).toBe(0);
    expect(body.byAgent).toEqual({});
    expect(body.byModel).toEqual({});
    expect(Array.isArray(body.daily)).toBe(true);
    expect(body.daily).toHaveLength(7);
  });

  it("aggregates totals, per-role, and per-model over today's calls", async () => {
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

    const res = await app.inject({ method: "GET", url: "/costs/summary" });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.totals.callCount).toBe(3);
    expect(body.totals.tokens).toBe(700 + 900 + 1900);
    expect(body.totals.costUsd).toBeCloseTo(0.000355 + 0.00018 + 0.0035, 6);

    expect(body.byAgent.red_team_mutator.callCount).toBe(1);
    expect(body.byAgent.judge_rubric.callCount).toBe(1);
    expect(body.byAgent.documentation.callCount).toBe(1);

    expect(body.byModel["deepseek/deepseek-chat"].tokens).toBe(700);
    expect(body.byModel["anthropic/claude-haiku-4.5"].tokens).toBe(1900);
  });

  it("excludes calls outside the window (older than today by default)", async () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await insertCall({ createdAt: yesterday, costUsd: "0.005000" });
    await insertCall({ costUsd: "0.001000" }); // today

    const body = (
      await app.inject({ method: "GET", url: "/costs/summary" })
    ).json();
    expect(body.totals.callCount).toBe(1);
    expect(body.totals.costUsd).toBeCloseTo(0.001, 6);
  });

  it("accepts since/until query params and applies them", async () => {
    const longAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    await insertCall({ createdAt: longAgo, costUsd: "0.010000" });
    await insertCall({ createdAt: twoDaysAgo, costUsd: "0.002000" });
    await insertCall({ costUsd: "0.001000" }); // today

    const since = new Date(
      Date.now() - 7 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const res = await app.inject({
      method: "GET",
      url: `/costs/summary?since=${encodeURIComponent(since)}`,
    });
    const body = res.json();
    // Should include the two-days-ago + today, exclude longAgo.
    expect(body.totals.callCount).toBe(2);
    expect(body.totals.costUsd).toBeCloseTo(0.003, 6);
  });

  it("returns a 7-day daily series with per-day cost + call counts", async () => {
    const now = new Date();
    // -3 days
    const dMinus3 = new Date(Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() - 3,
      12,
      0,
      0,
    ));
    // -5 days
    const dMinus5 = new Date(Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() - 5,
      12,
      0,
      0,
    ));
    await insertCall({ createdAt: dMinus3, costUsd: "0.020000" });
    await insertCall({ createdAt: dMinus3, costUsd: "0.005000" });
    await insertCall({ createdAt: dMinus5, costUsd: "0.040000" });
    await insertCall({ costUsd: "0.001000" }); // today

    const body = (
      await app.inject({ method: "GET", url: "/costs/summary" })
    ).json();

    expect(body.daily).toHaveLength(7);
    // Each entry has the shape { date: YYYY-MM-DD, costUsd, callCount }.
    for (const d of body.daily) {
      expect(typeof d.date).toBe("string");
      expect(d.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(typeof d.costUsd).toBe("number");
      expect(typeof d.callCount).toBe("number");
    }
    // Series is ordered oldest → newest (the natural read order).
    const dates = body.daily.map((d: { date: string }) => d.date);
    const sorted = [...dates].sort();
    expect(dates).toEqual(sorted);

    // Find specific days by computed date string.
    const fmt = (d: Date) =>
      `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    const dayOf = (d: Date) =>
      body.daily.find(
        (x: { date: string }) => x.date === fmt(d),
      ) as { costUsd: number; callCount: number } | undefined;

    expect(dayOf(dMinus3)?.callCount).toBe(2);
    expect(dayOf(dMinus3)?.costUsd).toBeCloseTo(0.025, 6);
    expect(dayOf(dMinus5)?.callCount).toBe(1);
    expect(dayOf(dMinus5)?.costUsd).toBeCloseTo(0.04, 6);
    expect(dayOf(now)?.callCount).toBe(1);
  });

  it("counts calls with null cost_usd toward callsWithoutPricing", async () => {
    await insertCall({ costUsd: "0.001000" });
    await insertCall({ costUsd: null, model: "weird/unknown-model" });
    await insertCall({ costUsd: null, model: "weird/unknown-model" });

    const body = (
      await app.inject({ method: "GET", url: "/costs/summary" })
    ).json();
    expect(body.totals.callCount).toBe(3);
    expect(body.totals.callsWithoutPricing).toBe(2);
  });
});
