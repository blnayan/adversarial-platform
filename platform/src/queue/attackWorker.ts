import { Worker, type WorkerOptions } from "bullmq";
import { executeRun } from "../services/attackExecutor.js";
import {
  ATTACK_QUEUE_NAME,
  type AttackJobPayload,
} from "./attackQueue.js";
import { redisConnectionOptions } from "./connection.js";

export interface StartWorkerOptions {
  concurrency?: number;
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

  const worker = new Worker<AttackJobPayload>(
    ATTACK_QUEUE_NAME,
    async (job) => {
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
