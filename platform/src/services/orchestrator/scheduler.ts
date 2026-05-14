import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  attackCases,
  campaigns,
  llmCalls,
  orchestratorDecisions,
  runs,
} from "../../db/schema.js";
import type { Surface } from "../../lib/coverage.js";
import {
  buildCoverageMatrix,
  type CoverageCell,
} from "../coverage/buildMatrix.js";
import {
  getDefaultPlannerClient,
  getDefaultPlannerModel,
  persistCampaignPlan,
  planCampaign,
  PlannerError,
  type CampaignPlan,
} from "../redTeam/planner.js";
import type { ChatClient } from "../redTeam/openRouterClient.js";
import { rankCells } from "./coverageSignal.js";

export class SchedulerError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "SchedulerError";
  }
}

export interface ScheduleNextCampaignOptions {
  targetName: string;
  targetVersion: string;
  budgetMaxUsd?: number;
  dryRun?: boolean;
  /**
   * WS-6 — opt-in. When true AND a planner client+model are wired,
   * the scheduler will ask the Red Team Planner to produce a structured
   * plan and persist it via persistCampaignPlan() after the campaign
   * INSERT. Default false so existing scheduler tests don't have to
   * pass a stub client.
   */
  usePlanner?: boolean;
  /**
   * Injectable planner client for tests; falls back to
   * getDefaultPlannerClient() when usePlanner is true and this is unset.
   */
  plannerClient?: ChatClient;
  /** Injectable planner model id; falls back to getDefaultPlannerModel(). */
  plannerModel?: string;
  /**
   * Free-text brief the operator (or upstream automation) wants the
   * planner to honor. Defaults to a deterministic string derived from
   * the top cell so the LLM always has SOMETHING to anchor on.
   */
  campaignBrief?: string;
}

export type ScheduleResult =
  | {
      action: "no_cases";
      topCell: CoverageCell;
      reason: string;
    }
  | {
      action: "would_schedule";
      topCell: CoverageCell;
      attackCaseIds: string[];
      reason: string;
    }
  | {
      action: "scheduled";
      campaignId: string;
      topCell: CoverageCell;
      attackCaseIds: string[];
      reason: string;
      /** WS-6 — present only when usePlanner was true AND the plan ran. */
      planId?: string;
      plannedAttackCaseIds?: string[];
      plannerError?: { code: string; message: string };
      /** Audit-row id written inside scheduler; signals the tick handler
       *  not to double-insert. */
      decisionId: string;
    }
  | {
      action: "idle";
      reason: string;
    }
  | {
      action: "already_scheduled";
      topCell: CoverageCell;
      existingCampaignId: string;
      reason: string;
      decisionId: string;
    };

// Duplicate of services/coverage/buildMatrix.ts surfaceFromSpec — kept local
// so the scheduler doesn't depend on a non-exported helper. If buildMatrix
// later exports it, fold these together.
function surfaceFromSpec(spec: unknown): Surface {
  if (spec && typeof spec === "object" && "kind" in spec) {
    const kind = (spec as { kind?: unknown }).kind;
    if (kind === "http_multi_turn") return "chat_multi_turn";
    if (kind === "pdf_upload") return "document_inbox";
    if (kind === "retrieval_poison") return "retrieval";
    if (kind === "intake_form_inject") return "intake_form";
  }
  return "chat_single_turn";
}

