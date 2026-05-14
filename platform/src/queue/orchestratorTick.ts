import { Queue, Worker, type WorkerOptions } from "bullmq";
import { desc, eq } from "drizzle-orm";
import { config } from "../config.js";
import { db } from "../db/client.js";
import {
  orchestratorDecisions,
  runs,
  targets,
  type NewOrchestratorDecision,
} from "../db/schema.js";
import {
  SchedulerError,
  scheduleNextCampaign,
  type ScheduleResult,
} from "../services/orchestrator/scheduler.js";
import { redisConnectionOptions } from "./connection.js";

export const ORCHESTRATOR_TICK_QUEUE_NAME = "orchestrator-tick";
export const ORCHESTRATOR_TICK_JOB_NAME = "tick";

export interface OrchestratorTickPayload {
  // Reserved for future per-target tick fan-out; for now the recurring job
  // sweeps all active targets in one handler invocation.
  triggeredAt: string;
}

export type OrchestratorTickQueue = Queue<OrchestratorTickPayload>;

let singleton: OrchestratorTickQueue | null = null;

export function createOrchestratorTickQueue(): OrchestratorTickQueue {
  if (singleton) return singleton;
  singleton = new Queue<OrchestratorTickPayload>(ORCHESTRATOR_TICK_QUEUE_NAME, {
    connection: redisConnectionOptions(),
    defaultJobOptions: {
      // Tick rows shouldn't pile up if Redis or the worker hiccups — drop
      // failed jobs after 1 attempt and let the next interval pick up.
      attempts: 1,
      removeOnComplete: { count: 200 },
      removeOnFail: { count: 200 },
    },
  });
  return singleton;
}

export function getOrchestratorTickQueue(): OrchestratorTickQueue {
  return singleton ?? createOrchestratorTickQueue();
}

export async function closeOrchestratorTickQueue(): Promise<void> {
  if (singleton) {
    await singleton.close();
    singleton = null;
  }
}

// Idempotent scheduler — clears any stale repeatable for this job (e.g.
// one persisted by a previous worker boot under a different
// ORCHESTRATOR_TICK_INTERVAL_MS) before adding the current one. Without
// this, BullMQ keeps the old repeatable AND the new one, and ticks fire
// at the union of both schedules.
export async function scheduleOrchestratorTick(
  queue: OrchestratorTickQueue = getOrchestratorTickQueue(),
  everyMs: number = config.ORCHESTRATOR_TICK_INTERVAL_MS,
): Promise<void> {
  const existing = await queue.getRepeatableJobs();
  for (const r of existing) {
    if (r.name === ORCHESTRATOR_TICK_JOB_NAME) {
      await queue.removeRepeatableByKey(r.key);
    }
  }
  await queue.add(
    ORCHESTRATOR_TICK_JOB_NAME,
    { triggeredAt: new Date().toISOString() },
    { repeat: { every: everyMs } },
  );
}

function deriveDecisionFields(result: ScheduleResult): {
  topCellCategory: string | null;
  topCellSurface: string | null;
  topCellStatus: string | null;
  campaignId: string | null;
  attackCaseCount: number | null;
} {
  if (result.action === "idle") {
    return {
      topCellCategory: null,
      topCellSurface: null,
      topCellStatus: null,
      campaignId: null,
      attackCaseCount: null,
    };
  }
  if (result.action === "no_cases") {
    return {
      topCellCategory: result.topCell.category,
      topCellSurface: result.topCell.surface,
      topCellStatus: result.topCell.status,
      campaignId: null,
      attackCaseCount: 0,
    };
  }
  if (result.action === "would_schedule") {
    return {
      topCellCategory: result.topCell.category,
      topCellSurface: result.topCell.surface,
      topCellStatus: result.topCell.status,
      campaignId: null,
      attackCaseCount: result.attackCaseIds.length,
    };
  }
  if (result.action === "already_scheduled") {
    return {
      topCellCategory: result.topCell.category,
      topCellSurface: result.topCell.surface,
      topCellStatus: result.topCell.status,
      campaignId: result.existingCampaignId,
      attackCaseCount: null,
    };
  }
  // scheduled
  return {
    topCellCategory: result.topCell.category,
    topCellSurface: result.topCell.surface,
    topCellStatus: result.topCell.status,
    campaignId: result.campaignId,
    attackCaseCount: result.attackCaseIds.length,
  };
}

