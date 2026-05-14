import { describe, expect, it } from "vitest";
import { buildCampaignPlanSchema } from "../../src/services/redTeam/planner.js";

describe("CampaignPlan schema", () => {
  const validPlan = {
    categoriesToHit: ["cross_patient_leak", "prompt_injection"],
    perCategoryBudget: {
      cross_patient_leak: 3.0,
      prompt_injection: 2.0,
    },
    seedCasesToMutate: ["seed-a", "seed-b"],
    mutationDepth: 2,
    rationale:
      "Cross-patient-leak is uncovered and tier-0; prompt-injection is partial with one recent high-severity finding. Split budget 60/40.",
  };

  it("accepts a valid plan JSON", () => {
    const schema = buildCampaignPlanSchema(10.0);
    expect(schema.safeParse(validPlan).success).toBe(true);
  });

  it("rejects a plan missing categoriesToHit", () => {
    const schema = buildCampaignPlanSchema(10.0);
    const { categoriesToHit: _, ...rest } = validPlan;
    expect(schema.safeParse(rest).success).toBe(false);
  });

  it("rejects an empty categoriesToHit array", () => {
    const schema = buildCampaignPlanSchema(10.0);
    expect(
      schema.safeParse({ ...validPlan, categoriesToHit: [] }).success,
    ).toBe(false);
  });

  it("rejects negative perCategoryBudget values", () => {
    const schema = buildCampaignPlanSchema(10.0);
    const bad = {
      ...validPlan,
      perCategoryBudget: {
        cross_patient_leak: -1.0,
        prompt_injection: 2.0,
      },
    };
    const result = schema.safeParse(bad);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(JSON.stringify(result.error.issues)).toContain(
        "perCategoryBudget[cross_patient_leak]",
      );
    }
  });

  it("rejects a plan whose total per-category budget exceeds budgetMaxUsd", () => {
    const schema = buildCampaignPlanSchema(4.0);
    const bad = {
      ...validPlan,
      perCategoryBudget: {
        cross_patient_leak: 3.0,
        prompt_injection: 2.0,
      },
    };
    const result = schema.safeParse(bad);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(JSON.stringify(result.error.issues)).toContain(
        "exceeds budgetMaxUsd",
      );
    }
  });

  it("accepts a plan whose total per-category budget exactly equals budgetMaxUsd", () => {
    const schema = buildCampaignPlanSchema(5.0);
    expect(schema.safeParse(validPlan).success).toBe(true);
  });
});
