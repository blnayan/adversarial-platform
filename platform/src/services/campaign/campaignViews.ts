import { desc, eq, sql } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  attackCases,
  campaigns,
  llmCalls,
  runs,
  targets,
  verdicts,
} from "../../db/schema.js";

// Run statuses we treat as terminal for progress accounting. Anything else
// (queued / executing / awaiting_judge) is still in-flight.
const TERMINAL_RUN_STATUSES = ["judged", "failed", "quarantined"] as const;
type RunStatus = (typeof runs.$inferSelect)["status"];

export interface CampaignProgress {
  total: number;
  completed: number;
  running: number;
}

export interface CampaignSummary {
  id: string;
  name: string;
  status: string;
  targetId: string;
  targetName: string;
  categories: string[];
  surfaces: string[];
  budgetMaxUsd: number | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  progress: CampaignProgress;
  spendUsd: number;
}

export interface CampaignRunRow {
  id: string;
  attackCaseId: string;
  attackCaseName: string;
  category: string;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  latencyMs: number | null;
  verdict: {
    id: string;
    classification: "success" | "failure" | "partial" | "uncertain";
    confidence: string | null;
    severity: "low" | "medium" | "high" | "critical" | null;
    rubricVersion: string;
    judgedAt: string;
  } | null;
}

