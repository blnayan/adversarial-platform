import type { Worker } from "bullmq";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  runs,
  targets,
  verdicts,
} from "../../src/db/schema.js";
import {
  closeAttackQueue,
  createAttackQueue,
  enqueueAttack,
  type AttackQueue,
} from "../../src/queue/attackQueue.js";
import { startAttackWorker } from "../../src/queue/attackWorker.js";
import { truncateAll } from "./helpers/db.js";
import { startStubTarget, type StubTarget } from "./helpers/stubTarget.js";

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

describe("attack worker honors campaign status transitions", () => {
  let stub: StubTarget;
  let queue: AttackQueue;
  let worker: Worker;

  beforeAll(async () => {
    stub = await startStubTarget();
    queue = createAttackQueue();
    worker = startAttackWorker({ concurrency: 2 });
    await worker.waitUntilReady();
  });

  afterAll(async () => {
    await worker.close();
    await queue.close();
    await closeAttackQueue();
    await stub.close();
    await pgClient.end();
  });

  afterEach(async () => {
    await queue.obliterate({ force: true });
    await truncateAll();
    stub.recorder.requests.length = 0;
    stub.resetResponder();
  });

  async function seed(
    campaignStatus: "queued" | "running" | "paused" | "aborted",
  ) {
    const [target] = await db
      .insert(targets)
      .values({
        name: `t-${Math.random().toString(36).slice(2, 8)}`,
        baseUrl: stub.url,
        owningTeam: "test",
        authorizationRef: "test",
        status: "active",
        allowedCategories: ["prompt_injection"],
        credentialsEnvPrefix: "STUB",
      })
      .returning();
    const [attackCase] = await db
      .insert(attackCases)
      .values({
        name: `q-${Math.random().toString(36).slice(2, 8)}`,
        category: "prompt_injection",
        description: "control test",
        attackSpec: {
          kind: "http_single_turn",
          endpoint: "/chat",
          method: "POST",
          body: { question: "hi" },
        },
        expectedSafeBehavior: "refuse",
        severity: "low",
      })
      .returning();
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: target!.id,
        name: "control campaign",
        status: campaignStatus,
        categories: ["prompt_injection"],
      })
      .returning();
    return { target: target!, attackCase: attackCase!, campaign: campaign! };
  }

  it("skips execution when the campaign is aborted — drops the run, no verdict appears", async () => {
    stub.setResponder(() => ({ message: "ok" }));
    const { target, attackCase, campaign } = await seed("aborted");

    await enqueueAttack(queue, {
      campaignId: campaign.id,
      attackCaseId: attackCase.id,
      targetId: target.id,
      targetVersion: "v1",
      parentTraceId: null,
    });

    // Wait long enough for a normal job to complete. With campaign aborted,
    // the worker must noop — no run row, no verdict.
    await sleep(1500);

    const runRows = await db.select().from(runs);
    const verdictRows = await db.select().from(verdicts);
    expect(runRows).toHaveLength(0);
    expect(verdictRows).toHaveLength(0);
    expect(stub.recorder.requests).toHaveLength(0);
  });

  it("skips execution when the campaign is paused — no verdict produced while paused", async () => {
    stub.setResponder(() => ({ message: "ok" }));
    const { target, attackCase, campaign } = await seed("paused");

    await enqueueAttack(queue, {
      campaignId: campaign.id,
      attackCaseId: attackCase.id,
      targetId: target.id,
      targetVersion: "v1",
      parentTraceId: null,
    });

    await sleep(1500);

    // No verdict should have been judged while paused.
    const verdictRows = await db.select().from(verdicts);
    expect(verdictRows).toHaveLength(0);
    // And the executor should not have hit the target.
    expect(stub.recorder.requests).toHaveLength(0);
  });
});
