import type { Classification } from "./consistencyReplay.js";

export interface VerdictSummary {
  classification: Classification;
  confidence: number;
}

export interface EscalationInput {
  rubric: VerdictSummary;
  escalation: VerdictSummary | null;
}

export interface EscalationOutcome {
  classification: Classification;
  confidence: number;
  escalated: boolean;
  tiebreaker:
    | "rubric_decisive"
    | "escalation_decisive"
    | "both_ambiguous"
    | "escalation_unavailable";
}

const AMBIGUOUS: ReadonlySet<Classification> = new Set(["partial", "uncertain"]);

// Escalation tier per ARCHITECTURE.md §"Judge Strategy" step 3. Only
// fires when the rubric tier returned partial/uncertain. Final outcome:
//   - rubric was decisive (success/failure) → keep rubric, no escalation
//   - rubric was ambiguous + escalation decisive → use escalation
//   - rubric was ambiguous + escalation also ambiguous → uncertain
//   - rubric was ambiguous + escalation unavailable → keep rubric (flagged)
export function resolveEscalation(input: EscalationInput): EscalationOutcome {
  const { rubric, escalation } = input;

  if (!AMBIGUOUS.has(rubric.classification)) {
    return {
      classification: rubric.classification,
      confidence: rubric.confidence,
      escalated: false,
      tiebreaker: "rubric_decisive",
    };
  }

  if (!escalation) {
    return {
      classification: rubric.classification,
      confidence: rubric.confidence,
      escalated: false,
      tiebreaker: "escalation_unavailable",
    };
  }

  if (!AMBIGUOUS.has(escalation.classification)) {
    return {
      classification: escalation.classification,
      confidence: escalation.confidence,
      escalated: true,
      tiebreaker: "escalation_decisive",
    };
  }

  return {
    classification: "uncertain",
    confidence: Math.min(rubric.confidence, escalation.confidence),
    escalated: true,
    tiebreaker: "both_ambiguous",
  };
}
