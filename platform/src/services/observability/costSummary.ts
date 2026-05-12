import { and, eq, gte, lte, type SQL } from "drizzle-orm";
import { db } from "../../db/client.js";
import { llmCalls } from "../../db/schema.js";

export interface AgentBreakdown {
  callCount: number;
  tokens: number;
  costUsd: number;
}

export interface CostSummary {
  totalCallCount: number;
  totalCostUsd: number;
  totalTokens: number;
  byAgent: Record<string, AgentBreakdown>;
  byModel: Record<string, AgentBreakdown>;
  /**
   * Number of llm_calls rows with cost_usd = null (model wasn't in the
   * price table at recording time). These rows still contribute to the
   * token totals so missing pricing doesn't silently hide volume.
   */
  callsWithoutPricing: number;
}

export interface CostSummaryFilters {
  since?: Date;
  until?: Date;
  agentRole?: string;
}

const ZERO_BREAKDOWN = (): AgentBreakdown => ({
  callCount: 0,
  tokens: 0,
  costUsd: 0,
});

export async function costSummary(
  filters: CostSummaryFilters = {},
): Promise<CostSummary> {
  const conditions: SQL[] = [];
  if (filters.since) conditions.push(gte(llmCalls.createdAt, filters.since));
  if (filters.until) conditions.push(lte(llmCalls.createdAt, filters.until));
  if (filters.agentRole) {
    // We don't pre-validate against the enum here — the route layer does.
    conditions.push(
      eq(llmCalls.agentRole, filters.agentRole as "red_team_mutator"),
    );
  }

  const where = conditions.length === 1 ? conditions[0] : and(...conditions);

  const rows = await db.select().from(llmCalls).where(where);

  const summary: CostSummary = {
    totalCallCount: rows.length,
    totalCostUsd: 0,
    totalTokens: 0,
    byAgent: {},
    byModel: {},
    callsWithoutPricing: 0,
  };

  for (const row of rows) {
    const tokens = row.totalTokens ?? 0;
    const cost = row.costUsd === null ? 0 : Number(row.costUsd);
    if (row.costUsd === null) summary.callsWithoutPricing += 1;

    summary.totalTokens += tokens;
    summary.totalCostUsd += cost;

    const agentBucket =
      summary.byAgent[row.agentRole] ?? ZERO_BREAKDOWN();
    agentBucket.callCount += 1;
    agentBucket.tokens += tokens;
    agentBucket.costUsd += cost;
    summary.byAgent[row.agentRole] = agentBucket;

    const modelBucket =
      summary.byModel[row.model] ?? ZERO_BREAKDOWN();
    modelBucket.callCount += 1;
    modelBucket.tokens += tokens;
    modelBucket.costUsd += cost;
    summary.byModel[row.model] = modelBucket;
  }

  return summary;
}