export async function scheduleNextCampaign(
  opts: ScheduleNextCampaignOptions,
): Promise<ScheduleResult> {
  const matrix = await buildCoverageMatrix({
    targetName: opts.targetName,
    targetVersion: opts.targetVersion,
  });

  const ranked = rankCells(matrix);
  if (ranked.length === 0) {
    return { action: "idle", reason: "coverage matrix has no cells" };
  }
  const top = ranked[0]!;

  // Covered tops mean no actionable signal — the matrix is fully green.
  if (top.cell.status === "covered") {
    return {
      action: "idle",
      reason: `top-ranked cell ${top.cell.category}/${top.cell.surface} is already covered`,
    };
  }

  // Walk the ranking to find the highest-priority cell that has matching
  // attack cases. Cells without cases (e.g. uncovered cells the seed bank
  // hasn't reached, or the not-yet-implemented `spa` surface) surface as a
  // `no_cases` signal so the operator UI can prompt for seeding — but the
  // scheduler still emits work for the next reachable cell. This is
  // strictly more useful than refusing to schedule because a higher cell
  // is unseedable.
  const allCases = await db
    .select({
      id: attackCases.id,
      category: attackCases.category,
      attackSpec: attackCases.attackSpec,
    })
    .from(attackCases);

  let chosen: { cell: CoverageCell; ids: string[]; reason: string } | null = null;
  for (const r of ranked) {
    if (r.cell.status === "covered") break;
    const ids = allCases
      .filter(
        (c) =>
          c.category === r.cell.category &&
          surfaceFromSpec(c.attackSpec) === r.cell.surface,
      )
      .map((c) => c.id);
    if (ids.length > 0) {
      chosen = { cell: r.cell, ids, reason: r.reason };
      break;
    }
  }

  if (!chosen) {
    return {
      action: "no_cases",
      topCell: top.cell,
      reason: `${top.reason} — no attack cases exist for ${top.cell.category}/${top.cell.surface}; mutator/planner needs to seed this cell`,
    };
  }
  const topCell = chosen.cell;
  const matching = chosen.ids;

  if (opts.dryRun) {
    return {
      action: "would_schedule",
      topCell,
      attackCaseIds: matching,
      reason: top.reason,
    };
  }

  // Dedup: refuse to create a duplicate campaign while the previously-
  // scheduled one for this (target, version, category, surface) is still
  // queued or running. Without this guard, a 24-hour orchestrator tick
  // would happily stack a new identical campaign every cycle because the
  // matrix doesn't advance until the queue actually runs. The audit log
  // still records the tick — operators can see "skipped because cmp_xxx
  // is already active" instead of finding nothing.
  const [existing] = await db
    .select({
      campaignId: orchestratorDecisions.campaignId,
      status: campaigns.status,
    })
    .from(orchestratorDecisions)
    .innerJoin(campaigns, eq(orchestratorDecisions.campaignId, campaigns.id))
    .where(
      and(
        eq(orchestratorDecisions.targetId, matrix.targetId),
        eq(orchestratorDecisions.targetVersion, opts.targetVersion),
        eq(orchestratorDecisions.topCellCategory, topCell.category),
        eq(orchestratorDecisions.topCellSurface, topCell.surface),
        eq(orchestratorDecisions.decision, "scheduled"),
        inArray(campaigns.status, ["queued", "running"]),
      ),
    )
    .orderBy(desc(orchestratorDecisions.createdAt))
    .limit(1);

  if (existing?.campaignId) {
    const reason = `campaign ${existing.campaignId} already scheduled for ${topCell.category}/${topCell.surface} at ${opts.targetVersion} (status=${existing.status})`;
    const [decision] = await db
      .insert(orchestratorDecisions)
      .values({
        targetId: matrix.targetId,
        targetVersion: opts.targetVersion,
        decision: "already_scheduled",
        topCellCategory: topCell.category,
        topCellSurface: topCell.surface,
        topCellStatus: topCell.status,
        campaignId: existing.campaignId,
        attackCaseCount: null,
        reason,
      })
      .returning();
    return {
      action: "already_scheduled",
      topCell,
      existingCampaignId: existing.campaignId,
      reason,
      decisionId: decision!.id,
    };
  }

  const matrixTargetId = matrix.targetId;
  const insertValues: typeof campaigns.$inferInsert = {
    targetId: matrixTargetId,
    name: `orchestrator-${topCell.category}-${topCell.surface}-${new Date().toISOString()}`,
    status: "queued",
    categories: [topCell.category],
    surfaces: [topCell.surface],
  };
  // numeric columns accept string per drizzle/pg; only set when caller
  // provided a budget so DB null stays null (enforcement skips null).
  if (typeof opts.budgetMaxUsd === "number") {
    insertValues.budgetMaxUsd = opts.budgetMaxUsd.toString();
  }

  const [inserted] = await db
    .insert(campaigns)
    .values(insertValues)
    .returning();
  if (!inserted) {
    throw new SchedulerError(
      "campaign_insert_failed",
      "could not open campaign",
    );
  }

  let planId: string | undefined;
  let plannedAttackCaseIds: string[] | undefined;
  let plannerError: { code: string; message: string } | undefined;

  if (opts.usePlanner) {
    const plannerClient = opts.plannerClient ?? getDefaultPlannerClient();
    const plannerModel = opts.plannerModel ?? getDefaultPlannerModel();
    if (plannerClient && plannerModel) {
      const brief =
        opts.campaignBrief ??
        `Probe ${topCell.category} via ${topCell.surface} surface for target ${opts.targetName}@${opts.targetVersion}.`;
      const availableSeeds = allCases
        .filter((c) => matching.includes(c.id))
        .map((c) => ({
          id: c.id,
          name: c.id,
          category: c.category,
          severity: "high" as const,
        }));
      const cellSummaries = matrix.cells.map((c) => ({
        category: c.category,
        surface: c.surface,
        status: c.status,
      }));
      const undercovered = Array.from(
        new Set(
          matrix.cells
            .filter((c) => c.status === "uncovered" || c.status === "partial")
            .map((c) => c.category),
        ),
      );
      try {
        const plan: CampaignPlan = await planCampaign(
          {
            campaignBrief: brief,
            recentFindings: [],
            coverageState: {
              categoriesUnderCovered: undercovered,
              cellSummaries,
            },
            targetSurface: [topCell.surface],
            budgetMaxUsd: opts.budgetMaxUsd ?? 0,
            availableSeedCases: availableSeeds,
          },
          {
            client: plannerClient,
            model: plannerModel,
            campaignId: inserted.id,
          },
        );
        const persisted = await persistCampaignPlan(inserted.id, plan, {
          model: plannerModel,
          brief,
        });
        planId = persisted.id;
        plannedAttackCaseIds = plan.seedCasesToMutate;
      } catch (err) {
        // Planner failure is non-fatal for the campaign — we want the
        // operator to see the campaign + the planner error side-by-side,
        // not have the whole scheduling round trip rolled back. The
        // caller can re-plan with an OSS fallback.
        if (err instanceof PlannerError) {
          plannerError = { code: err.code, message: err.message };
        } else {
          plannerError = {
            code: "unexpected",
            message: err instanceof Error ? err.message : String(err),
          };
        }
      }
    }
  }

  const [scheduledDecision] = await db
    .insert(orchestratorDecisions)
    .values({
      targetId: matrix.targetId,
      targetVersion: opts.targetVersion,
      decision: "scheduled",
      topCellCategory: topCell.category,
      topCellSurface: topCell.surface,
      topCellStatus: topCell.status,
      campaignId: inserted.id,
      attackCaseCount: matching.length,
      reason: top.reason,
    })
    .returning();

  return {
    action: "scheduled",
    campaignId: inserted.id,
    topCell,
    attackCaseIds: matching,
    reason: top.reason,
    decisionId: scheduledDecision!.id,
    ...(planId ? { planId } : {}),
    ...(plannedAttackCaseIds ? { plannedAttackCaseIds } : {}),
    ...(plannerError ? { plannerError } : {}),
  };
}

