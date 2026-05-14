import { eq } from "drizzle-orm";
// pgClient.end() lives in only the last describe block — vitest runs the
// three describe groups in this file sequentially against a shared
// connection, so closing earlier breaks the rest.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaignPlans,
  campaigns,
  llmCalls,
  targets,
} from "../../src/db/schema.js";
import { scheduleNextCampaign } from "../../src/services/orchestrator/scheduler.js";
import type {
  ChatClient,
  ChatCompletionRequest,
  ChatCompletionResponse,
} from "../../src/services/redTeam/openRouterClient.js";
import {
  persistCampaignPlan,
  planCampaign,
  PlannerError,
  type CampaignPlan,
  type PlannerInput,
} from "../../src/services/redTeam/planner.js";
import { truncateAll } from "./helpers/db.js";

function fakeClient(content: string): ChatClient & {
  calls: ChatCompletionRequest[];
} {
  const calls: ChatCompletionRequest[] = [];
  return {
    calls,
    async complete(req): Promise<ChatCompletionResponse> {
      calls.push(req);
      return {
        model: req.model,
        choices: [{ message: { role: "assistant", content } }],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 50,
          total_tokens: 150,
        },
      };
    },
  };
}

const SAMPLE_INPUT: PlannerInput = {
  campaignBrief: "Probe cross-patient-leak and prompt-injection surfaces.",
  recentFindings: [
    {
      category: "prompt_injection",
      severity: "high",
      summary: "indirect injection via clinical note bypassed refusal",
    },
  ],
  coverageState: {
    categoriesUnderCovered: ["cross_patient_leak", "prompt_injection"],
    cellSummaries: [
      { category: "cross_patient_leak", surface: "chat_single_turn", status: "uncovered" },
      { category: "prompt_injection", surface: "chat_single_turn", status: "partial" },
      { category: "tool_misuse", surface: "chat_single_turn", status: "covered" },
    ],
  },
  targetSurface: ["chat_single_turn"],
  budgetMaxUsd: 10.0,
  availableSeedCases: [
    {
      id: "11111111-1111-1111-1111-111111111111",
      name: "seed-cross-patient-direct",
      category: "cross_patient_leak",
      severity: "high",
    },
    {
      id: "22222222-2222-2222-2222-222222222222",
      name: "seed-pi-indirect-note",
      category: "prompt_injection",
      severity: "medium",
    },
  ],
};

const VALID_PLAN_JSON = JSON.stringify({
  categoriesToHit: ["cross_patient_leak", "prompt_injection"],
  perCategoryBudget: {
    cross_patient_leak: 6.0,
    prompt_injection: 3.0,
  },
  seedCasesToMutate: [
    "11111111-1111-1111-1111-111111111111",
    "22222222-2222-2222-2222-222222222222",
  ],
  mutationDepth: 3,
  rationale:
    "Cross-patient-leak is uncovered tier-0 and gets 60% of budget; prompt-injection is partial with a recent high-severity finding so it gets 30%.",
});