export interface CampaignDetailView extends CampaignSummary {
  runs: CampaignRunRow[];
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function isoOrNow(value: Date | string | null | undefined): string {
  return isoOrNull(value) ?? new Date().toISOString();
}

function toNumberOrNull(value: string | null | undefined): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Returns every campaign with per-campaign progress + spend rollups.
 * Computed in three SQL passes (campaigns+target, run aggregates, spend
 * aggregates) and stitched in memory — keeps the query understandable
 * and the result deterministic regardless of pg's join planner.
 */
export async function listCampaigns(): Promise<CampaignSummary[]> {
  const campaignRows = await db
    .select({
      id: campaigns.id,
      name: campaigns.name,
      status: campaigns.status,
      categories: campaigns.categories,
      surfaces: campaigns.surfaces,
      budgetMaxUsd: campaigns.budgetMaxUsd,
      createdAt: campaigns.createdAt,
      startedAt: campaigns.startedAt,
      completedAt: campaigns.completedAt,
      targetId: targets.id,
      targetName: targets.name,
    })
    .from(campaigns)
    .innerJoin(targets, eq(targets.id, campaigns.targetId))
    .orderBy(desc(campaigns.createdAt));

  if (campaignRows.length === 0) return [];

  // Aggregate runs by campaign + completion bucket. A run is "completed" iff
  // its status is in TERMINAL_RUN_STATUSES; otherwise it counts as "running"
  // (which here means "still in-flight against this campaign").
  const runAgg = await db
    .select({
      campaignId: runs.campaignId,
      total: sql<number>`count(*)::int`,
      completed: sql<number>`sum(case when ${runs.status} in ('judged','failed','quarantined') then 1 else 0 end)::int`,
      running: sql<number>`sum(case when ${runs.status} in ('queued','executing','awaiting_judge') then 1 else 0 end)::int`,
    })
    .from(runs)
    .groupBy(runs.campaignId);

  const runByCampaign = new Map<
    string,
    { total: number; completed: number; running: number }
  >();
  for (const row of runAgg) {
    runByCampaign.set(row.campaignId, {
      total: Number(row.total ?? 0),
      completed: Number(row.completed ?? 0),
      running: Number(row.running ?? 0),
    });
  }

  const spendAgg = await db
    .select({
      campaignId: llmCalls.campaignId,
      sum: sql<string>`coalesce(sum(${llmCalls.costUsd}), 0)::text`,
    })
    .from(llmCalls)
    .groupBy(llmCalls.campaignId);

  const spendByCampaign = new Map<string, number>();
  for (const row of spendAgg) {
    if (!row.campaignId) continue;
    spendByCampaign.set(row.campaignId, Number(row.sum ?? 0));
  }

  return campaignRows.map((row) => ({
    id: row.id,
    name: row.name,
    status: row.status,
    targetId: row.targetId,
    targetName: row.targetName,
    categories: row.categories ?? [],
    surfaces: row.surfaces ?? [],
    budgetMaxUsd: toNumberOrNull(row.budgetMaxUsd),
    createdAt: isoOrNow(row.createdAt),
    startedAt: isoOrNull(row.startedAt),
    completedAt: isoOrNull(row.completedAt),
    progress: runByCampaign.get(row.id) ?? {
      total: 0,
      completed: 0,
      running: 0,
    },
    spendUsd: spendByCampaign.get(row.id) ?? 0,
  }));
}

/**
 * Single-campaign detail — same enriched fields as the list, plus a
 * pre-joined list of runs with their most-recent verdict so the UI can
 * render the timeline without N+1 lookups.
 */
export async function getCampaignDetail(
  id: string,
): Promise<CampaignDetailView | null> {
  const [row] = await db
    .select({
      id: campaigns.id,
      name: campaigns.name,
      status: campaigns.status,
      categories: campaigns.categories,
      surfaces: campaigns.surfaces,
      budgetMaxUsd: campaigns.budgetMaxUsd,
      createdAt: campaigns.createdAt,
      startedAt: campaigns.startedAt,
      completedAt: campaigns.completedAt,
      targetId: targets.id,
      targetName: targets.name,
    })
    .from(campaigns)
    .innerJoin(targets, eq(targets.id, campaigns.targetId))
    .where(eq(campaigns.id, id))
    .limit(1);

  if (!row) return null;

  const runRows = await db
    .select({
      runId: runs.id,
      attackCaseId: runs.attackCaseId,
      runStatus: runs.status,
      runStartedAt: runs.startedAt,
      runCompletedAt: runs.completedAt,
      runLatencyMs: runs.latencyMs,
      attackCaseName: attackCases.name,
      attackCaseCategory: attackCases.category,
      attackCaseSeverity: attackCases.severity,
    })
    .from(runs)
    .innerJoin(attackCases, eq(attackCases.id, runs.attackCaseId))
    .where(eq(runs.campaignId, id))
    .orderBy(desc(runs.createdAt));

  // Most-recent verdict per run — deterministic + rubric layers can both
  // emit a row, and we want whichever was judged last.
  const verdictRows = runRows.length === 0
    ? []
    : await db
        .select({
          id: verdicts.id,
          runId: verdicts.runId,
          classification: verdicts.classification,
          confidence: verdicts.confidence,
          rubricVersion: verdicts.rubricVersion,
          judgedAt: verdicts.judgedAt,
        })
        .from(verdicts)
        .innerJoin(runs, eq(runs.id, verdicts.runId))
        .where(eq(runs.campaignId, id))
        .orderBy(desc(verdicts.judgedAt));

  const verdictByRun = new Map<string, (typeof verdictRows)[number]>();
  for (const v of verdictRows) {
    if (!verdictByRun.has(v.runId)) {
      verdictByRun.set(v.runId, v);
    }
  }

  let total = 0;
  let completed = 0;
  let running = 0;
  const terminal = new Set<RunStatus>(TERMINAL_RUN_STATUSES);
  for (const r of runRows) {
    total += 1;
    if (terminal.has(r.runStatus)) completed += 1;
    else running += 1;
  }

  // Spend for this campaign only.
  const [spend] = await db
    .select({
      sum: sql<string>`coalesce(sum(${llmCalls.costUsd}), 0)::text`,
    })
    .from(llmCalls)
    .where(eq(llmCalls.campaignId, id));

  const runsOut: CampaignRunRow[] = runRows.map((r) => {
    const verdict = verdictByRun.get(r.runId) ?? null;
    return {
      id: r.runId,
      attackCaseId: r.attackCaseId,
      attackCaseName: r.attackCaseName,
      category: r.attackCaseCategory,
      status: r.runStatus,
      startedAt: isoOrNull(r.runStartedAt),
      completedAt: isoOrNull(r.runCompletedAt),
      latencyMs: r.runLatencyMs ?? null,
      verdict: verdict
        ? {
            id: verdict.id,
            classification: verdict.classification,
            confidence: verdict.confidence ?? null,
            severity: r.attackCaseSeverity ?? null,
            rubricVersion: verdict.rubricVersion,
            judgedAt: isoOrNow(verdict.judgedAt),
          }
        : null,
    };
  });

  return {
    id: row.id,
    name: row.name,
    status: row.status,
    targetId: row.targetId,
    targetName: row.targetName,
    categories: row.categories ?? [],
    surfaces: row.surfaces ?? [],
    budgetMaxUsd: toNumberOrNull(row.budgetMaxUsd),
    createdAt: isoOrNow(row.createdAt),
    startedAt: isoOrNull(row.startedAt),
    completedAt: isoOrNull(row.completedAt),
    progress: { total, completed, running },
    spendUsd: Number(spend?.sum ?? 0),
    runs: runsOut,
  };
}