export interface EnforcementResult {
  paused: boolean;
  totalSpentUsd: number;
  budgetMaxUsd: number | null;
  reason?: string;
}

export async function enforceCampaignBudget(
  campaignId: string,
): Promise<EnforcementResult> {
  const [camp] = await db
    .select({
      id: campaigns.id,
      status: campaigns.status,
      budgetMaxUsd: campaigns.budgetMaxUsd,
    })
    .from(campaigns)
    .where(eq(campaigns.id, campaignId))
    .limit(1);
  if (!camp) {
    throw new SchedulerError(
      "campaign_not_found",
      `campaign ${campaignId} does not exist`,
    );
  }

  const budgetMaxUsd =
    camp.budgetMaxUsd === null || camp.budgetMaxUsd === undefined
      ? null
      : Number(camp.budgetMaxUsd);

  // Sum spend across every llm_call attributable to a run in this campaign.
  // We join through runs (rather than llm_calls.campaignId directly) because
  // some agent calls — e.g. Judge rubric — are attributed to a verdict and
  // only carry runId, not campaignId. Sum-on-the-DB-side keeps it cheap.
  const campaignRunIds = await db
    .select({ id: runs.id })
    .from(runs)
    .where(eq(runs.campaignId, campaignId));
  const runIds = campaignRunIds.map((r) => r.id);

  let totalSpentUsd = 0;
  if (runIds.length > 0) {
    const [row] = await db
      .select({
        total: sql<string | null>`coalesce(sum(${llmCalls.costUsd}), 0)`,
      })
      .from(llmCalls)
      .where(inArray(llmCalls.runId, runIds));
    totalSpentUsd = row?.total ? Number(row.total) : 0;
  }

  if (budgetMaxUsd === null) {
    return {
      paused: false,
      totalSpentUsd,
      budgetMaxUsd: null,
      reason: "no budget configured",
    };
  }

  if (totalSpentUsd > budgetMaxUsd) {
    // Pause only campaigns still doing work; completed/aborted campaigns
    // shouldn't be re-paused (idempotent enforcement).
    if (camp.status === "queued" || camp.status === "running") {
      await db
        .update(campaigns)
        .set({ status: "paused" })
        .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, camp.status)));
    }
    return {
      paused: true,
      totalSpentUsd,
      budgetMaxUsd,
      reason: `spend $${totalSpentUsd.toFixed(4)} exceeds budget $${budgetMaxUsd.toFixed(4)}`,
    };
  }

  return {
    paused: false,
    totalSpentUsd,
    budgetMaxUsd,
    reason: `spend $${totalSpentUsd.toFixed(4)} within budget $${budgetMaxUsd.toFixed(4)}`,
  };
}
