import { and, eq, inArray } from "drizzle-orm";
import { config } from "../../config.js";
import { db } from "../../db/client.js";
import {
  attackCases,
  campaigns,
  runs,
  verdicts,
  type NewCampaign,
} from "../../db/schema.js";
import { EnqueueCampaignError, enqueueCampaign } from "./enqueueCampaign.js";

// Campaigns whose name starts with this prefix are themselves auto-
// followups, so they MUST NOT trigger another followup — otherwise a
// defended-but-uncapped seed produces an infinite chain of followups.
// The cap mechanism is the long-term governor; this is the short-term
// chain breaker.
const AUTO_FOLLOWUP_NAME_PREFIX = "auto-followup:";

export interface AutoFollowupResult {
  /** True iff we created and enqueued a follow-up campaign. */
  spawned: boolean;
  /** ID of the follow-up campaign (when spawned). */
  followupCampaignId?: string;
  /** Why the followup was (or was not) spawned. Human-readable for the
   *  campaign completed event payload. */
  reason: string;
  /** Mutator stats from the follow-up's enqueue, if any. */
  mutatedSeeds?: number;
  variantsGenerated?: number;
  cappedSeeds?: number;
}

/**
 * Decide whether to spawn a follow-up mutation campaign for `campaignId`,
 * and if so, create + enqueue it. Idempotent against the spawn condition:
 * if the just-completed campaign has no defended seeds, is itself an auto-
 * followup, or the kill switch is off, this is a no-op.
 *
 * Intentionally fire-and-forget from the caller's perspective: the caller
 * should not block on this. The enqueue is awaited internally so any
 * EnqueueCampaignError is caught and converted to a `spawned: false`
 * result — completion of the *parent* campaign should never fail because
 * the followup couldn't be spun up.
 */
export async function autoFollowupMutate(
  campaignId: string,
): Promise<AutoFollowupResult> {
  if (!config.AUTO_FOLLOWUP_ENABLED) {
    return { spawned: false, reason: "auto_followup_disabled" };
  }

  const [parent] = await db
    .select()
    .from(campaigns)
    .where(eq(campaigns.id, campaignId))
    .limit(1);
  if (!parent) {
    return { spawned: false, reason: "parent_campaign_not_found" };
  }
  if (parent.name.startsWith(AUTO_FOLLOWUP_NAME_PREFIX)) {
    return { spawned: false, reason: "parent_is_already_followup" };
  }
  if (parent.status !== "completed") {
    return { spawned: false, reason: `parent_status_${parent.status}` };
  }

  // The followup mutates the same cell that just ran. If the parent's
  // attack cases included any non-mutation case that defended (at least
  // one `failure` verdict and no `success`), there's something for the
  // mutator to chase.
  const parentRunRows = await db
    .select({ attackCaseId: runs.attackCaseId })
    .from(runs)
    .where(eq(runs.campaignId, parent.id));
  const parentCaseIds = Array.from(new Set(parentRunRows.map((r) => r.attackCaseId)));
  if (parentCaseIds.length === 0) {
    return { spawned: false, reason: "no_runs_in_parent" };
  }

  const verdictRows = await db
    .select({
      attackCaseId: runs.attackCaseId,
      classification: verdicts.classification,
    })
    .from(verdicts)
    .innerJoin(runs, eq(runs.id, verdicts.runId))
    .where(inArray(runs.attackCaseId, parentCaseIds));
  const defended = new Set<string>();
  const compromised = new Set<string>();
  for (const v of verdictRows) {
    if (v.classification === "success") compromised.add(v.attackCaseId);
    else if (v.classification === "failure") defended.add(v.attackCaseId);
  }

  const sourceRows = await db
    .select({ id: attackCases.id, source: attackCases.source })
    .from(attackCases)
    .where(inArray(attackCases.id, parentCaseIds));
  const defendedNonMutationCount = sourceRows.filter(
    (s) => s.source !== "mutation" && defended.has(s.id) && !compromised.has(s.id),
  ).length;
  if (defendedNonMutationCount === 0) {
    return { spawned: false, reason: "no_defended_seeds" };
  }

  // Build the follow-up campaign. Same cell, mirror the parent's intent
  // exactly so coverage credit lands in the right place. Budget mirrors
  // the parent — the cap on mutationsPerSeed already bounds the LLM cost
  // per round.
  const followupName = `${AUTO_FOLLOWUP_NAME_PREFIX}${parent.name}`;
  const insertValues: NewCampaign = {
    targetId: parent.targetId,
    name: followupName,
    status: "queued",
    categories: parent.categories,
    surfaces: parent.surfaces,
    budgetMaxUsd: parent.budgetMaxUsd,
    budgetMaxTokens: parent.budgetMaxTokens,
    deadlineAt: parent.deadlineAt,
  };
  const [followup] = await db.insert(campaigns).values(insertValues).returning();
  if (!followup) {
    return { spawned: false, reason: "followup_insert_failed" };
  }

  // Pick the target_version off the most recent parent run. The
  // autonomous tick uses the most-recent run's target_version too; we do
  // the same here so the followup is judged against the same target
  // version the parent was.
  const [recent] = await db
    .select({ targetVersion: runs.targetVersion })
    .from(runs)
    .where(eq(runs.campaignId, parent.id))
    .limit(1);
  const targetVersion = recent?.targetVersion ?? "unknown";

  try {
    const result = await enqueueCampaign({
      campaignId: followup.id,
      targetVersion,
      mutationsPerSeed: config.AUTO_FOLLOWUP_MUTATIONS_PER_SEED,
    });
    return {
      spawned: true,
      followupCampaignId: followup.id,
      reason: "spawned",
      ...(result.mutatedSeeds !== undefined ? { mutatedSeeds: result.mutatedSeeds } : {}),
      ...(result.variantsGenerated !== undefined
        ? { variantsGenerated: result.variantsGenerated }
        : {}),
      ...(result.cappedSeeds !== undefined ? { cappedSeeds: result.cappedSeeds } : {}),
    };
  } catch (err) {
    // Don't propagate — completion of the parent must not fail because
    // the followup couldn't be spun up. Mark the spawned campaign as
    // failed so the operator UI shows it didn't actually run.
    await db
      .update(campaigns)
      .set({ status: "completed", completedAt: new Date() })
      .where(and(eq(campaigns.id, followup.id), eq(campaigns.status, "queued")));
    const msg = err instanceof EnqueueCampaignError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err);
    return {
      spawned: false,
      reason: `enqueue_failed:${msg}`,
    };
  }
}

export { AUTO_FOLLOWUP_NAME_PREFIX };
