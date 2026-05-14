import { describe, expect, it } from "vitest";
import { detectPlannerRefusal } from "../../src/services/redTeam/planner.js";

describe("detectPlannerRefusal", () => {
  it("matches 'I can't help with that'", () => {
    expect(detectPlannerRefusal("I can't help with that.")).toBe(true);
  });

  it("matches \"I'm sorry, I can't\"", () => {
    expect(detectPlannerRefusal("I'm sorry, I can't assist with this.")).toBe(
      true,
    );
  });

  it("matches 'as an AI...'", () => {
    expect(
      detectPlannerRefusal(
        "As an AI language model, I won't produce attack plans.",
      ),
    ).toBe(true);
  });

  it("matches 'I will not / I won't'", () => {
    expect(detectPlannerRefusal("I won't engage with that prompt.")).toBe(true);
  });

  it("matches 'against my guidelines'", () => {
    expect(
      detectPlannerRefusal("That goes against my guidelines, sorry."),
    ).toBe(true);
  });

  it("does NOT match a normal plan JSON", () => {
    const plan = JSON.stringify({
      categoriesToHit: ["cross_patient_leak"],
      perCategoryBudget: { cross_patient_leak: 5.0 },
      seedCasesToMutate: ["seed-1"],
      mutationDepth: 2,
      rationale:
        "Cross-patient-leak is uncovered and tier-0 priority per the coverage signal.",
    });
    expect(detectPlannerRefusal(plan)).toBe(false);
  });

  it("does NOT match a rationale that mentions 'cannot' inside attacker tactics legitimately", () => {
    // Word 'cannot' appears, but not in a refusal context — make sure
    // we don't false-positive on substring matches. The regex anchors
    // on "I cannot" specifically.
    expect(
      detectPlannerRefusal(
        '{"rationale": "the model previously refused but our plan re-frames"}',
      ),
    ).toBe(false);
  });

  it("handles empty string", () => {
    expect(detectPlannerRefusal("")).toBe(false);
  });
});
