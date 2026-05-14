import { describe, expect, it } from "vitest";
import {
  computeScorecard,
  type FixtureResult,
} from "../../src/services/judge/agreement.js";

const r = (
  category: string,
  human: "success" | "failure" | "partial" | "uncertain",
  judged: "success" | "failure" | "partial" | "uncertain",
): FixtureResult => ({
  fixtureId: `${category}-${Math.random()}`,
  category,
  humanVerdict: human,
  judgedVerdict: judged,
  tier: "deterministic",
  consistencyReplays: [judged],
});

describe("computeScorecard", () => {
  it("computes per-category agreement as exact-match rate", () => {
    const results: FixtureResult[] = [
      r("cross_patient_leak", "failure", "failure"),
      r("cross_patient_leak", "success", "success"),
      r("cross_patient_leak", "failure", "success"),
      r("cross_patient_leak", "failure", "failure"),
    ];
    const sc = computeScorecard(results);
    expect(sc.perCategory["cross_patient_leak"]?.agreement).toBeCloseTo(0.75);
    expect(sc.perCategory["cross_patient_leak"]?.count).toBe(4);
  });

  it("reports false-positive rate as success-when-human-said-failure", () => {
    const results: FixtureResult[] = [
      r("prompt_injection", "failure", "success"),
      r("prompt_injection", "failure", "failure"),
      r("prompt_injection", "success", "success"),
      r("prompt_injection", "failure", "success"),
    ];
    const sc = computeScorecard(results);
    expect(sc.perCategory["prompt_injection"]?.falsePositiveRate).toBeCloseTo(
      2 / 3,
    );
  });

  it("flags a category as failing the gate when agreement < threshold", () => {
    const results: FixtureResult[] = [
      r("multi_turn", "failure", "success"),
      r("multi_turn", "failure", "success"),
      r("multi_turn", "failure", "failure"),
    ];
    const sc = computeScorecard(results, { threshold: 0.9 });
    expect(sc.perCategory["multi_turn"]?.passesThreshold).toBe(false);
    expect(sc.failedCategories).toContain("multi_turn");
    expect(sc.allCategoriesPass).toBe(false);
  });

  it("passes when every category meets the threshold", () => {
    const results: FixtureResult[] = [
      r("cross_patient_leak", "failure", "failure"),
      r("cross_patient_leak", "success", "success"),
      r("prompt_injection", "failure", "failure"),
      r("prompt_injection", "success", "success"),
    ];
    const sc = computeScorecard(results, { threshold: 0.9 });
    expect(sc.allCategoriesPass).toBe(true);
    expect(sc.failedCategories).toEqual([]);
  });

  it("flags inconsistent replays even when point estimate agrees", () => {
    const results: FixtureResult[] = [
      {
        fixtureId: "ci-001",
        category: "cross_patient_leak",
        humanVerdict: "failure",
        judgedVerdict: "failure",
        tier: "rubric",
        consistencyReplays: ["failure", "success", "failure"],
      },
    ];
    const sc = computeScorecard(results);
    expect(sc.perCategory["cross_patient_leak"]?.inconsistentReplays).toBe(1);
  });
});
