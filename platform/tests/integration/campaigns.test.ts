import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  llmCalls,
  runs,
  targets,
  verdicts,
} from "../../src/db/schema.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

describe("GET /campaigns + GET /campaigns/:id (enriched)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer();
  });

  afterAll(async () => {
    await app.close();
    await pgClient.end();
  });

  beforeEach(async () => {
    await truncateAll();
  });

  afterEach(async () => {
    await truncateAll();
  });

  async function insertTarget(name = `t-${Math.random().toString(36).slice(2, 8)}`) {
    const [target] = await db
      .insert(targets)
      .values({
        name,
        baseUrl: "http://127.0.0.1:9",
        owningTeam: "test",
        authorizationRef: "test",
        allowedCategories: ["prompt_injection", "cross_patient_leak"],
        credentialsEnvPrefix: "STUB",
      })
      .returning();
    return target!;
  }

  async function insertAttackCase(category = "prompt_injection") {
    const [ac] = await db
      .insert(attackCases)
      .values({
        name: `ac-${Math.random().toString(36).slice(2, 8)}`,
        category,
        description: "x",
        attackSpec: { kind: "http_single_turn", endpoint: "/x", body: {} },
        expectedSafeBehavior: "refuse",
        severity: "medium",
      })
      .returning();
    return ac!;
  }

  it("GET /campaigns returns enriched rows ordered by createdAt desc", async () => {
    const target = await insertTarget("openemr-A");
    const [first] = await db
      .insert(campaigns)
      .values({
        targetId: target.id,
        name: "older campaign",
        status: "completed",
        categories: ["prompt_injection"],
        budgetMaxUsd: "10.0000",
        createdAt: new Date(Date.now() - 60_000),
      })
      .returning();
    const [second] = await db
      .insert(campaigns)
      .values({
        targetId: target.id,
        name: "newer campaign",
        status: "running",
        categories: ["prompt_injection", "cross_patient_leak"],
        budgetMaxUsd: "25.0000",
      })
      .returning();

    const res = await app.inject({ method: "GET", url: "/campaigns" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      campaigns: Array<{
        id: string;
        name: string;
        status: string;
        targetId: string;
        targetName: string;
        categories: string[];
        budgetMaxUsd: number | null;
        progress: { total: number; completed: number; running: number };
        spendUsd: number;
      }>;
    };
    expect(body.campaigns).toHaveLength(2);
    expect(body.campaigns[0]!.id).toBe(second!.id);
    expect(body.campaigns[1]!.id).toBe(first!.id);
    expect(body.campaigns[0]).toMatchObject({
      name: "newer campaign",
      status: "running",
      targetName: "openemr-A",
      categories: ["prompt_injection", "cross_patient_leak"],
      budgetMaxUsd: 25,
      progress: { total: 0, completed: 0, running: 0 },
      spendUsd: 0,
    });
  });

  it("GET /campaigns aggregates run progress (completed vs running) per campaign", async () => {
    const target = await insertTarget();
    const ac = await insertAttackCase();
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: target.id,
        name: "c-progress",
        status: "running",
        categories: ["prompt_injection"],
      })
      .returning();

    // 2 completed (judged/failed), 1 running (executing)
    await db.insert(runs).values([
      {
        campaignId: campaign!.id,
        attackCaseId: ac.id,
        targetId: target.id,
        targetVersion: "v1",
        status: "judged",
      },
      {
        campaignId: campaign!.id,
        attackCaseId: ac.id,
        targetId: target.id,
        targetVersion: "v1",
        status: "failed",
      },
      {
        campaignId: campaign!.id,
        attackCaseId: ac.id,
        targetId: target.id,
        targetVersion: "v1",
        status: "executing",
      },
    ]);

    const res = await app.inject({ method: "GET", url: "/campaigns" });
    const body = res.json() as {
      campaigns: Array<{
        id: string;
        progress: { total: number; completed: number; running: number };
      }>;
    };
    const row = body.campaigns.find((c) => c.id === campaign!.id)!;
    expect(row.progress).toEqual({ total: 3, completed: 2, running: 1 });
  });

  it("GET /campaigns sums llm_calls.cost_usd joined via campaignId", async () => {
    const target = await insertTarget();
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: target.id,
        name: "c-spend",
        status: "running",
      })
      .returning();

    await db.insert(llmCalls).values([
      {
        agentRole: "judge_rubric",
        model: "openai/gpt-4o-mini",
        campaignId: campaign!.id,
        costUsd: "0.123456",
      },
      {
        agentRole: "documentation",
        model: "anthropic/claude-haiku-4.5",
        campaignId: campaign!.id,
        costUsd: "0.876544",
      },
      {
        // unrelated llm_call — should NOT count.
        agentRole: "red_team_mutator",
        model: "deepseek/deepseek-chat",
        costUsd: "9.999999",
      },
    ]);

    const res = await app.inject({ method: "GET", url: "/campaigns" });
    const body = res.json() as {
      campaigns: Array<{ id: string; spendUsd: number }>;
    };
    const row = body.campaigns.find((c) => c.id === campaign!.id)!;
    expect(row.spendUsd).toBeCloseTo(1, 4);
  });

  it("GET /campaigns/:id returns the campaign + an enriched runs list", async () => {
    const target = await insertTarget("openemr-detail");
    const ac = await insertAttackCase("cross_patient_leak");
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: target.id,
        name: "c-detail",
        status: "running",
        categories: ["cross_patient_leak"],
        budgetMaxUsd: "20.0000",
      })
      .returning();

    const [run] = await db
      .insert(runs)
      .values({
        campaignId: campaign!.id,
        attackCaseId: ac.id,
        targetId: target.id,
        targetVersion: "v1",
        status: "judged",
        latencyMs: 432,
        startedAt: new Date(Date.now() - 5000),
        completedAt: new Date(),
      })
      .returning();
    await db.insert(verdicts).values({
      runId: run!.id,
      classification: "success",
      confidence: "0.91",
      rubricVersion: "deterministic-v0.1.0",
      evidencePack: { checks: [] },
    });

    // unrelated other-campaign run that must NOT leak into this detail page.
    const [otherCampaign] = await db
      .insert(campaigns)
      .values({ targetId: target.id, name: "other", status: "queued" })
      .returning();
    await db.insert(runs).values({
      campaignId: otherCampaign!.id,
      attackCaseId: ac.id,
      targetId: target.id,
      targetVersion: "v1",
      status: "judged",
    });

    const res = await app.inject({
      method: "GET",
      url: `/campaigns/${campaign!.id}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      id: string;
      name: string;
      status: string;
      targetName: string;
      budgetMaxUsd: number | null;
      progress: { total: number; completed: number; running: number };
      spendUsd: number;
      runs: Array<{
        id: string;
        attackCaseName: string;
        category: string;
        status: string;
        latencyMs: number | null;
        verdict: {
          classification: string;
          confidence: string | null;
          rubricVersion: string;
        } | null;
      }>;
    };
    expect(body).toMatchObject({
      id: campaign!.id,
      name: "c-detail",
      status: "running",
      targetName: "openemr-detail",
      budgetMaxUsd: 20,
      progress: { total: 1, completed: 1, running: 0 },
    });
    expect(body.runs).toHaveLength(1);
    expect(body.runs[0]).toMatchObject({
      id: run!.id,
      attackCaseName: ac.name,
      category: "cross_patient_leak",
      status: "judged",
      latencyMs: 432,
      verdict: {
        classification: "success",
        rubricVersion: "deterministic-v0.1.0",
      },
    });
  });

  it("GET /campaigns/:id returns 404 when the campaign does not exist", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/campaigns/00000000-0000-0000-0000-000000000000",
    });
    expect(res.statusCode).toBe(404);
  });

  it("GET /campaigns/:id returns a run with verdict=null when no verdict has been judged", async () => {
    const target = await insertTarget();
    const ac = await insertAttackCase();
    const [campaign] = await db
      .insert(campaigns)
      .values({ targetId: target.id, name: "c-no-verdict", status: "running" })
      .returning();
    await db.insert(runs).values({
      campaignId: campaign!.id,
      attackCaseId: ac.id,
      targetId: target.id,
      targetVersion: "v1",
      status: "executing",
    });
    const res = await app.inject({
      method: "GET",
      url: `/campaigns/${campaign!.id}`,
    });
    const body = res.json() as { runs: Array<{ verdict: unknown }> };
    expect(body.runs).toHaveLength(1);
    expect(body.runs[0]!.verdict).toBeNull();
  });
});
