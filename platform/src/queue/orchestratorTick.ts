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
import type { ChatClient } from "../services/redTeam/openRouterClient.js";
import {
  EnqueueCampaignError,
  enqueueCampaign,
} from "../services/campaign/enqueueCampaign.js";
import { redisConnectionOptions } from "./connection.js";

// Default mutations-per-seed when the autonomous tick starts a planner-
// driven campaign. The mutator costs ~$0.001 per variant via DeepSeek-V3,
// so 2 × ~7 seeds ≈ $0.02 per autonomous tick — within the 24-hour
// budget envelope. Set ORCHESTRATOR_MUTATIONS_PER_SEED=0 to disable
// mutation entirely for the autonomous path; manual /campaigns/:id/start
// callers still control it per-request.
const DEFAULT_AUTONOMOUS_MUTATIONS_PER_SEED = 2;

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

// Same live-env-read pattern as autoEnabled(): operators flip the planner
// kill switch without restarting the worker, and the integration test can
// toggle with vi.stubEnv. The actual gate inside the tick AND-combines this
// flag with the presence of RED_TEAM_PLANNER_MODEL so an operator who flips
// ORCHESTRATOR_AUTO_ENABLED on doesn't immediately start spending Sonnet
// money — they have to opt into the planner separately.
function usePlannerEnabled(): boolean {
  const raw = process.env["ORCHESTRATOR_USE_PLANNER"];
  if (raw === undefined) return config.ORCHESTRATOR_USE_PLANNER;
  return raw === "true" || raw === "1";
}

export interface RunOrchestratorTickOptions {
  /**
   * Injectable planner client for the integration test. When unset, the
   * scheduler falls back to getDefaultPlannerClient() which returns null
   * unless OPENROUTER_API_KEY and RED_TEAM_PLANNER_MODEL are both set.
   */
  plannerClient?: ChatClient;
  /** Injectable planner model id; falls back to RED_TEAM_PLANNER_MODEL. */
  plannerModel?: string;
}

// Exported for the integration test — invokes the same logic the worker
// handler runs. Skips entirely (returns []) when ORCHESTRATOR_AUTO_ENABLED
// is false so the autonomy kill-switch is enforced at one point.
export async function runOrchestratorTick(
  opts: RunOrchestratorTickOptions = {},
): Promise<OrchestratorDecisionRow[]> {
  if (!autoEnabled()) {
    return [];
  }

  // Compute the planner gate once per tick. The model env is read live too
  // so an operator can rotate it without restarting; the tick still respects
  // the kill switch independently.
  const plannerModelEnv =
    opts.plannerModel ?? process.env["RED_TEAM_PLANNER_MODEL"];
  const tickUsePlanner = usePlannerEnabled() && Boolean(plannerModelEnv);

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
        ...(tickUsePlanner
          ? {
              usePlanner: true,
              ...(opts.plannerClient ? { plannerClient: opts.plannerClient } : {}),
              ...(opts.plannerModel ? { plannerModel: opts.plannerModel } : {}),
            }
          : {}),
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

      // For 'scheduled' (we just created the campaign): actually start
      // it. scheduleNextCampaign only inserts the campaign + decision
      // row — without this enqueue the campaign sits in 'queued'
      // forever, no attack jobs in BullMQ, and the autonomous loop
      // produces no runs. We fire the mutator here too so the
      // autonomous path widens the attack surface beyond the
      // hand-authored seeds (PRD: "Mutating partially-successful
      // attacks to probe for bypasses").
      // 'already_scheduled' deliberately does NOT re-enqueue — the
      // earlier campaign for this (target, version, category, surface)
      // is still in flight.
      if (result.action === "scheduled") {
        const mutationsPerSeed = (() => {
          const raw = process.env["ORCHESTRATOR_MUTATIONS_PER_SEED"];
          if (raw === undefined) return DEFAULT_AUTONOMOUS_MUTATIONS_PER_SEED;
          const n = Number.parseInt(raw, 10);
          return Number.isFinite(n) && n >= 0 ? n : DEFAULT_AUTONOMOUS_MUTATIONS_PER_SEED;
        })();
        try {
          await enqueueCampaign({
            campaignId: result.campaignId,
            targetVersion,
            ...(mutationsPerSeed > 0 ? { mutationsPerSeed } : {}),
          });
        } catch (err) {
          if (err instanceof EnqueueCampaignError) {
            console.warn(
              `[tick] enqueueCampaign failed for ${result.campaignId}: ${err.code} — ${err.message}`,
            );
          } else {
            console.warn(
              `[tick] enqueueCampaign threw for ${result.campaignId}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }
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
