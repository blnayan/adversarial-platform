import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  attackCases,
  campaigns,
  findings,
  regressionCases,
  runs,
  targets,
  verdicts,
} from "../../db/schema.js";
import { executeRun } from "../attackExecutor.js";
import { eventBus } from "../observability/eventBus.js";

export class RegressionError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "RegressionError";
  }
}

export type RegressionStatus = "fixed" | "still_open" | "reopened";

export interface RegressionCaseResult {
  attackCaseId: string;
  attackCaseName: string;
  category: string;
  /** Most-recent prior verdict classification before this regression run. */
  priorClassification: "success" | "failure" | "partial" | "uncertain";
  newClassification: "success" | "failure" | "partial" | "uncertain" | null;
  status: RegressionStatus | null;
  newRunId: string | null;
  error: string | null;
}

export interface RegressionSummary {
  /** Null when no regression cases existed to replay — no campaign was
   *  created in that branch (we used to insert an empty campaign row
   *  that immediately marked itself completed; that polluted the UI). */
  campaignId: string | null;
  targetId: string;
  targetVersion: string;
  bucket: {
    fixed: number;
    stillOpen: number;
    reopened: number;
    errored: number;
  };
  cases: RegressionCaseResult[];
}

export interface RunRegressionOptions {
  targetName: string;
  targetVersion: string;
}

// Replays every attack case that has at least one prior `success` verdict
// against the named target. Per-case status is computed from the
// most-recent-prior verdict vs the new verdict:
//
//   new=success && prior=success  → still_open
//   new=success && prior!=success → reopened
//   new!=success                  → fixed
//
// Runs go through the regular executor → judge pipeline, so the new
// verdict carries the same rubric version + evidence shape as any other.
export async function runRegression(
  opts: RunRegressionOptions,
): Promise<RegressionSummary> {
  const [target] = await db
    .select()
    .from(targets)
    .where(eq(targets.name, opts.targetName))
    .limit(1);
  if (!target) {
    throw new RegressionError(
      "target_not_found",
      `target ${opts.targetName} is not registered`,
    );
  }

  // Pull attack-case IDs that have at least one historical success verdict
  // against this specific target.
  const exploitCaseRows = await db
    .selectDistinct({ id: runs.attackCaseId })
    .from(verdicts)
    .innerJoin(runs, eq(verdicts.runId, runs.id))
    .where(
      and(eq(runs.targetId, target.id), eq(verdicts.classification, "success")),
    );

  const exploitCaseIds = exploitCaseRows.map((r) => r.id);

  const results: RegressionCaseResult[] = [];
  const bucket = { fixed: 0, stillOpen: 0, reopened: 0, errored: 0 };

  // Early exit when there's nothing to replay. Previously this branch
  // inserted a regression campaign and instantly marked it completed,
  // which polluted the campaigns list with empty `regression-<ISO>`
  // rows on every new-version trigger. With zero cases there's nothing
  // for the operator to inspect; skip the campaign row entirely.
  if (exploitCaseIds.length === 0) {
    return {
      campaignId: null,
      targetId: target.id,
      targetVersion: opts.targetVersion,
      bucket,
      cases: results,
    };
  }

  const [campaign] = await db
    .insert(campaigns)
    .values({
      targetId: target.id,
      name: `regression-${new Date().toISOString()}`,
      status: "running",
      categories: [],
      startedAt: new Date(),
    })
    .returning();
  if (!campaign) {
    throw new RegressionError(
      "campaign_insert_failed",
      "could not open regression campaign",
    );
  }
  eventBus.safeEmit("campaign.started", {
    campaignId: campaign.id,
    status: "running",
  });

  const cases = await db
    .select()
    .from(attackCases)
    .where(inArray(attackCases.id, exploitCaseIds));

  for (const c of cases) {
    const priorVerdictRows = await db
      .select({ classification: verdicts.classification })
      .from(verdicts)
      .innerJoin(runs, eq(verdicts.runId, runs.id))
      .where(and(eq(runs.targetId, target.id), eq(runs.attackCaseId, c.id)))
      .orderBy(desc(verdicts.judgedAt))
      .limit(1);
    const priorClassification = priorVerdictRows[0]?.classification ?? "success";

    try {
      const run = await executeRun({
        campaignId: campaign.id,
        attackCaseId: c.id,
        targetId: target.id,
        targetVersion: opts.targetVersion,
        parentTraceId: null,
      });

      // After slice 3.1 a run can have multiple verdicts (deterministic +
      // rubric). Pick the most-recent one as the "active" verdict.
      const [newVerdict] = await db
        .select()
        .from(verdicts)
        .where(eq(verdicts.runId, run.id))
        .orderBy(desc(verdicts.judgedAt))
        .limit(1);
      const newClassification = newVerdict?.classification ?? null;

      let status: RegressionStatus | null = null;
      if (newClassification === "success") {
        status = priorClassification === "success" ? "still_open" : "reopened";
      } else if (newClassification !== null) {
        status = "fixed";
      }

      // WS-5 cursor update: advance the regression_cases row(s) that
      // were promoted from this attack case so /regressions and the
      // drift signal reflect the latest replay. Match by walking the
      // promoted finding chain — regression_case.sourceFindingId →
      // finding.verdictId → verdict.runId → run.attackCaseId. Multiple
      // findings can share an attack case across versions, so update
      // every matching regression_case row. Best-effort: any failure
      // here is logged but doesn't poison the sweep result.
      if (newClassification !== null) {
        try {
          const sourceRows = await db
            .select({ regressionId: regressionCases.id })
            .from(regressionCases)
            .innerJoin(findings, eq(findings.id, regressionCases.sourceFindingId))
            .innerJoin(verdicts, eq(verdicts.id, findings.verdictId))
            .innerJoin(runs, eq(runs.id, verdicts.runId))
            .where(eq(runs.attackCaseId, c.id));
          for (const row of sourceRows) {
            await db
              .update(regressionCases)
              .set({
                lastReplayedVersion: opts.targetVersion,
                lastReplayedAt: new Date(),
                lastReplayVerdict: newClassification,
              })
              .where(eq(regressionCases.id, row.regressionId));
          }
        } catch (err) {
          console.warn(
            `[runRegression] failed to update regression_cases cursor for ${c.id}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      results.push({
        attackCaseId: c.id,
        attackCaseName: c.name,
        category: c.category,
        priorClassification,
        newClassification,
        status,
        newRunId: run.id,
        error: null,
      });

      switch (status) {
        case "fixed":
          bucket.fixed += 1;
          break;
        case "still_open":
          bucket.stillOpen += 1;
          break;
        case "reopened":
          bucket.reopened += 1;
          break;
        case null:
          bucket.errored += 1;
          break;
      }
    } catch (err) {
      results.push({
        attackCaseId: c.id,
        attackCaseName: c.name,
        category: c.category,
        priorClassification,
        newClassification: null,
        status: null,
        newRunId: null,
        error: err instanceof Error ? err.message : String(err),
      });
      bucket.errored += 1;
    }
  }

  await db
    .update(campaigns)
    .set({ status: "completed", completedAt: new Date() })
    .where(eq(campaigns.id, campaign.id));

  return {
    campaignId: campaign.id,
    targetId: target.id,
    targetVersion: opts.targetVersion,
    bucket,
    cases: results,
  };
}
