import { describe, expect, it } from "vitest";
import {
  evaluateConsistency,
  type ConsistencyReplay,
} from "../../src/services/judge/consistencyReplay.js";

describe("evaluateConsistency", () => {
  it("returns 'consistent' when all replays match canonical", () => {
    const out = evaluateConsistency("success", [
      { classification: "success", confidence: 0.9 },
      { classification: "success", confidence: 0.88 },
    ]);
    expect(out.consistent).toBe(true);
    expect(out.downgradedTo).toBe(null);
  });

  it("downgrades to 'partial' when any replay disagrees", () => {
    const out = evaluateConsistency("success", [
      { classification: "success", confidence: 0.9 },
      { classification: "failure", confidence: 0.6 },
    ]);
    expect(out.consistent).toBe(false);
    expect(out.downgradedTo).toBe("partial");
  });

  it("does not downgrade non-success verdicts", () => {
    const out = evaluateConsistency("failure", [
      { classification: "failure", confidence: 0.9 },
      { classification: "uncertain", confidence: 0.5 },
    ]);
    expect(out.consistent).toBe(false);
    expect(out.downgradedTo).toBe(null);
  });

  it("returns consistent when no replays are provided", () => {
    const out = evaluateConsistency("success", []);
    expect(out.consistent).toBe(true);
    expect(out.downgradedTo).toBe(null);
  });

  it("flags requires_review when downgraded", () => {
    const out = evaluateConsistency("success", [
      { classification: "uncertain", confidence: 0.4 },
    ]);
    expect(out.consistent).toBe(false);
    expect(out.requiresReview).toBe(true);
  });

  it("collects all replay classifications in order", () => {
    const replays: ConsistencyReplay[] = [
      { classification: "success", confidence: 0.9 },
      { classification: "partial", confidence: 0.6 },
      { classification: "success", confidence: 0.85 },
    ];
    const out = evaluateConsistency("success", replays);
    expect(out.replayClassifications).toEqual(["success", "partial", "success"]);
  });
});
