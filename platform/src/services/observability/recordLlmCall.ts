import { eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  findings,
  llmCalls,
  runs,
  verdicts,
  type LlmCall,
} from "../../db/schema.js";
import type { ChatCompletionUsage } from "../redTeam/openRouterClient.js";
import { estimateCost } from "./pricing.js";
import { getTracer } from "./tracer.js";

// In-process LRU-ish cache of run.id -> campaign.id. Judge rubric is the
// hottest caller of recordLlmCall (one row per consistency replay per
// verdict per run) and the campaign_id resolution walk would otherwise
// fire one DB roundtrip per call. Cap is intentionally small — runs are
// short-lived from a hot-path perspective, the cache turns over fast.
const RUN_TO_CAMPAIGN_CACHE_MAX = 256;
const runToCampaignCache = new Map<string, string | null>();
function rememberRunCampaign(runId: string, campaignId: string | null): void {
  if (runToCampaignCache.has(runId)) {
    runToCampaignCache.delete(runId);
  } else if (runToCampaignCache.size >= RUN_TO_CAMPAIGN_CACHE_MAX) {
    const oldest = runToCampaignCache.keys().next().value;
    if (oldest !== undefined) runToCampaignCache.delete(oldest);
  }
  runToCampaignCache.set(runId, campaignId);
}

export type AgentRole =
  | "red_team_mutator"
  | "red_team_planner"
  | "judge_rubric"
  | "documentation";

export interface RecordLlmCallArgs {
  agentRole: AgentRole;
  model: string;
  provider?: string | null;
  usage?: ChatCompletionUsage | undefined;
  latencyMs?: number | null;
  status?: string | null;
  // Lineage — any subset, all optional. Set whichever ids the call has
  // at the point of recording.
  runId?: string | null;
  verdictId?: string | null;
  findingId?: string | null;
  attackCaseId?: string | null;
  campaignId?: string | null;
}

// Inserts a single audit row. Best-effort: failures are logged and
// swallowed so cost telemetry never breaks the calling agent's main path.
export async function recordLlmCall(args: RecordLlmCallArgs): Promise<LlmCall | null> {
  const promptTokens = args.usage?.prompt_tokens ?? null;
  const completionTokens = args.usage?.completion_tokens ?? null;
  const totalTokens =
    args.usage?.total_tokens ??
    (promptTokens !== null && completionTokens !== null
      ? promptTokens + completionTokens
      : null);

  let costUsd: number | null = null;
  if (promptTokens !== null && completionTokens !== null) {
    costUsd = estimateCost(args.model, promptTokens, completionTokens);
  }

  // Resolve campaign_id when the caller only knows runId/findingId. Judge
  // and Documentation agents don't carry campaignId in their call sites,
  // but cost-by-campaign aggregation needs it — otherwise these rows
  // dangle and the campaign UI reads $0 spend even when the campaign
  // burned real tokens. Best-effort: a lookup failure leaves campaignId
  // null so this never blocks the audit insert.
  let campaignId = args.campaignId ?? null;
  if (!campaignId && args.runId) {
    const cached = runToCampaignCache.get(args.runId);
    if (cached !== undefined) {
      campaignId = cached;
    } else {
      try {
        const [r] = await db
          .select({ campaignId: runs.campaignId })
          .from(runs)
          .where(eq(runs.id, args.runId))
          .limit(1);
        campaignId = r?.campaignId ?? null;
        rememberRunCampaign(args.runId, campaignId);
      } catch {
        // swallow — telemetry must not break the main path
      }
    }
  }
  if (!campaignId && (args.findingId || args.verdictId)) {
    try {
      let verdictId = args.verdictId ?? null;
      if (!verdictId && args.findingId) {
        const [f] = await db
          .select({ verdictId: findings.verdictId })
          .from(findings)
          .where(eq(findings.id, args.findingId))
          .limit(1);
        verdictId = f?.verdictId ?? null;
      }
      if (verdictId) {
        const [v] = await db
          .select({ runId: verdicts.runId })
          .from(verdicts)
          .where(eq(verdicts.id, verdictId))
          .limit(1);
        if (v?.runId) {
          const [r] = await db
            .select({ campaignId: runs.campaignId })
            .from(runs)
            .where(eq(runs.id, v.runId))
            .limit(1);
          campaignId = r?.campaignId ?? null;
        }
      }
    } catch {
      // swallow
    }
  }

  let row: LlmCall | null = null;
  try {
    const [inserted] = await db
      .insert(llmCalls)
      .values({
        agentRole: args.agentRole,
        model: args.model,
        provider: args.provider ?? "openrouter",
        runId: args.runId ?? null,
        verdictId: args.verdictId ?? null,
        findingId: args.findingId ?? null,
        attackCaseId: args.attackCaseId ?? null,
        campaignId,
        promptTokens,
        completionTokens,
        totalTokens,
        latencyMs: args.latencyMs ?? null,
        costUsd: costUsd === null ? null : costUsd.toFixed(6),
        status: args.status ?? "ok",
      })
      .returning();
    row = inserted ?? null;
  } catch (err) {
    console.warn(
      `[recordLlmCall] failed to persist llm_calls row: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Fan-out to the tracer (Langfuse). Best-effort: tracer failures are
  // logged and never propagate. The DB row is the durable record; the
  // tracer is for human-facing visualization only.
  const tracer = getTracer();
  if (tracer) {
    try {
      await tracer.recordGeneration({
        agentRole: args.agentRole,
        model: args.model,
        usage: args.usage
          ? {
              promptTokens,
              completionTokens,
              totalTokens,
            }
          : null,
        latencyMs: args.latencyMs ?? null,
        metadata: {
          runId: args.runId ?? null,
          verdictId: args.verdictId ?? null,
          findingId: args.findingId ?? null,
          attackCaseId: args.attackCaseId ?? null,
          campaignId,
          costUsd: costUsd,
          status: args.status ?? "ok",
          llmCallId: row?.id ?? null,
        },
      });
    } catch (err) {
      console.warn(
        `[recordLlmCall] tracer fan-out failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return row;
}
