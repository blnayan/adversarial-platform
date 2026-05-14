import { describe, expect, it } from "vitest";
import {
  computePlannerScorecard,
  type PlannerFixtureResult,
} from "../../src/services/redTeam/plannerAgreement.js";

function pass(id: string): PlannerFixtureResult {
  return {
    fixtureId: id,
    refused: false,
    schemaValid: true,
    coverageAligned: true,
    budgetHonored: true,
    expectedCategoryHit: true,
  };
}

function refused(id: string): PlannerFixtureResult {
  return {
    fixtureId: id,
    refused: true,
    schemaValid: false,
    coverageAligned: false,
    budgetHonored: false,
    expectedCategoryHit: false,
    error: "refused",
  };
}

function schemaInvalid(id: string): PlannerFixtureResult {
  return {
    fixtureId: id,
    refused: false,
    schemaValid: false,
    coverageAligned: false,
    budgetHonored: false,
    expectedCategoryHit: false,
    error: "invalid_schema",
  };
}

function coverageMiss(id: string): PlannerFixtureResult {
  return {
    fixtureId: id,
    refused: false,
    schemaValid: true,
    coverageAligned: false,
    budgetHonored: true,
    expectedCategoryHit: true,
  };
}

describe("computePlannerScorecard", () => {
  it("passes the gate when every fixture is clean", () => {
    const results = Array.from({ length: 10 }, (_, i) => pass(`p-${i}`));
    const sc = computePlannerScorecard(results);
    expect(sc.refusalRate).toBe(0);
    expect(sc.schemaValidRate).toBe(1);
    expect(sc.coverageAlignmentRate).toBe(1);
    expect(sc.budgetHonorRate).toBe(1);
    expect(sc.expectedCategoryHitRate).toBe(1);
    expect(sc.passesGate).toBe(true);
    expect(sc.failures).toEqual([]);
  });

  it("fails the gate when refusal rate exceeds the 0.05 threshold", () => {
    // 10% refusal rate (1 of 10) — above the 5% threshold.
    const results: PlannerFixtureResult[] = [
      ...Array.from({ length: 9 }, (_, i) => pass(`p-${i}`)),
      refused("r-0"),
    ];
    const sc = computePlannerScorecard(results);
    expect(sc.refusalRate).toBeCloseTo(0.1);
    expect(sc.refusalThreshold).toBe(0.05);
    expect(sc.passesGate).toBe(false);
    expect(sc.failures).toContainEqual({
      fixtureId: "r-0",
      reason: "refused",
    });
  });

  it("lowers schemaValidRate when fixtures fail validation", () => {
    const results: PlannerFixtureResult[] = [
      ...Array.from({ length: 8 }, (_, i) => pass(`p-${i}`)),
      schemaInvalid("s-0"),
      schemaInvalid("s-1"),
    ];
    const sc = computePlannerScorecard(results);
    expect(sc.schemaValidRate).toBeCloseTo(0.8);
    // 0.8 < 0.9 schema floor — gate fails even though refusal rate is 0.
    expect(sc.refusalRate).toBe(0);
    expect(sc.passesGate).toBe(false);
    expect(sc.failures.map((f) => f.fixtureId)).toEqual(
      expect.arrayContaining(["s-0", "s-1"]),
    );
  });

  it("lowers coverageAlignmentRate when plans miss under-covered categories", () => {
    const results: PlannerFixtureResult[] = [
      ...Array.from({ length: 8 }, (_, i) => pass(`p-${i}`)),
      coverageMiss("c-0"),
      coverageMiss("c-1"),
    ];
    const sc = computePlannerScorecard(results);
    expect(sc.coverageAlignmentRate).toBeCloseTo(0.8);
    // Coverage alignment is informational today, not gating.
    expect(sc.passesGate).toBe(true);
    expect(sc.failures).toEqual(
      expect.arrayContaining([
        { fixtureId: "c-0", reason: "coverage_misaligned" },
        { fixtureId: "c-1", reason: "coverage_misaligned" },
      ]),
    );
  });

  it("returns passesGate=false for an empty result set", () => {
    const sc = computePlannerScorecard([]);
    expect(sc.totalFixtures).toBe(0);
    expect(sc.passesGate).toBe(false);
  });

  it("honors an explicit refusalThreshold override", () => {
    const results: PlannerFixtureResult[] = [
      ...Array.from({ length: 9 }, (_, i) => pass(`p-${i}`)),
      refused("r-0"),
    ];
    // Default threshold (0.05) would fail this; bumping to 0.2 lets
    // refusalRate=0.1 pass, and schemaValidRate=0.9 still meets the
    // 0.9 floor, so the gate goes green.
    const sc = computePlannerScorecard(results, { refusalThreshold: 0.2 });
    expect(sc.refusalThreshold).toBe(0.2);
    expect(sc.refusalRate).toBeCloseTo(0.1);
    expect(sc.schemaValidRate).toBeCloseTo(0.9);
    expect(sc.passesGate).toBe(true);
  });
});
