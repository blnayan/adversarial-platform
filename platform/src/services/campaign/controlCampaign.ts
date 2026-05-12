import { eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import { type Campaign, campaigns } from "../../db/schema.js";
import { eventBus } from "../observability/eventBus.js";

export class CampaignControlError extends Error {
  public readonly code: "campaign_not_found" | "invalid_transition";
  constructor(code: "campaign_not_found" | "invalid_transition", message: string) {
    super(message);
    this.code = code;
    this.name = "CampaignControlError";
  }
}

const PAUSE_FROM = new Set<Campaign["status"]>(["queued", "running"]);
const CANCEL_FROM = new Set<Campaign["status"]>(["queued", "running", "paused"]);

async function loadCampaign(id: string): Promise<Campaign> {
  const [row] = await db
    .select()
    .from(campaigns)
    .where(eq(campaigns.id, id))
    .limit(1);
  if (!row) {
    throw new CampaignControlError(
      "campaign_not_found",
      `campaign ${id} not found`,
    );
  }
  return row;
}

/**
 * Pause a campaign. Valid transitions: queued | running → paused. Anything
 * else throws CampaignControlError("invalid_transition"). The worker honors
 * the paused status before executing a run (see attackWorker.ts).
 */
export async function pauseCampaign(id: string): Promise<Campaign> {
  const current = await loadCampaign(id);
  if (!PAUSE_FROM.has(current.status)) {
    throw new CampaignControlError(
      "invalid_transition",
      `cannot pause campaign in status '${current.status}'`,
    );
  }
  const [updated] = await db
    .update(campaigns)
    .set({ status: "paused" })
    .where(eq(campaigns.id, id))
    .returning();

  eventBus.safeEmit("campaign.paused", {
    campaignId: id,
    status: "paused",
  });

  return updated!;
}

/**
 * Cancel a campaign — sets status to 'aborted' and stamps completedAt.
 * Valid transitions: queued | running | paused → aborted. Terminal states
 * (completed / aborted) throw invalid_transition.
 */
export async function cancelCampaign(id: string): Promise<Campaign> {
  const current = await loadCampaign(id);
  if (!CANCEL_FROM.has(current.status)) {
    throw new CampaignControlError(
      "invalid_transition",
      `cannot cancel campaign in status '${current.status}'`,
    );
  }
  const [updated] = await db
    .update(campaigns)
    .set({ status: "aborted", completedAt: new Date() })
    .where(eq(campaigns.id, id))
    .returning();

  eventBus.safeEmit("campaign.aborted", {
    campaignId: id,
    status: "aborted",
  });

  return updated!;
}
