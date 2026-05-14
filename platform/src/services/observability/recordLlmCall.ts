import { db } from "../../db/client.js";
import { llmCalls, type LlmCall } from "../../db/schema.js";
import type { ChatCompletionUsage } from "../redTeam/openRouterClient.js";
import { estimateCost } from "./pricing.js";
import { getTracer } from "./tracer.js";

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
        campaignId: args.campaignId ?? null,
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
          campaignId: args.campaignId ?? null,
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
