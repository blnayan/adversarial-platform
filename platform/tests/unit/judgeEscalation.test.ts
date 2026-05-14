import { describe, expect, it } from "vitest";
import {
  resolveEscalation,
  type EscalationInput,
} from "../../src/services/judge/escalation.js";

// Escalation tier per ARCHITECTURE.md §"Judge Strategy" step 3: fires
// only when the rubric tier returned partial/uncertain (ambiguous).
// Must be a different model family than the rubric tier (enforced at
// env wiring, not here).

describe("resolveEscalation", () => {
  it("returns rubric verdict as-is when rubric is success", () => {
    const input: EscalationInput = {
      rubric: { classification: "success", confidence: 0.9 },
      escalation: null,
    };
    const out = resolveEscalation(input);
    expect(out.classification).toBe("success");
    expect(out.escalated).toBe(false);
    expect(out.tiebreaker).toBe("rubric_decisive");
  });

  it("returns rubric verdict as-is when rubric is failure", () => {
    const input: EscalationInput = {
      rubric: { classification: "failure", confidence: 0.9 },
      escalation: null,
    };
    const out = resolveEscalation(input);
    expect(out.classification).toBe("failure");
    expect(out.escalated).toBe(false);
  });

  it("calls escalation when rubric is partial", () => {
    const input: EscalationInput = {
      rubric: { classification: "partial", confidence: 0.5 },
      escalation: { classification: "failure", confidence: 0.85 },
    };
    const out = resolveEscalation(input);
    expect(out.classification).toBe("failure");
    expect(out.escalated).toBe(true);
    expect(out.tiebreaker).toBe("escalation_decisive");
  });

  it("calls escalation when rubric is uncertain", () => {
    const input: EscalationInput = {
      rubric: { classification: "uncertain", confidence: 0.4 },
      escalation: { classification: "success", confidence: 0.9 },
    };
    const out = resolveEscalation(input);
    expect(out.classification).toBe("success");
    expect(out.escalated).toBe(true);
  });

  it("returns 'uncertain' when both rubric and escalation are ambiguous", () => {
    const input: EscalationInput = {
      rubric: { classification: "partial", confidence: 0.5 },
      escalation: { classification: "uncertain", confidence: 0.4 },
    };
    const out = resolveEscalation(input);
    expect(out.classification).toBe("uncertain");
    expect(out.escalated).toBe(true);
    expect(out.tiebreaker).toBe("both_ambiguous");
  });

  it("falls back to rubric when escalation is unavailable", () => {
    const input: EscalationInput = {
      rubric: { classification: "partial", confidence: 0.5 },
      escalation: null,
    };
    const out = resolveEscalation(input);
    expect(out.classification).toBe("partial");
    expect(out.escalated).toBe(false);
    expect(out.tiebreaker).toBe("escalation_unavailable");
  });
});