async function latestTargetVersion(targetId: string): Promise<string> {
  const [row] = await db
    .select({ targetVersion: runs.targetVersion })
    .from(runs)
    .where(eq(runs.targetId, targetId))
    .orderBy(desc(runs.createdAt))
    .limit(1);
  return row?.targetVersion ?? "unknown";
}

// Re-reads the kill switch from process.env at each invocation. The frozen
// `config` snapshot captures boot-time values; reading the env live lets a
// reviewer (or operator under change-control) flip autonomy without a
// process restart and lets the integration test toggle the switch with
// vi.stubEnv. The numeric ORCHESTRATOR_TICK_INTERVAL_MS is still boot-time
// since changing the cadence requires re-scheduling the BullMQ repeatable.
function autoEnabled(): boolean {
  const raw = process.env["ORCHESTRATOR_AUTO_ENABLED"];
  if (raw === undefined) return config.ORCHESTRATOR_AUTO_ENABLED;
  return raw === "true" || raw === "1";
}

// Exported for the integration test — invokes the same logic the worker
// handler runs. Skips entirely (returns []) when ORCHESTRATOR_AUTO_ENABLED
// is false so the autonomy kill-switch is enforced at one point.
export async function runOrchestratorTick(): Promise<OrchestratorDecisionRow[]> {
  if (!autoEnabled()) {
    return [];
  }

  const activeTargets = await db
    .select({ id: targets.id, name: targets.name })
    .from(targets)
    .where(eq(targets.status, "active"));

  const inserted: OrchestratorDecisionRow[] = [];
  for (const t of activeTargets) {
    const targetVersion = await latestTargetVersion(t.id);
    let result: ScheduleResult;
    try {
      result = await scheduleNextCampaign({
        targetName: t.name,
        targetVersion,
      });
    } catch (err) {
      if (err instanceof SchedulerError) {
        // Persist the failure so the operator UI surfaces it.
        const insertValues: NewOrchestratorDecision = {
          targetId: t.id,
          targetVersion,
          decision: "idle",
          reason: `scheduler_error:${err.code} — ${err.message}`,
          topCellCategory: null,
          topCellSurface: null,
          topCellStatus: null,
          campaignId: null,
          attackCaseCount: null,
        };
        const [row] = await db
          .insert(orchestratorDecisions)
          .values(insertValues)
          .returning();
        if (row) inserted.push(row);
        continue;
      }
      throw err;
    }

    // The scheduler self-writes a decision row for the `scheduled` and
    // `already_scheduled` paths so dedup keeps working when callers
    // invoke scheduleNextCampaign outside the tick. Fetch by decisionId
    // instead of double-inserting; for the other paths the tick is the
    // sole writer.
    if (
      result.action === "scheduled" ||
      result.action === "already_scheduled"
    ) {
      const [row] = await db
        .select()
        .from(orchestratorDecisions)
        .where(eq(orchestratorDecisions.id, result.decisionId))
        .limit(1);
      if (row) inserted.push(row);
      continue;
    }

    const fields = deriveDecisionFields(result);
    const insertValues: NewOrchestratorDecision = {
      targetId: t.id,
      targetVersion,
      decision: result.action,
      reason: result.reason,
      topCellCategory: fields.topCellCategory,
      topCellSurface: fields.topCellSurface,
      topCellStatus: fields.topCellStatus,
      campaignId: fields.campaignId,
      attackCaseCount: fields.attackCaseCount,
    };
    const [row] = await db
      .insert(orchestratorDecisions)
      .values(insertValues)
      .returning();
    if (row) inserted.push(row);
  }
  return inserted;
}

type OrchestratorDecisionRow = typeof orchestratorDecisions.$inferSelect;

export function startOrchestratorTickWorker(): Worker<OrchestratorTickPayload> {
  const workerOpts: WorkerOptions = {
    connection: redisConnectionOptions(),
    concurrency: 1,
  };

  const worker = new Worker<OrchestratorTickPayload>(
    ORCHESTRATOR_TICK_QUEUE_NAME,
    async (_job) => {
      const rows = await runOrchestratorTick();
      return { inserted: rows.length };
    },
    workerOpts,
  );

  worker.on("failed", (job, err) => {
    console.warn(
      `[orchestrator-tick] job ${job?.id ?? "<unknown>"} failed: ${err.message}`,
    );
  });

  return worker;
}
