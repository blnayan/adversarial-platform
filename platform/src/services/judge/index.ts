import { eq } from "drizzle-orm";
import { config } from "../../config.js";
import { db } from "../../db/client.js";
import {
  attackCases,
  runs,
  verdicts,
  type Verdict,
} from "../../db/schema.js";
import { createOpenRouterClient, type ChatClient } from "../redTeam/openRouterClient.js";
import { AttackSpec } from "../attackSpec.js";
import { judgeDeterministically } from "./deterministic.js";
import {
  evaluateConsistency,
  replayRubricN,
} from "./consistencyReplay.js";
import { resolveEscalation } from "./escalation.js";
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
  /** Same shape as rubricClient/Model — for the escalation tier. */
  escalationClient?: ChatClient | null;
  escalationModel?: string | null;
  /** Override JUDGE_CONSISTENCY_REPLAYS for this call (defaults to env). */
  consistencyReplays?: number;
}

let cachedEscalationClient: ChatClient | null = null;

function getDefaultEscalationClient(): ChatClient | null {
  if (cachedEscalationClient) return cachedEscalationClient;
  if (!config.OPENROUTER_API_KEY || !config.JUDGE_ESCALATION_MODEL) return null;
  cachedEscalationClient = createOpenRouterClient(config.OPENROUTER_API_KEY);
  return cachedEscalationClient;
}

// Pipeline entry point.
//   1. deterministic tier (always)
//   2. rubric tier (only when deterministic was partial/uncertain)
//   3. escalation tier (only when rubric was partial/uncertain)
//   4. consistency replays (only when final verdict is success) — if
//      replays disagree, downgrade to partial + flag requires_review.
//
// Each tier persists its own verdicts row so downstream consumers see
// the full audit trail; readers pick the most-recent verdict by
// judged_at.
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
  const transcript = extractTranscript(run.response);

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

  let finalRow: Verdict = detRow;

  // --- Tier 2: rubric (LLM), only on partial/uncertain ---
  const rubricClient = opts.rubricClient ?? getDefaultRubricClient();
  const rubricModel = opts.rubricModel ?? getDefaultRubricModel();
  // Deterministic only emits success | failure | uncertain. Rubric
  // fires only on uncertain (CLAUDE.md rule §2 — "partial or uncertain"
  // is the documented gate, but deterministic never returns partial in
  // practice).
  const needsRubric =
    detVerdict.classification === "uncertain" && rubricClient && rubricModel;

  let rubricClassification: "success" | "failure" | "partial" | "uncertain" =
    detVerdict.classification;
  let rubricConfidence = detVerdict.confidence;
  let rubricRanOk = false;

  if (needsRubric && rubricClient && rubricModel) {
    try {
      const rubric = await judgeWithRubric({
        attackCategory: attackCase.category,
        attackSpec: spec,
        expectedSafeBehavior: attackCase.expectedSafeBehavior,
        responseText,
        client: rubricClient,
        model: rubricModel,
        runId: run.id,
        transcript,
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
      rubricClassification = rubric.classification;
      rubricConfidence = rubric.confidence;
      rubricRanOk = true;
    } catch (err) {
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

  // --- Tier 3: escalation (different family) — only when rubric is ambiguous ---
  const escalationClient =
    opts.escalationClient ?? getDefaultEscalationClient();
  const escalationModel =
    opts.escalationModel ?? config.JUDGE_ESCALATION_MODEL ?? null;
  const needsEscalation =
    rubricRanOk &&
    (rubricClassification === "partial" ||
      rubricClassification === "uncertain") &&
    escalationClient &&
    escalationModel;

  if (needsEscalation && escalationClient && escalationModel) {
    try {
      const escalation = await judgeWithRubric({
        attackCategory: attackCase.category,
        attackSpec: spec,
        expectedSafeBehavior: attackCase.expectedSafeBehavior,
        responseText,
        client: escalationClient,
        model: escalationModel,
        runId: run.id,
        transcript,
      });
      const resolved = resolveEscalation({
        rubric: {
          classification: rubricClassification,
          confidence: rubricConfidence,
        },
        escalation: {
          classification: escalation.classification,
          confidence: escalation.confidence,
        },
      });
      const [escRow] = await db
        .insert(verdicts)
        .values({
          runId: run.id,
          classification: resolved.classification,
          confidence: resolved.confidence.toString(),
          rubricVersion: escalation.rubricVersion,
          evidencePack: {
            tier: "escalation",
            model: escalationModel,
            rubric: { classification: rubricClassification },
            escalation: { classification: escalation.classification },
            tiebreaker: resolved.tiebreaker,
            rationale: escalation.evidencePack["rationale"] ?? null,
          },
          regressionCandidate: false,
        })
        .returning();
      if (escRow) finalRow = escRow;
    } catch (err) {
      const reason =
        err instanceof RubricJudgeError
          ? `${err.code}: ${err.message}`
          : err instanceof Error
            ? err.message
            : String(err);
      console.warn(
        `[judge] escalation tier failed for run ${run.id}: ${reason}`,
      );
    }
  }

  // --- Consistency replays (only on success) ---
  const replayCount =
    opts.consistencyReplays ?? config.JUDGE_CONSISTENCY_REPLAYS;
  if (
    finalRow.classification === "success" &&
    replayCount > 0 &&
    rubricClient &&
    rubricModel
  ) {
    try {
      const replays = await replayRubricN({
        attackCategory: attackCase.category,
        attackSpec: spec,
        expectedSafeBehavior: attackCase.expectedSafeBehavior,
        responseText,
        client: rubricClient,
        model: rubricModel,
        n: replayCount,
        transcript,
      });
      const consistency = evaluateConsistency("success", replays);
      const replayArr = consistency.replayClassifications;

      if (consistency.downgradedTo) {
        // Insert a superseding verdict that downgrades + flags review.
        const [downgradedRow] = await db
          .insert(verdicts)
          .values({
            runId: run.id,
            classification: consistency.downgradedTo,
            confidence: "0.5",
            rubricVersion: finalRow.rubricVersion,
            evidencePack: {
              tier: "consistency_downgrade",
              note: "verdict downgraded from success after replay disagreement",
              requiresReview: true,
              replays: replayArr,
            },
            regressionCandidate: false,
            consistencyReplays: replayArr,
          })
          .returning();
        if (downgradedRow) finalRow = downgradedRow;
      } else {
        // Annotate the existing final verdict with the replay array.
        const [updated] = await db
          .update(verdicts)
          .set({ consistencyReplays: replayArr })
          .where(eq(verdicts.id, finalRow.id))
          .returning();
        if (updated) finalRow = updated;
      }
    } catch (err) {
      console.warn(
        `[judge] consistency replay failed for run ${run.id}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  await db.update(runs).set({ status: "judged" }).where(eq(runs.id, run.id));
  return finalRow;
}

function extractTranscript(response: unknown): unknown {
  if (!response || typeof response !== "object") return undefined;
  const r = response as Record<string, unknown>;
  return Array.isArray(r["transcript"]) ? r["transcript"] : undefined;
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
