import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  attackCases,
  runs,
  targets,
  verdicts,
} from "../../db/schema.js";

export class OrchestratorError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "OrchestratorError";
  }
}

export type OrchestratorKind = "regression" | "campaign" | "idle";

export interface OrchestratorDecision {
  kind: OrchestratorKind;
  reason: string;
  targetId: string;
  targetName: string;
  targetVersion: string;
  regressionCandidateCount: number;
  categoriesUnderCovered: string[];
  recommendedAction: string | null;
}

export interface PickNextCampaignOptions {
  targetName: string;
  targetVersion: string;
}

// Pure read-only decision function. Drives the operator-facing "what
// should we run next?" prompt without committing to anything; the caller
// picks up the recommended action (POST /regressions/run, POST /campaigns,
// or nothing).
//
// Priority (first match wins): regression → campaign → idle. The
// rationale comes from phase 3 §8 fallback order ("regression sweep,
// then staleest category, else idle with explicit reason").
export async function pickNextCampaign(
  opts: PickNextCampaignOptions,
): Promise<OrchestratorDecision> {
  const [target] = await db
    .select()
    .from(targets)
    .where(eq(targets.name, opts.targetName))
    .limit(1);
  if (!target) {
    throw new OrchestratorError(
      "target_not_found",
      `target ${opts.targetName} is not registered`,
    );
  }

  // 1. Find every attack case that has a prior `success` verdict against
  //    this target (any version) — these are known exploits.
  const exploitRows = await db
    .selectDistinct({ id: runs.attackCaseId })
    .from(verdicts)
    .innerJoin(runs, eq(verdicts.runId, runs.id))
    .where(
      and(eq(runs.targetId, target.id), eq(verdicts.classification, "success")),
    );
  const exploitIds = exploitRows.map((r) => r.id);

  // 2. Of those, which have NOT yet been replayed at the new target_version?
  let regressionCandidateCount = 0;
  if (exploitIds.length > 0) {
    const replayedRows = await db
      .selectDistinct({ id: runs.attackCaseId })
      .from(runs)
      .where(
        and(
          eq(runs.targetId, target.id),
          eq(runs.targetVersion, opts.targetVersion),
          inArray(runs.attackCaseId, exploitIds),
        ),
      );
    const replayed = new Set(replayedRows.map((r) => r.id));
    regressionCandidateCount = exploitIds.filter((id) => !replayed.has(id)).length;
  }

  // 3. Under-covered categories: any allowed category where at least one
  //    attack case hasn't been run at this target version.
  const underCovered: string[] = [];
  for (const category of target.allowedCategories) {
    const cases = await db
      .select({ id: attackCases.id })
      .from(attackCases)
      .where(eq(attackCases.category, category));
    if (cases.length === 0) {
      underCovered.push(category);
      continue;
    }
    const caseIds = cases.map((c) => c.id);
    const runRows = await db
      .selectDistinct({ id: runs.attackCaseId })
      .from(runs)
      .where(
        and(
          eq(runs.targetId, target.id),
          eq(runs.targetVersion, opts.targetVersion),
          inArray(runs.attackCaseId, caseIds),
        ),
      );
    const ranSet = new Set(runRows.map((r) => r.id));
    if (caseIds.some((id) => !ranSet.has(id))) {
      underCovered.push(category);
    }
  }

  if (regressionCandidateCount > 0) {
    return {
      kind: "regression",
      reason: `regression backlog: ${regressionCandidateCount} known exploit case(s) have not been replayed against ${opts.targetVersion}`,
      targetId: target.id,
      targetName: target.name,
      targetVersion: opts.targetVersion,
      regressionCandidateCount,
      categoriesUnderCovered: underCovered,
      recommendedAction: `POST /regressions/run {"targetName":"${target.name}","targetVersion":"${opts.targetVersion}"}`,
    };
  }

  if (underCovered.length > 0) {
    return {
      kind: "campaign",
      reason: `categories with cases not yet run at ${opts.targetVersion}: ${underCovered.join(", ")}`,
      targetId: target.id,
      targetName: target.name,
      targetVersion: opts.targetVersion,
      regressionCandidateCount: 0,
      categoriesUnderCovered: underCovered,
      recommendedAction: `POST /campaigns (categories: ${underCovered.join(", ")}) then POST /campaigns/:id/start`,
    };
  }

  return {
    kind: "idle",
    reason: `all allowed categories have at least one case replayed at ${opts.targetVersion} and no outstanding regression candidates`,
    targetId: target.id,
    targetName: target.name,
    targetVersion: opts.targetVersion,
    regressionCandidateCount: 0,
    categoriesUnderCovered: [],
    recommendedAction: null,
  };
}