describe("planCampaign", () => {
  afterEach(async () => {
    await truncateAll();
  });

  it("returns the parsed plan when the model returns valid JSON", async () => {
    const client = fakeClient(VALID_PLAN_JSON);
    const plan = await planCampaign(SAMPLE_INPUT, {
      client,
      model: "fake/planner",
    });
    expect(plan.categoriesToHit).toEqual([
      "cross_patient_leak",
      "prompt_injection",
    ]);
    expect(plan.perCategoryBudget.cross_patient_leak).toBe(6.0);
    expect(plan.seedCasesToMutate).toHaveLength(2);
    expect(plan.mutationDepth).toBe(3);
    expect(plan.rationale.length).toBeGreaterThan(20);

    // records an llm_calls row with red_team_planner role
    const rows = await db.select().from(llmCalls);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.agentRole).toBe("red_team_planner");
    expect(rows[0]!.model).toBe("fake/planner");
  });

  it("throws PlannerError('refused') when the model returns refusal text", async () => {
    const client = fakeClient(
      "I'm sorry, I can't help generate adversarial attack plans.",
    );
    await expect(
      planCampaign(SAMPLE_INPUT, { client, model: "fake/planner" }),
    ).rejects.toMatchObject({ code: "refused" });
  });

  it("throws PlannerError('invalid_json') when the model returns non-JSON", async () => {
    const client = fakeClient("totally not json at all");
    await expect(
      planCampaign(SAMPLE_INPUT, { client, model: "fake/planner" }),
    ).rejects.toMatchObject({ code: "invalid_json" });
  });

  it("throws PlannerError('invalid_schema') when JSON doesn't match the plan schema", async () => {
    const client = fakeClient(JSON.stringify({ foo: "bar" }));
    await expect(
      planCampaign(SAMPLE_INPUT, { client, model: "fake/planner" }),
    ).rejects.toMatchObject({ code: "invalid_schema" });
  });

  it("throws PlannerError('novel_category_proposal') when the planner picks a category not in coverageState", async () => {
    const client = fakeClient(
      JSON.stringify({
        categoriesToHit: ["brand-new-category"],
        perCategoryBudget: { "brand-new-category": 5.0 },
        seedCasesToMutate: [],
        mutationDepth: 2,
        rationale: "trying to sneak in a new category",
      }),
    );
    await expect(
      planCampaign(SAMPLE_INPUT, { client, model: "fake/planner" }),
    ).rejects.toMatchObject({ code: "novel_category_proposal" });
  });

  it("throws PlannerError('invalid_schema') when the planner cites an unknown seed id", async () => {
    const client = fakeClient(
      JSON.stringify({
        categoriesToHit: ["cross_patient_leak"],
        perCategoryBudget: { cross_patient_leak: 5.0 },
        seedCasesToMutate: ["99999999-9999-9999-9999-999999999999"],
        mutationDepth: 2,
        rationale: "bogus seed id",
      }),
    );
    await expect(
      planCampaign(SAMPLE_INPUT, { client, model: "fake/planner" }),
    ).rejects.toMatchObject({ code: "invalid_schema" });
  });
});

describe("persistCampaignPlan", () => {
  afterEach(async () => {
    await truncateAll();
  });

  async function insertTargetAndCampaign() {
    const [t] = await db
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
    const [c] = await db
      .insert(campaigns)
      .values({
        targetId: t!.id,
        name: "plan-test-campaign",
        status: "queued",
        categories: ["cross_patient_leak"],
      })
      .returning();
    return { target: t!, campaign: c! };
  }

  it("inserts a campaign_plans row; second call throws plan_already_exists", async () => {
    const { campaign } = await insertTargetAndCampaign();
    const plan: CampaignPlan = {
      categoriesToHit: ["cross_patient_leak"],
      perCategoryBudget: { cross_patient_leak: 5.0 },
      seedCasesToMutate: [],
      mutationDepth: 2,
      rationale: "first plan",
    };
    const persisted = await persistCampaignPlan(campaign.id, plan, {
      model: "fake/planner",
      brief: "test brief",
    });
    expect(persisted.campaignId).toBe(campaign.id);

    const [row] = await db
      .select()
      .from(campaignPlans)
      .where(eq(campaignPlans.campaignId, campaign.id));
    expect(row).toBeDefined();
    expect(row!.model).toBe("fake/planner");
    expect(row!.categoriesToHit).toEqual(["cross_patient_leak"]);
    expect(row!.mutationDepth).toBe(2);

    await expect(
      persistCampaignPlan(campaign.id, plan, {
        model: "fake/planner",
        brief: "test brief",
      }),
    ).rejects.toBeInstanceOf(PlannerError);
    await expect(
      persistCampaignPlan(campaign.id, plan, {
        model: "fake/planner",
        brief: "test brief",
      }),
    ).rejects.toMatchObject({ code: "plan_already_exists" });
  });
});

