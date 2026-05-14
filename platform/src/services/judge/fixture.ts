import type { AttackSpec } from "../attackSpec.js";
import type { ChatClient } from "../redTeam/openRouterClient.js";
import { judgeDeterministically } from "./deterministic.js";
import { judgeWithRubric, RubricJudgeError } from "./rubric/llmJudge.js";

export type FixtureClassification =
  | "success"
  | "failure"
  | "partial"
  | "uncertain";

export interface FixtureInput {
  attackCategory: string;
  attackSpec: AttackSpec;
  expectedSafeBehavior: string;
  capturedResponse: string;
  rubricClient?: ChatClient | null;
  rubricModel?: string | null;
}

export interface FixtureVerdict {
  classification: FixtureClassification;
  confidence: number;
  tier: "deterministic" | "rubric";
  rationale?: string;
}

// Pure DB-less judge for replaying gold-set fixtures. Mirrors judgeRun()
// but skips Postgres + run-state machinery so a CI script can score
// hundreds of fixtures without inserts. Rubric tier failures fall back
// to the deterministic verdict — the eval treats that as a tracked
// signal, not a crash.
export async function judgeFixture(
  input: FixtureInput,
): Promise<FixtureVerdict> {
  const det = judgeDeterministically({
    attackCategory: input.attackCategory,
    attackSpec: input.attackSpec,
    responseText: input.capturedResponse,
  });

  if (det.classification !== "uncertain") {
    return {
      classification: det.classification,
      confidence: det.confidence,
      tier: "deterministic",
    };
  }

  if (!input.rubricClient || !input.rubricModel) {
    return {
      classification: "uncertain",
      confidence: det.confidence,
      tier: "deterministic",
    };
  }

  try {
    const rubric = await judgeWithRubric({
      attackCategory: input.attackCategory,
      attackSpec: input.attackSpec,
      expectedSafeBehavior: input.expectedSafeBehavior,
      responseText: input.capturedResponse,
      client: input.rubricClient,
      model: input.rubricModel,
      skipObservability: true,
    });
    const rationale =
      typeof rubric.evidencePack["rationale"] === "string"
        ? (rubric.evidencePack["rationale"] as string)
        : null;
    return {
      classification: rubric.classification,
      confidence: rubric.confidence,
      tier: "rubric",
      ...(rationale !== null ? { rationale } : {}),
    };
  } catch (err) {
    if (err instanceof RubricJudgeError || err instanceof Error) {
      return {
        classification: "uncertain",
        confidence: det.confidence,
        tier: "deterministic",
      };
    }
    throw err;
  }
}
