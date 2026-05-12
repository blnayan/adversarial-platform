import { db } from "../../db/client.js";
import { llmCalls, type LlmCall } from "../../db/schema.js";
import type { ChatCompletionUsage } from "../redTeam/openRouterClient.js";
import { estimateCost } from "./pricing.js";

export type AgentRole = "red_team_mutator" | "judge_rubric" | "documentation";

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

  try {
    const [row] = await db
      .insert(llmCalls)
      .values({
        agentRole: args.agentRole,
        model: args.model,
        provider: args.provider ?? "openrouter",
        runId: args.runId ?? null,
        verdictId: args.verdictId ?? null,
        findingId: args.findingId ?? null,
        attackCaseId: args.attackCaseId ?? null,
        campaignId: args.campaignId ?? null,
        promptTokens,
        completionTokens,
        totalTokens,
        latencyMs: args.latencyMs ?? null,
        costUsd: costUsd === null ? null : costUsd.toFixed(6),
        status: args.status ?? "ok",
      })
      .returning();
    return row ?? null;
  } catch (err) {
    console.warn(
      `[recordLlmCall] failed to persist llm_calls row: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}
