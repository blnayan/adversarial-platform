import { Queue, type JobsOptions } from "bullmq";
import { redisConnectionOptions } from "./connection.js";

export const ATTACK_QUEUE_NAME = "agentforge.attacks";

export interface AttackJobPayload {
  campaignId: string;
  attackCaseId: string;
  targetId: string;
  targetVersion: string;
  parentTraceId: string | null;
}

export type AttackQueue = Queue<AttackJobPayload>;

// Module-level singleton so callers don't accidentally open one Redis
// connection per enqueue.
let singleton: AttackQueue | null = null;

export function createAttackQueue(): AttackQueue {
  if (singleton) return singleton;
  singleton = new Queue<AttackJobPayload>(ATTACK_QUEUE_NAME, {
    connection: redisConnectionOptions(),
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 2000 },
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 1000 },
    },
  });
  return singleton;
}

export function getAttackQueue(): AttackQueue {
  return singleton ?? createAttackQueue();
}

export async function closeAttackQueue(): Promise<void> {
  if (singleton) {
    await singleton.close();
    singleton = null;
  }
}

export async function enqueueAttack(
  queue: AttackQueue,
  payload: AttackJobPayload,
  opts?: JobsOptions,
): Promise<void> {
  await queue.add("attack", payload, opts);
}
