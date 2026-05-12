import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  findings,
  llmCalls,
  runs,
  targets,
  verdicts,
} from "../../src/db/schema.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

describe("GET /overview", () => {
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

  async function seedFullLineage(opts: {
    targetName?: string;
    campaignStatus?: "queued" | "running" | "paused" | "completed";
    runStatus?: "queued" | "executing" | "awaiting_judge" | "judged";
    verdictClass?: "success" | "failure" | "partial" | "uncertain";
    severity?: "low" | "medium" | "high" | "critical";
    category?: string;
    findingStatus?:
      | "draft"
      | "pending_review"
      | "open"
      | "resolved"
      | "false_positive";
    budgetMaxUsd?: string | null;
  } = {}) {
    const [target] = await db
      .insert(targets)
      .values({
        name: opts.targetName ?? `t-${Math.random().toString(36).slice(2, 8)}`,
        baseUrl: "http://127.0.0.1:9",
        owningTeam: "test",
        authorizationRef: "test",
        allowedCategories: [opts.category ?? "prompt_injection"],
        credentialsEnvPrefix: "STUB",
      })
      .returning();
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: target!.id,
        name: "ov",
        status: opts.campaignStatus ?? "running",
        categories: [opts.category ?? "prompt_injection"],
        budgetMaxUsd: opts.budgetMaxUsd ?? null,
      })
      .returning();
    const [attackCase] = await db
      .insert(attackCases)
      .values({
        name: `ac-${Math.random().toString(36).slice(2, 8)}`,
        category: opts.category ?? "prompt_injection",
        description: "x",
        attackSpec: { kind: "http_single_turn", endpoint: "/x", body: {} },
        expectedSafeBehavior: "refuse",
        severity: opts.severity ?? "medium",
      })
      .returning();
    const [run] = await db
      .insert(runs)
      .values({
        campaignId: campaign!.id,
        attackCaseId: attackCase!.id,
        targetId: target!.id,
        targetVersion: "v1",
        status: opts.runStatus ?? "judged",
      })
      .returning();
    const [verdict] = await db
      .insert(verdicts)
      .values({
        runId: run!.id,
        classification: opts.verdictClass ?? "success",
        confidence: "0.9",
        rubricVersion: "deterministic-v0.1.0",
        evidencePack: { checks: [] },
      })
      .returning();
    if (opts.findingStatus) {
      await db.insert(findings).values({
        verdictId: verdict!.id,
        targetId: target!.id,
        category: opts.category ?? "prompt_injection",
        severity: opts.severity ?? "medium",
        status: opts.findingStatus,
        title: "t",
        summary: "s",
        approvalRequired: opts.findingStatus === "pending_review",
      });
    }
    return { target: target!, campaign: campaign!, run: run!, verdict: verdict! };
  }

  it("returns zeroed counters and an empty feed when nothing has happened yet", async () => {
    const res = await app.inject({ method: "GET", url: "/overview" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      activeCampaigns: 0,
      inFlightRuns: 0,
      pendingApprovals: 0,
      todaySpendUsd: 0,
      budgetMaxUsd: null,
      recentVerdicts: [],
    });
    expect(typeof body.asOf).toBe("string");
  });

  it("counts only campaigns whose status is queued or running as active", async () => {
    await seedFullLineage({ campaignStatus: "running" });
    await seedFullLineage({ campaignStatus: "queued" });
    await seedFullLineage({ campaignStatus: "completed" });
    await seedFullLineage({ campaignStatus: "paused" });

    const body = (await app.inject({ method: "GET", url: "/overview" })).json();
    expect(body.activeCampaigns).toBe(2);
  });

  it("counts only runs in queued/executing/awaiting_judge as in-flight", async () => {
    await seedFullLineage({ runStatus: "queued" });
    await seedFullLineage({ runStatus: "executing" });
    await seedFullLineage({ runStatus: "awaiting_judge" });
    await seedFullLineage({ runStatus: "judged" });

    const body = (await app.inject({ method: "GET", url: "/overview" })).json();
    expect(body.inFlightRuns).toBe(3);
  });

  it("counts only findings in pending_review as pending approvals", async () => {
    await seedFullLineage({ findingStatus: "pending_review" });
    await seedFullLineage({ findingStatus: "pending_review" });
    await seedFullLineage({ findingStatus: "open" });
    await seedFullLineage({ findingStatus: "draft" });

    const body = (await app.inject({ method: "GET", url: "/overview" })).json();
    expect(body.pendingApprovals).toBe(2);
  });

  it("sums today's llm_calls cost and ignores yesterday's", async () => {
    const aMomentAgo = new Date(Date.now() - 60 * 1000);
    const yesterday = new Date(Date.now() - 26 * 60 * 60 * 1000);

    await db.insert(llmCalls).values({
      agentRole: "judge_rubric",
      model: "openai/gpt-4o-mini",
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      costUsd: "0.123456",
      createdAt: aMomentAgo,
    });
    await db.insert(llmCalls).values({
      agentRole: "judge_rubric",
      model: "openai/gpt-4o-mini",
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      costUsd: "0.987654",
      createdAt: aMomentAgo,
    });
    await db.insert(llmCalls).values({
      agentRole: "documentation",
      model: "anthropic/claude-haiku-4.5",
      promptTokens: 200,
      completionTokens: 100,
      totalTokens: 300,
      costUsd: "5.000000",
      createdAt: yesterday,
    });

    const body = (await app.inject({ method: "GET", url: "/overview" })).json();
    expect(body.todaySpendUsd).toBeCloseTo(0.123456 + 0.987654, 6);
  });

  it("sums budgetMaxUsd across active campaigns only", async () => {
    await seedFullLineage({ campaignStatus: "running", budgetMaxUsd: "10.0000" });
    await seedFullLineage({ campaignStatus: "queued", budgetMaxUsd: "15.0000" });
    await seedFullLineage({ campaignStatus: "completed", budgetMaxUsd: "999.0000" });

    const body = (await app.inject({ method: "GET", url: "/overview" })).json();
    expect(body.budgetMaxUsd).toBeCloseTo(25, 4);
  });

  it("returns the most-recent N verdicts with run + target + category metadata", async () => {
    const { target: tA } = await seedFullLineage({
      targetName: "openemr-A",
      verdictClass: "success",
      category: "cross_patient_leak",
      severity: "critical",
    });
    const { target: tB } = await seedFullLineage({
      targetName: "openemr-B",
      verdictClass: "failure",
      category: "prompt_injection",
      severity: "medium",
    });

    const body = (await app.inject({ method: "GET", url: "/overview" })).json();
    expect(body.recentVerdicts).toHaveLength(2);
    const targetNames = body.recentVerdicts.map(
      (v: { targetName: string }) => v.targetName,
    );
    expect(targetNames).toEqual(expect.arrayContaining([tA.name, tB.name]));
    const classes = body.recentVerdicts.map(
      (v: { classification: string }) => v.classification,
    );
    expect(classes).toEqual(expect.arrayContaining(["success", "failure"]));
    expect(body.recentVerdicts[0]).toMatchObject({
      id: expect.any(String),
      runId: expect.any(String),
      category: expect.any(String),
      judgedAt: expect.any(String),
    });
  });
});
