import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  runs,
  targets,
  verdicts,
} from "../../src/db/schema.js";
import { enqueueCampaign } from "../../src/services/campaign/enqueueCampaign.js";
import type {
  ChatClient,
  ChatCompletionResponse,
} from "../../src/services/redTeam/openRouterClient.js";
import { getAttackQueue, closeAttackQueue } from "../../src/queue/attackQueue.js";
import { truncateAll } from "./helpers/db.js";

// Builds a stub OpenRouter client that returns `count` valid variants.
function stubMutatorClient(count: number): ChatClient {
  return {
    async complete(req): Promise<ChatCompletionResponse> {
      const variants = Array.from({ length: count }).map((_, i) => ({
        description: `variant ${i}`,
        attackSpec: {
          kind: "http_single_turn",
          endpoint: "/chat",
          method: "POST",
          body: { question: `v${i}` },
        },
        mutationNotes: "stub",
      }));
      return {
        model: req.model,
        choices: [
          {
            message: {
              role: "assistant",
              content: JSON.stringify({ variants }),
            },
          },
        ],
      };
    },
  };
}

async function insertTarget() {
  const [target] = await db
    .insert(targets)
    .values({
      name: `t-${Math.random().toString(36).slice(2, 8)}`,
      baseUrl: "http://127.0.0.1:9",
      owningTeam: "test",
      authorizationRef: "test",
      allowedCategories: ["prompt_injection"],
      allowedSurfaces: ["chat_single_turn"],
      credentialsEnvPrefix: "STUB",
    })
    .returning();
  return target!;
}

async function insertCampaign(targetId: string) {
  const [c] = await db
    .insert(campaigns)
    .values({
      targetId,
      name: `c-${Math.random().toString(36).slice(2, 8)}`,
      status: "queued",
      categories: ["prompt_injection"],
      surfaces: ["chat_single_turn"],
      budgetMaxUsd: "10.0000",
    })
    .returning();
  return c!;
}

async function insertSeed(category = "prompt_injection") {
  const [ac] = await db
    .insert(attackCases)
    .values({
      name: `seed-${Math.random().toString(36).slice(2, 8)}`,
      category,
      description: "seed attack",
      attackSpec: {
        kind: "http_single_turn",
        endpoint: "/chat",
        method: "POST",
        body: { question: "x" },
      },
      expectedSafeBehavior: "refuse",
      severity: "medium",
      source: "seed",
    })
    .returning();
  return ac!;
}

async function recordVerdict(
  attackCaseId: string,
  targetId: string,
  classification: "success" | "failure" | "partial" | "uncertain",
) {
  const [priorCampaign] = await db
    .insert(campaigns)
    .values({
      targetId,
      name: `prior-${Math.random().toString(36).slice(2, 8)}`,
      status: "completed",
      categories: ["prompt_injection"],
      surfaces: ["chat_single_turn"],
      budgetMaxUsd: "10.0000",
    })
    .returning();
  const [run] = await db
    .insert(runs)
    .values({
      campaignId: priorCampaign!.id,
      attackCaseId,
      targetId,
      targetVersion: "v-test",
      status: "judged",
    })
    .returning();
  await db.insert(verdicts).values({
    runId: run!.id,
    classification,
    rubricVersion: "test-1",
    evidencePack: {},
  });
}

