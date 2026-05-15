import { and, count, eq, inArray, notInArray } from "drizzle-orm";
import { db } from "../../db/client.js";
import { campaigns, runs } from "../../db/schema.js";
import { eventBus } from "../observability/eventBus.js";
import { autoFollowupMutate } from "./autoFollowupMutate.js";

// Terminal run statuses — a run in any of these is considered "done" from
// the campaign's perspective. Anything else means the campaign still has
// work in flight.
const TERMINAL_RUN_STATUSES = ["judged", "failed", "quarantined"] as const;

/**
 * Auto-complete a campaign once all of its runs reach a terminal status.
 *
 * Triggered from the executor after `run.completed` fires. Race-safe because
 * the terminating UPDATE is guarded by `WHERE status IN ('queued','running')`
 * — concurrent invocations or an interleaving operator cancel/pause will
 * cause at most one to succeed, and only the winning caller emits
 * `campaign.completed` on the bus.
 *
 * Does NOT auto-complete `paused` campaigns: pause is operator-controlled
 * and resuming is an explicit action; auto-flipping it to completed would
 * silently strand the operator's intent.
 */
export async function checkCampaignCompletion(
  campaignId: string,
): Promise<void> {
  // Cheap precheck: if the campaign is already terminal, skip the run count.
  const [campaign] = await db
    .select({ status: campaigns.status })
    .from(campaigns)
    .where(eq(campaigns.id, campaignId))
    .limit(1);
  if (!campaign) return;
  if (campaign.status !== "queued" && campaign.status !== "running") return;

  const [{ inflight }] = (await db
    .select({ inflight: count() })
    .from(runs)
    .where(
      and(
        eq(runs.campaignId, campaignId),
        notInArray(runs.status, [...TERMINAL_RUN_STATUSES]),
      ),
    )) as [{ inflight: number }];
  if (inflight > 0) return;

  const updated = await db
    .update(campaigns)
    .set({ status: "completed", completedAt: new Date() })
    .where(
      and(
        eq(campaigns.id, campaignId),
        inArray(campaigns.status, ["queued", "running"]),
      ),
    )
    .returning({ id: campaigns.id });

  if (updated.length === 0) {
    // Lost the race against a manual cancel/pause, or another concurrent
    // completion check. Do not emit a duplicate bus event.
    return;
  }

  eventBus.safeEmit("campaign.completed", {
    campaignId,
    status: "completed",
  });

  // Auto-followup: when the just-completed campaign has defended seeds
  // (failure verdicts) and is not itself an auto-followup, spawn a new
  // campaign that runs the Red Team Mutator against those seeds. The
  // operator only has to press Start once on the seed run; the platform
  // then chases the defenses on its own until the cap is hit.
  // Fire-and-forget — failures in this path must not bubble up into the
  // executor that called checkCampaignCompletion.
  try {
    const followup = await autoFollowupMutate(campaignId);
    if (followup.spawned) {
      console.log(
        `[auto-followup] ${campaignId} → ${followup.followupCampaignId} ` +
          `(mutatedSeeds=${followup.mutatedSeeds ?? 0} ` +
          `variants=${followup.variantsGenerated ?? 0})`,
      );
    } else if (followup.reason !== "no_defended_seeds" && followup.reason !== "auto_followup_disabled") {
      console.log(`[auto-followup] ${campaignId}: skipped (${followup.reason})`);
    }
  } catch (err) {
    console.warn(
      `[auto-followup] ${campaignId}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

// Re-export the constant so callers / tests can reference the canonical
// list without duplicating it.
export { TERMINAL_RUN_STATUSES };