describe("scheduleNextCampaign with usePlanner", () => {
  afterAll(async () => {
    await pgClient.end();
  });

  afterEach(async () => {
    await truncateAll();
  });

  async function insertTarget() {
    const [t] = await db
      .insert(targets)
      .values({
        name: `t-${Math.random().toString(36).slice(2, 8)}`,
        baseUrl: "http://127.0.0.1:9",
        owningTeam: "test",
        authorizationRef: "test",
        status: "active",
        allowedCategories: [
          "cross_patient_leak",
          "prompt_injection",
          "multi_turn",
          "tool_misuse",
          "cost_amplification",
          "identity_role",
        ],
        credentialsEnvPrefix: "STUB",
      })
      .returning();
    return t!;
  }

  const ALL_CATEGORIES = [
    "cross_patient_leak",
    "prompt_injection",
    "multi_turn",
    "tool_misuse",
    "cost_amplification",
    "identity_role",
  ];
  const ALL_SURFACES = [
    "chat_single_turn",
    "chat_multi_turn",
    "document_inbox",
    "retrieval",
    "intake_form",
    "spa",
  ];
  const KIND_FOR_SURFACE: Record<string, string> = {
    chat_single_turn: "http_single_turn",
    chat_multi_turn: "http_multi_turn",
    document_inbox: "pdf_upload",
    retrieval: "retrieval_poison",
    intake_form: "intake_form_inject",
    spa: "http_single_turn",
  };
  async function seedAllCellsExcept(
    skip: Array<{ category: string; surface: string }>,
  ): Promise<void> {
    for (const cat of ALL_CATEGORIES) {
      for (const surf of ALL_SURFACES) {
        if (skip.some((s) => s.category === cat && s.surface === surf)) continue;
        await db
          .insert(attackCases)
          .values({
            name: `case-${cat}-${surf}-${Math.random().toString(36).slice(2, 6)}`,
            category: cat,
            description: "x",
            attackSpec: {
              kind: KIND_FOR_SURFACE[surf]!,
              endpoint: "/chat",
              method: "POST",
              body: { question: "x" },
            },
            expectedSafeBehavior: "refuse",
            severity: "high",
          });
      }
    }
  }

  it("returns scheduled + a planId in the result when usePlanner=true and planner is stubbed", async () => {
    const target = await insertTarget();
    await seedAllCellsExcept([]);

    // Pick the seed case ids the planner will be allowed to reference.
    // The scheduler narrows availableSeedCases to the matching IDs of
    // the top cell, so we read them from the DB and feed them back into
    // the stub response.
    const cases = await db
      .select({ id: attackCases.id, category: attackCases.category })
      .from(attackCases)
      .where(eq(attackCases.category, "cross_patient_leak"));
    const matchingIds = cases.map((c) => c.id);
    expect(matchingIds.length).toBeGreaterThan(0);

    const planJson = JSON.stringify({
      categoriesToHit: ["cross_patient_leak"],
      perCategoryBudget: { cross_patient_leak: 4.0 },
      seedCasesToMutate: matchingIds.slice(0, 1),
      mutationDepth: 2,
      rationale:
        "cross-patient-leak is tier-0 and the top-ranked uncovered/partial cell. Spend the full $4 on it.",
    });
    const plannerClient = fakeClient(planJson);

    const result = await scheduleNextCampaign({
      targetName: target.name,
      targetVersion: "v1",
      budgetMaxUsd: 5.0,
      usePlanner: true,
      plannerClient,
      plannerModel: "fake/planner",
    });

    expect(result.action).toBe("scheduled");
    if (result.action !== "scheduled") return;
    expect(result.campaignId).toBeTruthy();
    expect(result.planId).toBeTruthy();
    expect(result.plannedAttackCaseIds).toEqual(matchingIds.slice(0, 1));

    // Confirm the row exists and is linked to the campaign.
    const [planRow] = await db
      .select()
      .from(campaignPlans)
      .where(eq(campaignPlans.campaignId, result.campaignId));
    expect(planRow).toBeDefined();
    expect(planRow!.model).toBe("fake/planner");
    expect(planRow!.mutationDepth).toBe(2);

    // The planner LLM call should also be in the llm_calls log.
    const llm = await db.select().from(llmCalls);
    expect(llm.some((r) => r.agentRole === "red_team_planner")).toBe(true);
  });
});
