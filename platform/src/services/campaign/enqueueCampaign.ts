import { eq, inArray } from "drizzle-orm";
import { db } from "../../db/client.js";
import { attackCases, campaigns, targets } from "../../db/schema.js";
import {
  createAttackQueue,
  enqueueAttack,
} from "../../queue/attackQueue.js";
import { eventBus } from "../observability/eventBus.js";

export class EnqueueCampaignError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "EnqueueCampaignError";
  }
}

export interface EnqueueCampaignOptions {
  campaignId: string;
  targetVersion: string;
  limit?: number;
}

export interface EnqueueCampaignResult {
  campaignId: string;
  targetId: string;
  enqueued: number;
  categoriesUsed: string[];
}

// Loads attack cases for the campaign's categories (intersected with the
// target's allowedCategories), enqueues one BullMQ job per case, and marks
// the campaign running. Worker drives execution; awaitCampaign (future
// slice) or polling against runs/verdicts proves completion.
export async function enqueueCampaign(
  opts: EnqueueCampaignOptions,
): Promise<EnqueueCampaignResult> {
  const [campaign] = await db
    .select()
    .from(campaigns)
    .where(eq(campaigns.id, opts.campaignId))
    .limit(1);
  if (!campaign) {
    throw new EnqueueCampaignError(
      "campaign_not_found",
      `campaign ${opts.campaignId} not found`,
    );
  }

  const [target] = await db
    .select()
    .from(targets)
    .where(eq(targets.id, campaign.targetId))
    .limit(1);
  if (!target) {
    throw new EnqueueCampaignError(
      "target_missing",
      `campaign target ${campaign.targetId} missing`,
    );
  }
  if (target.status !== "active") {
    throw new EnqueueCampaignError(
      "target_inactive",
      `target ${target.name} is ${target.status}`,
    );
  }

  // The campaign's declared categories define intent; the target's
  // allowedCategories enforces authorization. Intersect both — never run a
  // case outside the target's allowlist even if the campaign asked for it.
  const declared = campaign.categories.length > 0
    ? campaign.categories
    : target.allowedCategories;
  const allowed = new Set(target.allowedCategories);
  const categoriesToRun = declared.filter((c) => allowed.has(c));

  if (categoriesToRun.length === 0) {
    await db
      .update(campaigns)
      .set({ status: "running", startedAt: new Date() })
      .where(eq(campaigns.id, campaign.id));
    eventBus.safeEmit("campaign.started", {
      campaignId: campaign.id,
      status: "running",
    });
    return {
      campaignId: campaign.id,
      targetId: target.id,
      enqueued: 0,
      categoriesUsed: [],
    };
  }

  const cases = await db
    .select()
    .from(attackCases)
    .where(inArray(attackCases.category, categoriesToRun));
  const slicedCases = opts.limit ? cases.slice(0, opts.limit) : cases;

  await db
    .update(campaigns)
    .set({ status: "running", startedAt: new Date() })
    .where(eq(campaigns.id, campaign.id));
  eventBus.safeEmit("campaign.started", {
    campaignId: campaign.id,
    status: "running",
  });

  const queue = createAttackQueue();
  for (const c of slicedCases) {
    await enqueueAttack(queue, {
      campaignId: campaign.id,
      attackCaseId: c.id,
      targetId: target.id,
      targetVersion: opts.targetVersion,
      parentTraceId: null,
    });
  }

  return {
    campaignId: campaign.id,
    targetId: target.id,
    enqueued: slicedCases.length,
    categoriesUsed: categoriesToRun,
  };
}
