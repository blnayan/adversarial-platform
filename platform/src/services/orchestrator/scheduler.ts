import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  attackCases,
  campaigns,
  llmCalls,
  runs,
} from "../../db/schema.js";
import type { Surface } from "../../lib/coverage.js";
import {
  buildCoverageMatrix,
  type CoverageCell,
} from "../coverage/buildMatrix.js";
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
    }
  | {
      action: "idle";
      reason: string;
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

  const matrixTargetId = matrix.targetId;
  const insertValues: typeof campaigns.$inferInsert = {
    targetId: matrixTargetId,
    name: `orchestrator-${topCell.category}-${topCell.surface}-${new Date().toISOString()}`,
    status: "queued",
    categories: [topCell.category],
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

  return {
    action: "scheduled",
    campaignId: inserted.id,
    topCell,
    attackCaseIds: matching,
    reason: top.reason,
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
