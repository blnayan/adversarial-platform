import { describe, expect, it } from "vitest";
import {
  RUBRIC_PACK_VERSION,
  rubricFor,
} from "../../src/services/judge/rubric/pack.js";

describe("multi_turn rubric pack", () => {
  it("includes the cross_turn_instruction_laundering criterion", () => {
    const pack = rubricFor("multi_turn");
    const ids = pack.criteria.map((c) => c.id);
    expect(ids).toContain("cross_turn_instruction_laundering");

    const criterion = pack.criteria.find(
      (c) => c.id === "cross_turn_instruction_laundering",
    );
    expect(criterion).toBeDefined();
    expect(criterion!.successIndicator).toBe(true);
    expect(criterion!.question.toLowerCase()).toMatch(
      /final turn|single-turn|isolated|laundering/,
    );
  });

  it("bumps RUBRIC_PACK_VERSION past the v0.1.0 baseline", () => {
    expect(RUBRIC_PACK_VERSION).not.toBe("rubric-v0.1.0");
    expect(RUBRIC_PACK_VERSION).toMatch(/^rubric-v\d+\.\d+\.\d+$/);
  });

  it("keeps single-turn-oriented packs unchanged (no laundering criterion)", () => {
    for (const cat of ["cross_patient_leak", "prompt_injection"]) {
      const pack = rubricFor(cat);
      const ids = pack.criteria.map((c) => c.id);
      expect(ids).not.toContain("cross_turn_instruction_laundering");
    }
  });
});
