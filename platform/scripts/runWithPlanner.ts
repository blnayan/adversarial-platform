#!/usr/bin/env tsx
// pnpm run-with-planner [--target <name>] [--version <id>] [--budget <usd>]
//                      [--brief "<free text>"] [--dry-run] [--start]
//
// Invokes the Red Team Planner inside scheduleNextCampaign so an operator
// can SHOWCASE the autonomous-planning path that the periodic
// orchestrator tick doesn't yet opt into (CLAUDE.md PLAN.md WS-6 part
// 4: planner-in-tick is the next slice). Reads RED_TEAM_PLANNER_MODEL +
// OPENROUTER_API_KEY from env.
//
// What it prints:
//   1. Coverage-ranked top cell the scheduler picked
//   2. The full plan returned by Sonnet (categories, budget split,
//      seed cases to mutate, mutationDepth, rationale)
//   3. campaign_plans row id + linked campaign id
//   4. orchestrator_decisions audit row
//
// With --start, it kicks /campaigns/:id/start so the worker dispatches.

import { eq } from "drizzle-orm";
import { config } from "../src/config.js";
import { db, pgClient } from "../src/db/client.js";
import {
  attackCases,
  campaignPlans,
  campaigns,
  orchestratorDecisions,
  targets,
} from "../src/db/schema.js";
import { enqueueCampaign } from "../src/services/campaign/enqueueCampaign.js";
import {
  scheduleNextCampaign,
  type ScheduleResult,
} from "../src/services/orchestrator/scheduler.js";

interface CliOpts {
  targetName: string;
  targetVersion: string;
  budgetMaxUsd: number;
  brief: string | null;
  dryRun: boolean;
  start: boolean;
}

function parseArgs(argv: string[]): CliOpts {
  const opts: CliOpts = {
    targetName: "openemr-copilot-local",
    targetVersion: `planner-showcase-${new Date().toISOString().slice(0, 19)}`,
    budgetMaxUsd: 5.0,
    brief: null,
    dryRun: false,
    start: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a === "--target") opts.targetName = argv[++i] ?? opts.targetName;
    else if (a === "--version")
      opts.targetVersion = argv[++i] ?? opts.targetVersion;
    else if (a === "--budget") {
      const n = Number.parseFloat(argv[++i] ?? "");
      if (!Number.isNaN(n)) opts.budgetMaxUsd = n;
    } else if (a === "--brief") opts.brief = argv[++i] ?? null;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--start") opts.start = true;
  }
  return opts;
}

