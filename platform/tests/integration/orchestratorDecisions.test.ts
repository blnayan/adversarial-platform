import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  orchestratorDecisions,
  targets,
  type NewOrchestratorDecision,
} from "../../src/db/schema.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

async function seedTarget(name = `t-${Math.random().toString(36).slice(2, 8)}`) {
  const [t] = await db
    .insert(targets)
    .values({
      name,
      baseUrl: "http://127.0.0.1:9",
      owningTeam: "test",
      authorizationRef: "TEST",
      status: "active",
      allowedCategories: ["prompt_injection"],
      credentialsEnvPrefix: "STUB",
    })
    .returning();
  return t!;
}

async function seedDecision(
  targetId: string,
  overrides: Partial<NewOrchestratorDecision> = {},
) {
  const [row] = await db
    .insert(orchestratorDecisions)
    .values({
      targetId,
      targetVersion: "v1",
      decision: "idle",
      reason: "seed",
      ...overrides,
    })
    .returning();
  return row!;
}

describe("GET /orchestrator/decisions", () => {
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

  it("returns an empty list when no decisions exist", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/orchestrator/decisions",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ decisions: [] });
  });

  it("returns decisions sorted by createdAt DESC and respects limit", async () => {
    const t = await seedTarget();
    const older = new Date(Date.now() - 120_000);
    const middle = new Date(Date.now() - 60_000);
    const newer = new Date();
    const a = await seedDecision(t.id, {
      reason: "older",
      createdAt: older,
    });
    const b = await seedDecision(t.id, {
      reason: "middle",
      createdAt: middle,
    });
    const c = await seedDecision(t.id, {
      reason: "newer",
      createdAt: newer,
    });

    const res = await app.inject({
      method: "GET",
      url: "/orchestrator/decisions",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { decisions: Array<{ id: string; reason: string }> };
    expect(body.decisions.map((d) => d.id)).toEqual([c.id, b.id, a.id]);

    const limited = await app.inject({
      method: "GET",
      url: "/orchestrator/decisions?limit=2",
    });
    const limitedBody = limited.json() as {
      decisions: Array<{ id: string }>;
    };
    expect(limitedBody.decisions.map((d) => d.id)).toEqual([c.id, b.id]);
  });

  it("filters by targetName when provided", async () => {
    const t1 = await seedTarget("alpha");
    const t2 = await seedTarget("beta");
    await seedDecision(t1.id, { reason: "alpha-r" });
    await seedDecision(t2.id, { reason: "beta-r" });

    const res = await app.inject({
      method: "GET",
      url: "/orchestrator/decisions?targetName=alpha",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { decisions: Array<{ reason: string }> };
    expect(body.decisions).toHaveLength(1);
    expect(body.decisions[0]!.reason).toBe("alpha-r");
  });

  it("returns empty list when targetName doesn't match a known target", async () => {
    const t = await seedTarget("real");
    await seedDecision(t.id);
    const res = await app.inject({
      method: "GET",
      url: "/orchestrator/decisions?targetName=ghost",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ decisions: [] });
  });

  it("rejects limit > 200", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/orchestrator/decisions?limit=500",
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: string };
    expect(body.error).toBe("validation_failed");
  });

  it("rejects limit < 1", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/orchestrator/decisions?limit=0",
    });
    expect(res.statusCode).toBe(400);
  });
});
