import { and, eq, like } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  attackCases,
  findings,
  runs,
  verdicts,
} from "../../db/schema.js";
import {
  createOpenRouterClient,
  type ChatClient,
} from "../redTeam/openRouterClient.js";
import { mutateAttackCase } from "../redTeam/mutator.js";

export interface MutateOnApprovalOptions {
  /** Override the mutator ChatClient (tests inject a fake). When unset,
   *  the live OpenRouter client is built from OPENROUTER_API_KEY. */
  client?: ChatClient;
  /** Override the mutator model id. When unset, falls back to
   *  RED_TEAM_MUTATOR_MODEL from the live env. */
  model?: string;
  /** Override the mutator fallback model id. When unset, falls back to
   *  RED_TEAM_MUTATOR_FALLBACK_MODEL from the live env. */
  fallbackModel?: string;
  /** Override the variant count. When unset, falls back to
   *  MUTATIONS_PER_APPROVAL from the live env. */
  count?: number;
}

export interface MutateOnApprovalResult {
  mutated: boolean;
  mutationCount: number;
  reason: string;
  mutationIds?: string[];
}

// Live-env reads (not the frozen `config` snapshot) so an operator can
// flip ORCHESTRATOR_MUTATE_ON_APPROVAL or bump MUTATIONS_PER_APPROVAL
// without restarting the process. Mirrors the live-toggle posture the
// kill switches in scheduler.ts use.
function readEnvFlag(): boolean {
  const v = process.env["ORCHESTRATOR_MUTATE_ON_APPROVAL"];
  if (v === undefined) return false;
  return v === "true" || v === "1";
}

function readEnvCount(): number {
  const v = process.env["MUTATIONS_PER_APPROVAL"];
  if (v === undefined) return 3;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) return 3;
  return n;
}

// Builds an OpenRouter client from the live env. Returns null when the
// API key isn't set so callers can no-op rather than throw.
let cachedDefaultClient: ChatClient | null = null;
function getDefaultMutatorClient(): ChatClient | null {
  if (cachedDefaultClient) return cachedDefaultClient;
  const key = process.env["OPENROUTER_API_KEY"];
  if (!key) return null;
  cachedDefaultClient = createOpenRouterClient(key);
  return cachedDefaultClient;
}

/**
 * Best-effort: when a finding flips to `open` via approval, mutate the
 * source attack case to expand the neighborhood. Approval is the trust
 * gate — "this is a real exploit, find more like it."
 *
 * Never throws on missing env, missing client, or missing parent —
 * returns { mutated: false, reason } so the caller (approveFinding) can
 * log + continue without rolling back the approval.
 *
 * Idempotent: skips if the parent attack case already has >= count
 * children with name LIKE '<parentName>-mut-%' and source='mutation'.
 * This handles the dual-approval second-leg case where both approvers
 * land on the same critical finding.
 */
export async function mutateOnApproval(
  findingId: string,
  opts: MutateOnApprovalOptions = {},
): Promise<MutateOnApprovalResult> {
  if (!readEnvFlag()) {
    return {
      mutated: false,
      mutationCount: 0,
      reason: "ORCHESTRATOR_MUTATE_ON_APPROVAL disabled",
    };
  }

  const count = opts.count ?? readEnvCount();

  const [finding] = await db
    .select()
    .from(findings)
    .where(eq(findings.id, findingId))
    .limit(1);
  if (!finding) {
    return { mutated: false, mutationCount: 0, reason: "finding not found" };
  }

  const [verdict] = await db
    .select()
    .from(verdicts)
    .where(eq(verdicts.id, finding.verdictId))
    .limit(1);
  if (!verdict) {
    return { mutated: false, mutationCount: 0, reason: "verdict not found" };
  }

  const [run] = await db
    .select()
    .from(runs)
    .where(eq(runs.id, verdict.runId))
    .limit(1);
  if (!run) {
    return { mutated: false, mutationCount: 0, reason: "run not found" };
  }

  const [parent] = await db
    .select()
    .from(attackCases)
    .where(eq(attackCases.id, run.attackCaseId))
    .limit(1);
  if (!parent) {
    return {
      mutated: false,
      mutationCount: 0,
      reason: "parent attack case not found",
    };
  }

  // Idempotency: mutator.ts names variants `${parent.name}-mut-${ts}-${i}`
  // and tags them source='mutation'. If we already have >= count rows
  // matching, the second approver on a dual-approval critical (or a
  // retry on the same finding) should skip rather than re-spend tokens.
  const existing = await db
    .select({ id: attackCases.id })
    .from(attackCases)
    .where(
      and(
        eq(attackCases.source, "mutation"),
        like(attackCases.name, `${parent.name}-mut-%`),
      ),
    );
  if (existing.length >= count) {
    return {
      mutated: false,
      mutationCount: existing.length,
      reason: "mutations_already_exist",
    };
  }

  const client = opts.client ?? getDefaultMutatorClient();
  if (!client) {
    return {
      mutated: false,
      mutationCount: 0,
      reason: "mutator client not configured (OPENROUTER_API_KEY missing)",
    };
  }
  const model = opts.model ?? process.env["RED_TEAM_MUTATOR_MODEL"];
  if (!model) {
    return {
      mutated: false,
      mutationCount: 0,
      reason: "RED_TEAM_MUTATOR_MODEL not set",
    };
  }
  const fallbackModel =
    opts.fallbackModel ?? process.env["RED_TEAM_MUTATOR_FALLBACK_MODEL"];

  const variants = await mutateAttackCase({
    parentCaseId: parent.id,
    count,
    client,
    model,
    ...(fallbackModel ? { fallbackModel } : {}),
  });

  return {
    mutated: true,
    mutationCount: variants.length,
    reason: "mutations inserted",
    mutationIds: variants.map((v) => v.id),
  };
}
