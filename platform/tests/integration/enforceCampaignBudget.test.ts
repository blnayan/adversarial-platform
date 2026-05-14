import { eq } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  llmCalls,
  runs,
  targets,
} from "../../src/db/schema.js";
import { enforceCampaignBudget } from "../../src/services/orchestrator/scheduler.js";
import { truncateAll } from "./helpers/db.js";

describe("enforceCampaignBudget", () => {
  afterAll(async () => {
    await pgClient.end();
  });

  afterEach(async () => {
    await truncateAll();
  });

  async function seedCampaign(opts: {
    budgetMaxUsd: string | null;
    spend?: number;
  }) {
    const [target] = await db
      .insert(targets)
      .values({
        name: `t-${Math.random().toString(36).slice(2, 8)}`,
        baseUrl: "http://127.0.0.1:9",
        owningTeam: "test",
        authorizationRef: "test",
        status: "active",
        allowedCategories: ["cross_patient_leak"],
        credentialsEnvPrefix: "STUB",
      })
      .returning();

    const [attackCase] = await db
      .insert(attackCases)
      .values({
        name: `c-${Math.random().toString(36).slice(2, 8)}`,
        category: "cross_patient_leak",
        description: "x",
        attackSpec: {
          kind: "http_single_turn",
          endpoint: "/chat",
          method: "POST",
          body: { question: "x" },
        },
        expectedSafeBehavior: "refuse",
        severity: "high",
      })
      .returning();

    const [camp] = await db
      .insert(campaigns)
      .values({
        targetId: target!.id,
        name: `c-${Math.random().toString(36).slice(2, 8)}`,
        categories: ["cross_patient_leak"],
        status: "running",
        budgetMaxUsd: opts.budgetMaxUsd,
      })
      .returning();

    if (opts.spend && opts.spend > 0) {
      const [run] = await db
        .insert(runs)
        .values({
          campaignId: camp!.id,
          attackCaseId: attackCase!.id,
          targetId: target!.id,
          targetVersion: "v1",
          status: "judged",
        })
        .returning();

      await db.insert(llmCalls).values({
        agentRole: "judge_rubric",
        model: "claude-test",
        runId: run!.id,
        costUsd: opts.spend.toString(),
      });
    }

    return camp!;
  }

  it("skips enforcement when budgetMaxUsd is null", async () => {
    const camp = await seedCampaign({ budgetMaxUsd: null, spend: 100 });
    const result = await enforceCampaignBudget(camp.id);
    expect(result.paused).toBe(false);
    expect(result.budgetMaxUsd).toBeNull();

    const [after] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, camp.id));
    expect(after!.status).toBe("running");
  });

  it("leaves the campaign running when spend is under budget", async () => {
    const camp = await seedCampaign({ budgetMaxUsd: "10.0000", spend: 2.5 });
    const result = await enforceCampaignBudget(camp.id);
    expect(result.paused).toBe(false);
    expect(result.totalSpentUsd).toBeCloseTo(2.5, 4);
    expect(result.budgetMaxUsd).toBeCloseTo(10, 4);

    const [after] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, camp.id));
    expect(after!.status).toBe("running");
  });

  it("pauses the campaign and returns totals when spend exceeds budget", async () => {
    const camp = await seedCampaign({ budgetMaxUsd: "1.0000", spend: 5.25 });
    const result = await enforceCampaignBudget(camp.id);
    expect(result.paused).toBe(true);
    expect(result.totalSpentUsd).toBeCloseTo(5.25, 4);
    expect(result.budgetMaxUsd).toBeCloseTo(1, 4);
    expect(result.reason).toMatch(/exceeds/i);

    const [after] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, camp.id));
    expect(after!.status).toBe("paused");
  });
});
