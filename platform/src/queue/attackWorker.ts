import { Worker, type WorkerOptions } from "bullmq";
import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { campaigns } from "../db/schema.js";
import { executeRun } from "../services/attackExecutor.js";
import {
  ATTACK_QUEUE_NAME,
  type AttackJobPayload,
  enqueueAttack,
  getAttackQueue,
} from "./attackQueue.js";
import { redisConnectionOptions } from "./connection.js";

export interface StartWorkerOptions {
  concurrency?: number;
  // Delay (ms) to re-enqueue a job for when its campaign is paused. Kept
  // small in tests; production default is 5s.
  pausedRequeueDelayMs?: number;
}

// Slice 5.4: before each job is executed, re-read the campaign's current
// status. If aborted, drop the job (noop — return without invoking the
// executor). If paused, re-enqueue the same payload with a small delay so
// the worker keeps polling without spinning, and the run resumes once the
// campaign flips back to 'running' (or gets cancelled / completed).
//
// This check sits ahead of executeRun on purpose — the executor itself is
// untouched, preserving slice 2.0/2.1/2.2 worker semantics for the happy
// path. Re-enqueue uses the same singleton queue the producer uses.
async function shouldExecute(
  payload: AttackJobPayload,
  pausedRequeueDelayMs: number,
): Promise<"execute" | "drop" | "requeued"> {
  const [campaign] = await db
    .select({ status: campaigns.status })
    .from(campaigns)
    .where(eq(campaigns.id, payload.campaignId))
    .limit(1);
  if (!campaign) return "drop";
  if (campaign.status === "aborted" || campaign.status === "completed") {
    return "drop";
  }
  if (campaign.status === "paused") {
    const queue = getAttackQueue();
    await enqueueAttack(queue, payload, { delay: pausedRequeueDelayMs });
    return "requeued";
  }
  return "execute";
}

// Spawns a BullMQ Worker that drives executeRun for each job. The worker
// stays running until close(). On failure the executor itself persists a
// failed run row (see attackExecutor.ts catch block); we re-throw so the
// job is retried by BullMQ per the queue's defaultJobOptions.attempts.
export function startAttackWorker(opts: StartWorkerOptions = {}): Worker<AttackJobPayload> {
  const workerOpts: WorkerOptions = {
    connection: redisConnectionOptions(),
    concurrency: opts.concurrency ?? 4,
  };
  const pausedRequeueDelayMs = opts.pausedRequeueDelayMs ?? 5000;

  const worker = new Worker<AttackJobPayload>(
    ATTACK_QUEUE_NAME,
    async (job) => {
      const gate = await shouldExecute(job.data, pausedRequeueDelayMs);
      if (gate === "drop") {
        return { skipped: true, reason: "campaign_not_active" };
      }
      if (gate === "requeued") {
        return { skipped: true, reason: "campaign_paused" };
      }
      const run = await executeRun(job.data);
      return { runId: run.id, status: run.status };
    },
    workerOpts,
  );

  worker.on("failed", (job, err) => {
    console.warn(
      `[worker] job ${job?.id ?? "<unknown>"} failed: ${err.message}`,
    );
  });

  return worker;
}
