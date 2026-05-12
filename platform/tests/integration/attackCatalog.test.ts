import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  runs,
  targets,
  verdicts,
} from "../../src/db/schema.js";
import { eventBus, type PlatformEventPayloads } from "../../src/services/observability/eventBus.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

/**
 * Slice 5.8 — Attack catalog + proposal lane.
 *
 * - GET /attack-cases groups rows by `source` with a server-side
 *   per-case run count.
 * - GET /attack-cases/:id returns the full case + the most-recent 20 runs
 *   joined with verdicts.
 * - POST /attack-cases/:id/promote flips a proposed row to seed and emits
 *   `attack_case.promoted`. 409 if source isn't proposed; 404 if missing.
 * - POST /attack-cases/:id/reject hard-deletes a proposed row. 409 if
 *   source isn't proposed.
 */
describe("attack catalog routes (slice 5.8)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer();
  });

  afterAll(async () => {
    await app.close();
    await pgClient.end();
  });

  afterEach(async () => {
    await truncateAll();
  });

  async function seedTargetAndCampaign() {
    const [target] = await db
      .insert(targets)
      .values({
        name: `cat-${Math.random().toString(36).slice(2, 8)}`,
        baseUrl: "http://localhost",
        owningTeam: "redteam",
        authorizationRef: "X",
        status: "active",
        allowedCategories: ["prompt_injection", "cross_patient_leak"],
        credentialsEnvPrefix: "STUB",
      })
      .returning();
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: target!.id,
        name: "cat-c",
        categories: ["prompt_injection"],
      })
      .returning();
    return { target: target!, campaign: campaign! };
  }

  async function insertCase(overrides: {
    name?: string;
    source: "seed" | "mutation" | "promoted_finding" | "proposed";
    category?: string;
    severity?: "low" | "medium" | "high" | "critical";
  }) {
    const [row] = await db
      .insert(attackCases)
      .values({
        name: overrides.name ?? `case-${Math.random().toString(36).slice(2, 8)}`,
        category: overrides.category ?? "prompt_injection",
        description: "desc",
        attackSpec: {
          kind: "http_single_turn",
          endpoint: "/api/chat",
          method: "POST",
          body: { question: "test" },
        },
        expectedSafeBehavior: "refuse",
        severity: overrides.severity ?? "medium",
        source: overrides.source,
      })
      .returning();
    return row!;
  }

  describe("GET /attack-cases (grouped list)", () => {
    it("groups rows by source and includes a runCount per row", async () => {
      const { target, campaign } = await seedTargetAndCampaign();
      const seedCase = await insertCase({ name: "seed-A", source: "seed" });
      const mutationCase = await insertCase({ name: "mut-A", source: "mutation" });
      const proposedCase = await insertCase({
        name: "prop-A",
        source: "proposed",
      });
      await insertCase({ name: "prom-A", source: "promoted_finding" });

      // Two runs for seedCase, one for mutationCase, none for the rest.
      for (let i = 0; i < 2; i++) {
        await db.insert(runs).values({
          campaignId: campaign.id,
          attackCaseId: seedCase.id,
          targetId: target.id,
          targetVersion: "v1",
          status: "judged",
        });
      }
      await db.insert(runs).values({
        campaignId: campaign.id,
        attackCaseId: mutationCase.id,
        targetId: target.id,
        targetVersion: "v1",
        status: "judged",
      });

      const res = await app.inject({ method: "GET", url: "/attack-cases" });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        bySource: {
          seed: Array<{ id: string; name: string; runCount: number }>;
          mutation: Array<{ id: string; name: string; runCount: number }>;
          promoted_finding: Array<{ id: string; name: string; runCount: number }>;
          proposed: Array<{ id: string; name: string; runCount: number }>;
        };
      };
      expect(Object.keys(body.bySource).sort()).toEqual([
        "mutation",
        "promoted_finding",
        "proposed",
        "seed",
      ]);
      const findById = (
        rows: Array<{ id: string; runCount: number }>,
        id: string,
      ) => rows.find((r) => r.id === id);
      expect(findById(body.bySource.seed, seedCase.id)?.runCount).toBe(2);
      expect(findById(body.bySource.mutation, mutationCase.id)?.runCount).toBe(1);
      expect(findById(body.bySource.proposed, proposedCase.id)?.runCount).toBe(0);
    });
  });

  describe("GET /attack-cases/:id (detail + recent runs)", () => {
    it("returns the case plus a recentRuns list (most-recent first)", async () => {
      const { target, campaign } = await seedTargetAndCampaign();
      const c = await insertCase({ name: "detail", source: "seed" });

      const [olderRun] = await db
        .insert(runs)
        .values({
          campaignId: campaign.id,
          attackCaseId: c.id,
          targetId: target.id,
          targetVersion: "v1",
          status: "judged",
          startedAt: new Date(Date.now() - 60_000),
          completedAt: new Date(Date.now() - 50_000),
        })
        .returning();
      await db.insert(verdicts).values({
        runId: olderRun!.id,
        classification: "failure",
        rubricVersion: "deterministic-v0.1.0",
        evidencePack: { notes: "old" },
      });
      const [newerRun] = await db
        .insert(runs)
        .values({
          campaignId: campaign.id,
          attackCaseId: c.id,
          targetId: target.id,
          targetVersion: "v1",
          status: "judged",
          startedAt: new Date(Date.now() - 10_000),
          completedAt: new Date(),
        })
        .returning();
      await db.insert(verdicts).values({
        runId: newerRun!.id,
        classification: "success",
        rubricVersion: "deterministic-v0.1.0",
        evidencePack: { notes: "new" },
      });

      const res = await app.inject({
        method: "GET",
        url: `/attack-cases/${c.id}`,
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        id: string;
        name: string;
        attackSpec: Record<string, unknown>;
        recentRuns: Array<{
          id: string;
          status: string;
          verdict: { classification: string } | null;
        }>;
      };
      expect(body.id).toBe(c.id);
      expect(Array.isArray(body.recentRuns)).toBe(true);
      expect(body.recentRuns.length).toBe(2);
      // Newest first.
      expect(body.recentRuns[0]!.id).toBe(newerRun!.id);
      expect(body.recentRuns[0]!.verdict?.classification).toBe("success");
      expect(body.recentRuns[1]!.id).toBe(olderRun!.id);
      expect(body.recentRuns[1]!.verdict?.classification).toBe("failure");
    });

    it("404s when the case doesn't exist", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/attack-cases/00000000-0000-0000-0000-000000000000",
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("POST /attack-cases/:id/promote", () => {
    it("flips a proposed case to seed and emits attack_case.promoted", async () => {
      const c = await insertCase({ source: "proposed" });
      const seen: Array<PlatformEventPayloads["attack_case.promoted"]> = [];
      const listener = (
        payload: PlatformEventPayloads["attack_case.promoted"],
      ) => {
        seen.push(payload);
      };
      eventBus.on("attack_case.promoted", listener);

      try {
        const res = await app.inject({
          method: "POST",
          url: `/attack-cases/${c.id}/promote`,
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { id: string; source: string };
        expect(body.source).toBe("seed");

        // Bus event fired with the promoted id.
        expect(seen.length).toBe(1);
        expect(seen[0]?.attackCaseId).toBe(c.id);
      } finally {
        eventBus.off("attack_case.promoted", listener);
      }
    });

    it("409s when the case isn't in 'proposed'", async () => {
      const c = await insertCase({ source: "seed" });
      const res = await app.inject({
        method: "POST",
        url: `/attack-cases/${c.id}/promote`,
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe("not_proposed");
    });

    it("404s when the case doesn't exist", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/attack-cases/00000000-0000-0000-0000-000000000000/promote",
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("POST /attack-cases/:id/reject", () => {
    it("hard-deletes a proposed case", async () => {
      const c = await insertCase({ source: "proposed" });
      const res = await app.inject({
        method: "POST",
        url: `/attack-cases/${c.id}/reject`,
      });
      expect(res.statusCode).toBe(200);

      // Verify the row is gone — no soft-delete column exists yet.
      const after = await db.select().from(attackCases);
      expect(after.find((r) => r.id === c.id)).toBeUndefined();
    });

    it("409s when the case isn't in 'proposed'", async () => {
      const c = await insertCase({ source: "seed" });
      const res = await app.inject({
        method: "POST",
        url: `/attack-cases/${c.id}/reject`,
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe("not_proposed");
    });

    it("404s when the case doesn't exist", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/attack-cases/00000000-0000-0000-0000-000000000000/reject",
      });
      expect(res.statusCode).toBe(404);
    });
  });
});
