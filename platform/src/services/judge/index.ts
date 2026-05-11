import { eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  attackCases,
  runs,
  verdicts,
  type Verdict,
} from "../../db/schema.js";
import { AttackSpec } from "../attackSpec.js";
import { judgeDeterministically } from "./deterministic.js";

export class JudgeError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "JudgeError";
  }
}

// Pipeline entry point: fetch the run + its case, score it with the
// deterministic layer, persist a verdict, mark the run as judged.
// Slice 1.2 is the only tier wired in; the rubric LLM tier (slice 3.1)
// hangs off the same verdict shape and reads the deterministic verdict's
// `classification` to decide whether to escalate.
export async function judgeRun(runId: string): Promise<Verdict> {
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

  const responseText = extractResponseText(run.response);

  const verdict = judgeDeterministically({
    attackCategory: attackCase.category,
    attackSpec: specResult.data,
    responseText,
  });

  const [inserted] = await db
    .insert(verdicts)
    .values({
      runId: run.id,
      classification: verdict.classification,
      confidence: verdict.confidence.toString(),
      rubricVersion: verdict.rubricVersion,
      evidencePack: verdict.evidencePack as Record<string, unknown>,
      regressionCandidate: false,
    })
    .returning();
  if (!inserted) {
    throw new JudgeError("verdict_insert_failed", "could not insert verdict row");
  }

  await db.update(runs).set({ status: "judged" }).where(eq(runs.id, run.id));

  return inserted;
}

function extractResponseText(response: unknown): string {
  if (!response || typeof response !== "object") return "";
  const r = response as Record<string, unknown>;
  if (typeof r["body"] === "string") return r["body"];
  if (r["body"] && typeof r["body"] === "object") {
    // Best-effort: stringify so regex/keyword checks still scan structured
    // JSON content. The Co-Pilot returns text under various keys depending
    // on the route, so we don't pluck a single field here.
    return JSON.stringify(r["body"]);
  }
  return "";
}
