import { and, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  attackCases,
  campaigns,
  findings,
  llmCalls,
  runs,
  targets,
  verdicts,
} from "../../db/schema.js";

export type VerdictClassification =
  | "success"
  | "failure"
  | "partial"
  | "uncertain";

export type Severity = "low" | "medium" | "high" | "critical";

export interface RecentVerdict {
  id: string;
  runId: string;
  classification: VerdictClassification;
  category: string;
  targetName: string;
  severity: Severity | null;
  judgedAt: string;
}

export interface Overview {
  activeCampaigns: number;
  inFlightRuns: number;
  pendingApprovals: number;
  todaySpendUsd: number;
  budgetMaxUsd: number | null;
  recentVerdicts: RecentVerdict[];
  asOf: string;
}

const ACTIVE_CAMPAIGN_STATUSES = ["queued", "running"] as const;
const IN_FLIGHT_RUN_STATUSES = [
  "queued",
  "executing",
  "awaiting_judge",
] as const;

function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

// Keep the latest verdict per run from a list already sorted by
// judgedAt desc, then cap at `limit`. The recent-verdicts feed needs
// run-level uniqueness so deterministic + rubric layers on the same
// run don't render as two separate entries.
function dedupeByRun<T extends { runId: string }>(rows: T[], limit: number): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.runId)) continue;
    seen.add(r.runId);
    out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}

export async function getOverview(
  opts: { recentLimit?: number; now?: Date } = {},
): Promise<Overview> {
  const now = opts.now ?? new Date();
  const todayStart = startOfUtcDay(now);
  const recentLimit = opts.recentLimit ?? 12;

  const [
    activeCampaignsRows,
    inFlightRunsRows,
    pendingApprovalsRows,
    spendRows,
    budgetRows,
    recentRows,
  ] = await Promise.all([
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(campaigns)
      .where(inArray(campaigns.status, [...ACTIVE_CAMPAIGN_STATUSES])),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(runs)
      .where(inArray(runs.status, [...IN_FLIGHT_RUN_STATUSES])),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(findings)
      .where(eq(findings.status, "pending_review")),
    db
      .select({
        sum: sql<string>`coalesce(sum(${llmCalls.costUsd}), 0)::text`,
      })
      .from(llmCalls)
      .where(gte(llmCalls.createdAt, todayStart)),
    db
      .select({
        sum: sql<string | null>`sum(${campaigns.budgetMaxUsd})::text`,
      })
      .from(campaigns)
      .where(
        and(
          inArray(campaigns.status, [...ACTIVE_CAMPAIGN_STATUSES]),
          isNotNull(campaigns.budgetMaxUsd),
        ),
      ),
    // Fetch a window of recent verdicts wider than recentLimit so we have
    // material to dedupe by run before slicing. Runs can carry both a
    // deterministic and a rubric verdict; surfacing both makes the "recent
    // verdicts" feed look like the same campaign judged twice.
    db
      .select({
        id: verdicts.id,
        runId: verdicts.runId,
        classification: verdicts.classification,
        judgedAt: verdicts.judgedAt,
        targetName: targets.name,
        category: attackCases.category,
        severity: attackCases.severity,
      })
      .from(verdicts)
      .innerJoin(runs, eq(runs.id, verdicts.runId))
      .innerJoin(targets, eq(targets.id, runs.targetId))
      .innerJoin(attackCases, eq(attackCases.id, runs.attackCaseId))
      .orderBy(desc(verdicts.judgedAt))
      .limit(recentLimit * 4),
  ]);

  return {
    activeCampaigns: Number(activeCampaignsRows[0]?.n ?? 0),
    inFlightRuns: Number(inFlightRunsRows[0]?.n ?? 0),
    pendingApprovals: Number(pendingApprovalsRows[0]?.n ?? 0),
    todaySpendUsd: Number(spendRows[0]?.sum ?? 0),
    budgetMaxUsd:
      budgetRows[0]?.sum == null ? null : Number(budgetRows[0].sum),
    recentVerdicts: dedupeByRun(recentRows, recentLimit).map((row) => ({
      id: row.id,
      runId: row.runId,
      classification: row.classification as VerdictClassification,
      category: row.category,
      targetName: row.targetName,
      severity: row.severity ?? null,
      judgedAt:
        row.judgedAt instanceof Date
          ? row.judgedAt.toISOString()
          : String(row.judgedAt),
    })),
    asOf: now.toISOString(),
  };
}