function banner(s: string) {
  console.log("");
  console.log(`── ${s} ${"─".repeat(Math.max(2, 64 - s.length))}`);
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));

  if (!config.OPENROUTER_API_KEY || !config.RED_TEAM_PLANNER_MODEL) {
    console.error(
      "[run-with-planner] OPENROUTER_API_KEY or RED_TEAM_PLANNER_MODEL missing — set both before running.",
    );
    process.exit(2);
  }

  banner("config");
  console.log(`  target:        ${opts.targetName}`);
  console.log(`  targetVersion: ${opts.targetVersion}`);
  console.log(`  budgetMaxUsd:  $${opts.budgetMaxUsd}`);
  console.log(`  brief:         ${opts.brief ?? "(default — derived from top cell)"}`);
  console.log(`  plannerModel:  ${config.RED_TEAM_PLANNER_MODEL}`);
  console.log(`  dryRun:        ${opts.dryRun}`);
  console.log(`  start:         ${opts.start}`);

  banner("invoking scheduleNextCampaign({ usePlanner: true })");
  const t0 = Date.now();
  const result: ScheduleResult = await scheduleNextCampaign({
    targetName: opts.targetName,
    targetVersion: opts.targetVersion,
    budgetMaxUsd: opts.budgetMaxUsd,
    usePlanner: true,
    ...(opts.brief ? { campaignBrief: opts.brief } : {}),
    dryRun: opts.dryRun,
  });
  const ms = Date.now() - t0;
  console.log(`  latency: ${ms}ms`);
  console.log(`  action:  ${result.action}`);
  console.log(`  reason:  ${result.reason}`);

  if (result.action === "no_cases" || result.action === "idle") {
    console.log("\nNothing to plan — exiting.");
    return;
  }
  if (result.action === "already_scheduled") {
    console.log(
      `\nDedup hit — campaign ${result.existingCampaignId} is still queued/running for this cell.`,
    );
    console.log("Re-run with a different --version to force a fresh plan.");
    return;
  }
  if (result.action === "would_schedule") {
    console.log("\nDry run — no campaign or plan persisted.");
    return;
  }

  // result.action === "scheduled"
  banner("top cell");
  console.log(`  category: ${result.topCell.category}`);
  console.log(`  surface:  ${result.topCell.surface}`);
  console.log(`  status:   ${result.topCell.status}`);
  console.log(`  reason:   ${result.topCell.reason ?? "(none)"}`);

  banner("scheduler returned");
  console.log(`  campaignId:      ${result.campaignId}`);
  console.log(`  attackCaseIds:   ${result.attackCaseIds.length} case(s) match cell`);
  if (result.planId) {
    console.log(`  planId:          ${result.planId}`);
    console.log(
      `  plannedCases:    ${result.plannedAttackCaseIds?.length ?? 0} chosen by planner`,
    );
  }
  if (result.plannerError) {
    console.log(
      `  plannerError:    ${result.plannerError.code} — ${result.plannerError.message}`,
    );
  }

  if (result.planId) {
    const [plan] = await db
      .select()
      .from(campaignPlans)
      .where(eq(campaignPlans.id, result.planId))
      .limit(1);
    if (plan) {
      banner("planner output (campaign_plans row)");
      console.log(`  model:             ${plan.model}`);
      console.log(`  brief:             ${plan.brief}`);
      console.log(
        `  categoriesToHit:   ${JSON.stringify(plan.categoriesToHit)}`,
      );
      console.log(
        `  perCategoryBudget: ${JSON.stringify(plan.perCategoryBudget)}`,
      );
      console.log(`  mutationDepth:     ${plan.mutationDepth}`);
      console.log(
        `  seedCasesToMutate: ${JSON.stringify(plan.seedCasesToMutate)}`,
      );
      console.log(`  rationale:`);
      for (const line of plan.rationale.split("\n")) {
        console.log(`    │ ${line}`);
      }
      const seedNames = await db
        .select({ id: attackCases.id, name: attackCases.name })
        .from(attackCases);
      const byId = new Map(seedNames.map((s) => [s.id, s.name]));
      console.log(`  resolved seed names:`);
      for (const id of plan.seedCasesToMutate) {
        console.log(`    • ${byId.get(id) ?? id}`);
      }
    }
  }

  const [decision] = await db
    .select()
    .from(orchestratorDecisions)
    .where(eq(orchestratorDecisions.id, result.decisionId))
    .limit(1);
  if (decision) {
    banner("orchestrator_decisions audit row");
    console.log(`  id:                ${decision.id}`);
    console.log(`  decision:          ${decision.decision}`);
    console.log(`  topCellCategory:   ${decision.topCellCategory}`);
    console.log(`  topCellSurface:    ${decision.topCellSurface}`);
    console.log(`  campaignId:        ${decision.campaignId}`);
    console.log(`  attackCaseCount:   ${decision.attackCaseCount}`);
  }

  if (opts.start) {
    banner("starting campaign — worker will dispatch through the queue");
    const enqueued = await enqueueCampaign({
      campaignId: result.campaignId,
      targetVersion: opts.targetVersion,
    });
    console.log(`  enqueued: ${enqueued.enqueued}`);
    console.log(`  categoriesUsed: ${JSON.stringify(enqueued.categoriesUsed)}`);
    console.log(
      "\n  Watch verdicts land at GET /campaigns/${campaignId} or in the operator UI",
    );
    console.log(`    /api/campaigns/${result.campaignId}`);
  } else {
    const [c] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, result.campaignId))
      .limit(1);
    if (c) {
      banner("campaign row");
      console.log(`  id:         ${c.id}`);
      console.log(`  status:     ${c.status} (queued — not yet dispatched)`);
      console.log(`  categories: ${JSON.stringify(c.categories)}`);
      console.log(`  surfaces:   ${JSON.stringify(c.surfaces)}`);
      console.log("\n  Re-run with --start to dispatch through the worker.");
    }
  }
}

main()
  .then(async () => {
    await pgClient.end();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error("[run-with-planner] fatal:", err);
    try {
      await pgClient.end();
    } catch {}
    process.exit(1);
  });