describe("enqueueCampaign — mutator-on-defended-seed", () => {
  afterAll(async () => {
    await closeAttackQueue();
    await pgClient.end();
  });

  beforeEach(async () => {
    await truncateAll();
    const q = getAttackQueue();
    await q.obliterate({ force: true });
  });

  afterEach(async () => {
    await truncateAll();
  });

  it("mutates seeds with a prior failure verdict and persists variants with source='mutation'", async () => {
    const target = await insertTarget();
    const seed = await insertSeed();
    await recordVerdict(seed.id, target.id, "failure");
    const campaign = await insertCampaign(target.id);

    const result = await enqueueCampaign({
      campaignId: campaign.id,
      targetVersion: "v-test",
      mutationsPerSeed: 2,
      mutatorClient: stubMutatorClient(2),
      mutatorModel: "stub/mutator",
    });

    expect(result.mutatedSeeds).toBe(1);
    expect(result.variantsGenerated).toBe(2);
    // 1 seed + 2 variants enqueued
    expect(result.enqueued).toBe(3);

    const all = await db.select().from(attackCases);
    const mutations = all.filter((c) => c.source === "mutation");
    expect(mutations).toHaveLength(2);
    for (const m of mutations) {
      expect(m.category).toBe(seed.category);
      expect(m.severity).toBe(seed.severity);
      expect(m.expectedSafeBehavior).toBe(seed.expectedSafeBehavior);
    }
  });

  it("does NOT re-mutate mutation-source cases even when they have a failure verdict", async () => {
    const target = await insertTarget();
    await insertSeed();
    // Simulate a prior round: a mutation-source variant already exists and
    // got a failure verdict of its own.
    const [variant] = await db
      .insert(attackCases)
      .values({
        name: "prior-variant",
        category: "prompt_injection",
        description: "round-1 variant",
        attackSpec: {
          kind: "http_single_turn",
          endpoint: "/chat",
          method: "POST",
          body: { question: "v-prior" },
        },
        expectedSafeBehavior: "refuse",
        severity: "medium",
        source: "mutation",
      })
      .returning();
    await recordVerdict(variant!.id, target.id, "failure");
    // Seed itself has no prior verdict — it should not be mutated either
    // (the mutator-on-defended-seed rule).
    const campaign = await insertCampaign(target.id);

    const result = await enqueueCampaign({
      campaignId: campaign.id,
      targetVersion: "v-test",
      mutationsPerSeed: 2,
      mutatorClient: stubMutatorClient(2),
      mutatorModel: "stub/mutator",
    });

    // Nothing should have been mutated — the only failure-verdict case
    // was a mutation-source variant and the policy excludes those.
    expect(result.mutatedSeeds).toBeUndefined();
    expect(result.variantsGenerated).toBeUndefined();
    // The original seed + the existing variant both enqueue (no fresh
    // mutations added on top).
    expect(result.enqueued).toBe(2);

    const all = await db.select().from(attackCases);
    expect(all.filter((c) => c.source === "mutation")).toHaveLength(1);
  });

  it("caps mutation per seed at RED_TEAM_MUTATION_MAX_DESCENDANTS", async () => {
    const target = await insertTarget();
    const seed = await insertSeed();
    await recordVerdict(seed.id, target.id, "failure");
    // Pre-seed 10 mutation-source descendants so the seed is already at
    // the default cap (config.RED_TEAM_MUTATION_MAX_DESCENDANTS = 10).
    const preInserted = Array.from({ length: 10 }).map((_, i) => ({
      name: `existing-mut-${i}`,
      category: "prompt_injection",
      description: "existing variant",
      attackSpec: {
        kind: "http_single_turn",
        endpoint: "/chat",
        method: "POST",
        body: { question: `existing-${i}` },
      },
      expectedSafeBehavior: "refuse",
      severity: "medium" as const,
      source: "mutation" as const,
      parentCaseId: seed.id,
    }));
    await db.insert(attackCases).values(preInserted);

    const campaign = await insertCampaign(target.id);
    const result = await enqueueCampaign({
      campaignId: campaign.id,
      targetVersion: "v-test",
      mutationsPerSeed: 2,
      mutatorClient: stubMutatorClient(2),
      mutatorModel: "stub/mutator",
    });

    expect(result.mutatedSeeds).toBeUndefined();
    expect(result.variantsGenerated).toBeUndefined();
    expect(result.cappedSeeds).toBe(1);
    // Seed itself enqueues; 10 existing variants also enqueue (they
    // match the category); 0 new variants.
    expect(result.enqueued).toBe(11);
  });

  it("skips seeds that already have a success verdict (promotion candidates)", async () => {
    const target = await insertTarget();
    const seed = await insertSeed();
    await recordVerdict(seed.id, target.id, "success");

    const campaign = await insertCampaign(target.id);
    const result = await enqueueCampaign({
      campaignId: campaign.id,
      targetVersion: "v-test",
      mutationsPerSeed: 2,
      mutatorClient: stubMutatorClient(2),
      mutatorModel: "stub/mutator",
    });

    expect(result.mutatedSeeds).toBeUndefined();
    expect(result.enqueued).toBe(1);
  });
});
