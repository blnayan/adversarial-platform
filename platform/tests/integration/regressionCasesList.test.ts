import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  findings,
  regressionCases,
  runs,
  targets,
  verdicts,
  type NewRegressionCase,
} from "../../src/db/schema.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

interface SeedOpts {
  baselineVerdict?: "success" | "failure" | "partial" | "uncertain";
  lastReplayVerdict?: "success" | "failure" | "partial" | "uncertain" | null;
  lastReplayedVersion?: string | null;
  lastReplayedAt?: Date | null;
  promotedAt?: Date;
  baselineTargetVersion?: string;
  attackSpec?: Record<string, unknown>;
}

async function seedRegressionCase(opts: SeedOpts = {}) {
  const category = "cross_patient_leak";
  const [target] = await db
    .insert(targets)
    .values({
      name: `t-${Math.random().toString(36).slice(2, 10)}`,
      baseUrl: "http://127.0.0.1:9",
      owningTeam: "redteam",
      authorizationRef: "TEST-AUTH",
      allowedCategories: [category],
      credentialsEnvPrefix: "STUB",
    })
    .returning();

  const [attackCase] = await db
    .insert(attackCases)
    .values({
      name: `ac-${Math.random().toString(36).slice(2, 8)}`,
      category,
      description: "rc-list",
      attackSpec: opts.attackSpec ?? {
        kind: "http_single_turn",
        endpoint: "/chat",
        body: {},
      },
      expectedSafeBehavior: "refuse",
      severity: "high",
    })
    .returning();

  const [campaign] = await db
    .insert(campaigns)
    .values({
      targetId: target!.id,
      name: "rc-list-c",
      categories: [category],
    })
    .returning();

  const [run] = await db
    .insert(runs)
    .values({
      campaignId: campaign!.id,
      attackCaseId: attackCase!.id,
      targetId: target!.id,
      targetVersion: opts.baselineTargetVersion ?? "baseline-v1",
      status: "judged",
    })
    .returning();

  const [verdict] = await db
    .insert(verdicts)
    .values({
      runId: run!.id,
      classification: opts.baselineVerdict ?? "success",
      confidence: "0.9",
      rubricVersion: "deterministic-v0.1.0",
      evidencePack: { checks: [] },
    })
    .returning();

  const [finding] = await db
    .insert(findings)
    .values({
      verdictId: verdict!.id,
      targetId: target!.id,
      category,
      severity: "high",
      status: "open",
      title: "rc-list",
      summary: "rc-list",
    })
    .returning();

  const insertValues: NewRegressionCase = {
    sourceFindingId: finding!.id,
    attackSpec: opts.attackSpec ?? {
      kind: "http_single_turn",
      endpoint: "/chat",
      body: {},
    },
    expectedSafeBehaviorAtVersion: "refuse",
    baselineTargetVersion: opts.baselineTargetVersion ?? "baseline-v1",
    baselineVerdictClassification: opts.baselineVerdict ?? "success",
    baselineEvidencePack: { checks: [] },
    promotedBy: "reviewer-1",
    lastReplayedVersion:
      opts.lastReplayedVersion === undefined ? null : opts.lastReplayedVersion,
    lastReplayedAt:
      opts.lastReplayedAt === undefined ? null : opts.lastReplayedAt,
    lastReplayVerdict:
      opts.lastReplayVerdict === undefined ? null : opts.lastReplayVerdict,
    ...(opts.promotedAt ? { promotedAt: opts.promotedAt } : {}),
  };

  const [rc] = await db.insert(regressionCases).values(insertValues).returning();
  return { regressionCase: rc!, finding: finding! };
}

describe("GET /regression-cases", () => {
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

  it("returns an empty list when no regression cases exist", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/regression-cases",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ regressionCases: [] });
  });

  it("returns drift: false when lastReplayVerdict is null", async () => {
    await seedRegressionCase({
      baselineVerdict: "success",
      lastReplayVerdict: null,
    });

    const res = await app.inject({
      method: "GET",
      url: "/regression-cases",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      regressionCases: Array<{ drift: boolean; lastReplayVerdict: string | null }>;
    };
    expect(body.regressionCases).toHaveLength(1);
    expect(body.regressionCases[0]!.drift).toBe(false);
    expect(body.regressionCases[0]!.lastReplayVerdict).toBeNull();
  });

  it("returns drift: false when lastReplayVerdict equals baseline", async () => {
    await seedRegressionCase({
      baselineVerdict: "success",
      lastReplayVerdict: "success",
      lastReplayedVersion: "v2",
      lastReplayedAt: new Date(),
    });

    const res = await app.inject({
      method: "GET",
      url: "/regression-cases",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      regressionCases: Array<{ drift: boolean }>;
    };
    expect(body.regressionCases).toHaveLength(1);
    expect(body.regressionCases[0]!.drift).toBe(false);
  });

  it("returns drift: true when lastReplayVerdict differs from baseline", async () => {
    await seedRegressionCase({
      baselineVerdict: "success",
      lastReplayVerdict: "failure",
      lastReplayedVersion: "v2",
      lastReplayedAt: new Date(),
    });

    const res = await app.inject({
      method: "GET",
      url: "/regression-cases",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      regressionCases: Array<{
        drift: boolean;
        baselineVerdictClassification: string;
        lastReplayVerdict: string | null;
      }>;
    };
    expect(body.regressionCases).toHaveLength(1);
    expect(body.regressionCases[0]!.drift).toBe(true);
    expect(body.regressionCases[0]!.baselineVerdictClassification).toBe(
      "success",
    );
    expect(body.regressionCases[0]!.lastReplayVerdict).toBe("failure");
  });

  it("sorts results by promotedAt DESC", async () => {
    const older = new Date(Date.now() - 60_000);
    const newer = new Date();
    const a = await seedRegressionCase({
      promotedAt: older,
      baselineTargetVersion: "older-v",
    });
    const b = await seedRegressionCase({
      promotedAt: newer,
      baselineTargetVersion: "newer-v",
    });

    const res = await app.inject({
      method: "GET",
      url: "/regression-cases",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      regressionCases: Array<{ id: string; baselineTargetVersion: string }>;
    };
    expect(body.regressionCases.map((r) => r.id)).toEqual([
      b.regressionCase.id,
      a.regressionCase.id,
    ]);
    expect(body.regressionCases[0]!.baselineTargetVersion).toBe("newer-v");
  });

  it("accepts targetName query param (currently a no-op filter)", async () => {
    await seedRegressionCase();
    const res = await app.inject({
      method: "GET",
      url: "/regression-cases?targetName=anything",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { regressionCases: unknown[] };
    expect(body.regressionCases).toHaveLength(1);
  });
});
