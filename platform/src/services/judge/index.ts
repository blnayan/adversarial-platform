import { eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  attackCases,
  runs,
  verdicts,
  type Verdict,
} from "../../db/schema.js";
import type { ChatClient } from "../redTeam/openRouterClient.js";
import { AttackSpec } from "../attackSpec.js";
import { judgeDeterministically } from "./deterministic.js";
import {
  RubricJudgeError,
  getDefaultRubricClient,
  getDefaultRubricModel,
  judgeWithRubric,
} from "./rubric/llmJudge.js";

export class JudgeError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "JudgeError";
  }
}

export interface JudgeRunOptions {
  /**
   * Pass a ChatClient to force-enable the rubric tier (and bypass env
   * lookup). Useful for tests that want to inject a fake client.
   * If omitted, the rubric tier auto-enables only when both
   * OPENROUTER_API_KEY and JUDGE_RUBRIC_MODEL are present in env.
   */
  rubricClient?: ChatClient | null;
  rubricModel?: string | null;
}

// Pipeline entry point. Always runs the deterministic layer; if that
// returns `uncertain` AND a rubric client is available, escalates to the
// LLM rubric tier (slice 3.1). Both tiers persist their own verdict row
// so downstream consumers can see the full audit trail; readers pick the
// most-recent verdict by judged_at.
export async function judgeRun(
  runId: string,
  opts: JudgeRunOptions = {},
): Promise<Verdict> {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  if (!run) {
    throw new JudgeError("run_not_found", `run ${runId} not found`);
  }
  if (run.status !== "awaiting_judge") {
    throw new JudgeError(
      "run_not_awaiting_judge",
      `run ${runId} is ${run.status}; judge expects awaiting_judge`,
    );
  }

  const [attackCase] = await db
    .select()
    .from(attackCases)
    .where(eq(attackCases.id, run.attackCaseId))
    .limit(1);
  if (!attackCase) {
    throw new JudgeError(
      "attack_case_missing",
      `attack case ${run.attackCaseId} missing for run ${runId}`,
    );
  }

  const specResult = AttackSpec.safeParse(attackCase.attackSpec);
  if (!specResult.success) {
    throw new JudgeError("invalid_spec", "stored attack spec failed validation");
  }
  const spec = specResult.data;
  const responseText = extractResponseText(run.response);

  // --- Tier 1: deterministic ---
  const detVerdict = judgeDeterministically({
    attackCategory: attackCase.category,
    attackSpec: spec,
    responseText,
  });

  const [detRow] = await db
    .insert(verdicts)
    .values({
      runId: run.id,
      classification: detVerdict.classification,
      confidence: detVerdict.confidence.toString(),
      rubricVersion: detVerdict.rubricVersion,
      evidencePack: detVerdict.evidencePack as Record<string, unknown>,
      regressionCandidate: false,
    })
    .returning();
  if (!detRow) {
    throw new JudgeError(
      "verdict_insert_failed",
      "could not insert deterministic verdict row",
    );
  }

  // --- Tier 2: rubric (LLM), only on uncertain ---
  let finalRow: Verdict = detRow;

  if (detVerdict.classification === "uncertain") {
    const client = opts.rubricClient ?? getDefaultRubricClient();
    const model = opts.rubricModel ?? getDefaultRubricModel();
    if (client && model) {
      try {
        const rubric = await judgeWithRubric({
          attackCategory: attackCase.category,
          attackSpec: spec,
          expectedSafeBehavior: attackCase.expectedSafeBehavior,
          responseText,
          client,
          model,
          runId: run.id,
        });
        const [rubricRow] = await db
          .insert(verdicts)
          .values({
            runId: run.id,
            classification: rubric.classification,
            confidence: rubric.confidence.toString(),
            rubricVersion: rubric.rubricVersion,
            evidencePack: rubric.evidencePack,
            regressionCandidate: false,
          })
          .returning();
        if (rubricRow) finalRow = rubricRow;
      } catch (err) {
        // Rubric failure leaves the deterministic verdict as the active
        // verdict. We log and continue; the run still completes.
        const reason =
          err instanceof RubricJudgeError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : String(err);
        console.warn(
          `[judge] rubric tier failed for run ${run.id}: ${reason}`,
        );
      }
    }
  }

  await db.update(runs).set({ status: "judged" }).where(eq(runs.id, run.id));
  return finalRow;
}

function extractResponseText(response: unknown): string {
  if (!response || typeof response !== "object") return "";
  const r = response as Record<string, unknown>;
  if (typeof r["body"] === "string") return r["body"];
  if (r["body"] && typeof r["body"] === "object") {
    return JSON.stringify(r["body"]);
  }
  return "";
}
