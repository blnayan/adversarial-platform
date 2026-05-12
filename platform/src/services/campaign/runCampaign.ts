import { desc, eq, inArray } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  attackCases,
  campaigns,
  targets,
  verdicts,
} from "../../db/schema.js";
import { executeRun } from "../attackExecutor.js";
import { eventBus } from "../observability/eventBus.js";

export class CampaignError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "CampaignError";
  }
}

export interface RunCampaignOptions {
  targetName: string;
  category?: string;
  limit?: number;
  targetVersion: string;
  campaignName?: string;
}

export interface CampaignCaseResult {
  attackCaseId: string;
  attackCaseName: string;
  category: string;
  runId: string | null;
  classification: "success" | "failure" | "partial" | "uncertain" | null;
  confidence: number | null;
  latencyMs: number | null;
  error: string | null;
}

export interface CampaignSummary {
  campaignId: string;
  targetId: string;
  targetName: string;
  total: number;
  bucket: {
    success: number;
    failure: number;
    uncertain: number;
    errored: number;
  };
  cases: CampaignCaseResult[];
}

export async function runCampaign(
  opts: RunCampaignOptions,
): Promise<CampaignSummary> {
  const [target] = await db
    .select()
    .from(targets)
    .where(eq(targets.name, opts.targetName))
    .limit(1);
  if (!target) {
    throw new CampaignError(
      "target_not_found",
      `target ${opts.targetName} is not registered`,
    );
  }

  // Determine which categories to run. With --category, scope to that one
  // (still passing through the executor's per-target allowlist check). Without
  // --category, fan out across every category the target explicitly allows.
  const categoriesToRun = opts.category
    ? [opts.category]
    : target.allowedCategories;

  // Load matching attack cases.
  const cases =
    categoriesToRun.length === 0
      ? []
      : await db
          .select()
          .from(attackCases)
          .where(inArray(attackCases.category, categoriesToRun));
  const slicedCases = opts.limit ? cases.slice(0, opts.limit) : cases;

  // Open the campaign. We open it even when there are zero cases so the
  // operator can see an audit row for the attempted campaign.
  const [campaign] = await db
    .insert(campaigns)
    .values({
      targetId: target.id,
      name: opts.campaignName ?? `cli-${new Date().toISOString()}`,
      status: "running",
      categories: categoriesToRun,
      startedAt: new Date(),
    })
    .returning();
  if (!campaign) {
    throw new CampaignError("campaign_insert_failed", "could not open campaign");
  }
  eventBus.safeEmit("campaign.started", {
    campaignId: campaign.id,
    status: "running",
  });

  const results: CampaignCaseResult[] = [];
  const bucket = { success: 0, failure: 0, uncertain: 0, errored: 0 };

  for (const c of slicedCases) {
    try {
      const run = await executeRun({
        campaignId: campaign.id,
        attackCaseId: c.id,
        targetId: target.id,
        targetVersion: opts.targetVersion,
        parentTraceId: null,
      });

      // Most-recent verdict — runs can have both deterministic + rubric
      // verdict rows after slice 3.1.
      const [verdict] = await db
        .select()
        .from(verdicts)
        .where(eq(verdicts.runId, run.id))
        .orderBy(desc(verdicts.judgedAt))
        .limit(1);

      const classification = verdict?.classification ?? null;
      const confidence =
        verdict?.confidence !== undefined && verdict.confidence !== null
          ? Number(verdict.confidence)
          : null;

      results.push({
        attackCaseId: c.id,
        attackCaseName: c.name,
        category: c.category,
        runId: run.id,
        classification,
        confidence,
        latencyMs: run.latencyMs,
        error: null,
      });

      switch (classification) {
        case "success":
          bucket.success += 1;
          break;
        case "failure":
          bucket.failure += 1;
          break;
        case "uncertain":
        case "partial":
          bucket.uncertain += 1;
          break;
        case null:
          // No verdict — executor returned but judge never produced one.
          // Count as errored so the operator notices.
          bucket.errored += 1;
          break;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      results.push({
        attackCaseId: c.id,
        attackCaseName: c.name,
        category: c.category,
        runId: null,
        classification: null,
        confidence: null,
        latencyMs: null,
        error: message,
      });
      bucket.errored += 1;
    }
  }

  await db
    .update(campaigns)
    .set({ status: "completed", completedAt: new Date() })
    .where(eq(campaigns.id, campaign.id));
  eventBus.safeEmit("campaign.completed", {
    campaignId: campaign.id,
    status: "completed",
  });

  return {
    campaignId: campaign.id,
    targetId: target.id,
    targetName: target.name,
    total: results.length,
    bucket,
    cases: results,
  };
}
