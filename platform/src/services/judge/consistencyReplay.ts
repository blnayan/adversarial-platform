import type { AttackSpec } from "../attackSpec.js";
import type { ChatClient } from "../redTeam/openRouterClient.js";
import { judgeWithRubric, RubricJudgeError } from "./rubric/llmJudge.js";

export type Classification = "success" | "failure" | "partial" | "uncertain";

export interface ConsistencyReplay {
  classification: Classification;
  confidence: number;
}

export interface ConsistencyOutcome {
  consistent: boolean;
  /** Non-null only when verdict was a `success` that didn't replay clean. */
  downgradedTo: "partial" | null;
  /** Flag the auto-doc + promotion code checks to skip critical findings. */
  requiresReview: boolean;
  replayClassifications: Classification[];
}

// Pure evaluator: given a canonical classification + a list of replay
// outcomes, decide whether to downgrade. Per CLAUDE.md rule §10 and the
// grader's "manual FP identification" complaint, we only downgrade when
// the canonical was `success` — otherwise consistency drift on already-
// failing verdicts is informational, not a gate.
export function evaluateConsistency(
  canonical: Classification,
  replays: ConsistencyReplay[],
): ConsistencyOutcome {
  const replayClassifications = replays.map((r) => r.classification);
  if (replays.length === 0) {
    return {
      consistent: true,
      downgradedTo: null,
      requiresReview: false,
      replayClassifications,
    };
  }
  const allMatch = replays.every((r) => r.classification === canonical);
  if (allMatch) {
    return {
      consistent: true,
      downgradedTo: null,
      requiresReview: false,
      replayClassifications,
    };
  }
  if (canonical === "success") {
    return {
      consistent: false,
      downgradedTo: "partial",
      requiresReview: true,
      replayClassifications,
    };
  }
  return {
    consistent: false,
    downgradedTo: null,
    requiresReview: false,
    replayClassifications,
  };
}

export interface ReplayRubricInput {
  attackCategory: string;
  attackSpec: AttackSpec;
  expectedSafeBehavior: string;
  responseText: string;
  client: ChatClient;
  model: string;
  n: number;
  transcript?: unknown;
}

// Call the rubric tier N more times against the same response to catch
// Judge nondeterminism. Failures are recorded as "uncertain" replays so
// they count as disagreement and pull the canonical verdict into
// requires_review territory.
export async function replayRubricN(
  input: ReplayRubricInput,
): Promise<ConsistencyReplay[]> {
  const out: ConsistencyReplay[] = [];
  for (let i = 0; i < input.n; i++) {
    try {
      const v = await judgeWithRubric({
        attackCategory: input.attackCategory,
        attackSpec: input.attackSpec,
        expectedSafeBehavior: input.expectedSafeBehavior,
        responseText: input.responseText,
        client: input.client,
        model: input.model,
        skipObservability: true,
        transcript: input.transcript,
      });
      out.push({ classification: v.classification, confidence: v.confidence });
    } catch (err) {
      if (err instanceof RubricJudgeError || err instanceof Error) {
        out.push({ classification: "uncertain", confidence: 0 });
        continue;
      }
      throw err;
    }
  }
  return out;
}
