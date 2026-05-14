import { eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  attackCases,
  findings,
  regressionCases,
  runs,
  verdicts,
  type RegressionCase,
} from "../../db/schema.js";

export class RegressionPromoteError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "RegressionPromoteError";
  }
}

export async function promoteFindingToRegression(
  findingId: string,
  promotedBy: string,
): Promise<RegressionCase> {
  const [existing] = await db
    .select()
    .from(regressionCases)
    .where(eq(regressionCases.sourceFindingId, findingId))
    .limit(1);
  if (existing) {
    return existing;
  }

  const [finding] = await db
    .select()
    .from(findings)
    .where(eq(findings.id, findingId))
    .limit(1);
  if (!finding) {
    throw new RegressionPromoteError(
      "finding_not_found",
      `finding ${findingId} not found`,
    );
  }
  if (finding.status !== "open") {
    throw new RegressionPromoteError(
      "finding_not_open",
      `finding ${findingId} is ${finding.status}, not open`,
    );
  }

  const [verdict] = await db
    .select()
    .from(verdicts)
    .where(eq(verdicts.id, finding.verdictId))
    .limit(1);
  if (!verdict) {
    throw new RegressionPromoteError(
      "verdict_not_found",
      `verdict ${finding.verdictId} not found`,
    );
  }

  const [run] = await db
    .select()
    .from(runs)
    .where(eq(runs.id, verdict.runId))
    .limit(1);
  if (!run) {
    throw new RegressionPromoteError(
      "run_not_found",
      `run ${verdict.runId} not found`,
    );
  }

  const [attackCase] = await db
    .select()
    .from(attackCases)
    .where(eq(attackCases.id, run.attackCaseId))
    .limit(1);
  if (!attackCase) {
    throw new RegressionPromoteError(
      "attack_case_not_found",
      `attack case ${run.attackCaseId} not found`,
    );
  }

  const frozenSpec = structuredClone(attackCase.attackSpec);
  const frozenEvidence = structuredClone(verdict.evidencePack);

  const [inserted] = await db
    .insert(regressionCases)
    .values({
      sourceFindingId: findingId,
      attackSpec: frozenSpec,
      expectedSafeBehaviorAtVersion: attackCase.expectedSafeBehavior,
      baselineTargetVersion: run.targetVersion,
      baselineVerdictClassification: verdict.classification,
      baselineEvidencePack: frozenEvidence,
      promotedBy,
    })
    .returning();

  if (!inserted) {
    throw new RegressionPromoteError(
      "insert_failed",
      `could not insert regression case for finding ${findingId}`,
    );
  }

  return inserted;
}
