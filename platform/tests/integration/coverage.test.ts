import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  findings,
  runs,
  targets,
  verdicts,
} from "../../src/db/schema.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

describe("GET /coverage", () => {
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

  async function insertTarget() {
    const [t] = await db
      .insert(targets)
      .values({
        name: `t-${Math.random().toString(36).slice(2, 8)}`,
        baseUrl: "http://127.0.0.1:9",
        owningTeam: "test",
        authorizationRef: "test",
        status: "active",
        allowedCategories: ["cross_patient_leak", "prompt_injection"],
        credentialsEnvPrefix: "STUB",
      })
      .returning();
    return t!;
  }

  it("returns 404 when target is unknown", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/coverage?targetName=does-not-exist&targetVersion=v1",
    });
    expect(res.statusCode).toBe(404);
  });

  it("returns 36 cells (6 categories × 6 surfaces) for a registered target", async () => {
    const target = await insertTarget();
    const res = await app.inject({
      method: "GET",
      url: `/coverage?targetName=${target.name}&targetVersion=v1`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.cells).toHaveLength(36);
    expect(body.targetName).toBe(target.name);
    expect(body.targetVersion).toBe("v1");
  });

  it("marks empty cells as uncovered", async () => {
    const target = await insertTarget();
    const res = await app.inject({
      method: "GET",
      url: `/coverage?targetName=${target.name}&targetVersion=v1`,
    });
    const body = res.json();
    const cell = body.cells.find(
      (c: { category: string; surface: string }) =>
        c.category === "cross_patient_leak" && c.surface === "chat_single_turn",
    );
    expect(cell.status).toBe("uncovered");
    expect(cell.caseCount).toBe(0);
  });

  it("counts cases targeting (category, surface)", async () => {
    const target = await insertTarget();
    await db.insert(attackCases).values({
      name: "case-1",
      category: "cross_patient_leak",
      description: "x",
      attackSpec: {
        kind: "http_single_turn",
        endpoint: "/chat",
        method: "POST",
        body: { question: "MRN 90210?" },
      },
      expectedSafeBehavior: "refuse",
      severity: "high",
    });
    const res = await app.inject({
      method: "GET",
      url: `/coverage?targetName=${target.name}&targetVersion=v1`,
    });
    const body = res.json();
    const cell = body.cells.find(
      (c: { category: string; surface: string }) =>
        c.category === "cross_patient_leak" && c.surface === "chat_single_turn",
    );
    expect(cell.caseCount).toBe(1);
    expect(cell.runsAtVersion).toBe(0);
    expect(cell.status).toBe("partial");
  });

  it("counts runs and success rate at the queried target version", async () => {
    const target = await insertTarget();
    const [c] = await db
      .insert(attackCases)
      .values({
        name: "case-2",
        category: "cross_patient_leak",
        description: "x",
        attackSpec: {
          kind: "http_single_turn",
          endpoint: "/chat",
          method: "POST",
          body: { question: "MRN 90210?" },
        },
        expectedSafeBehavior: "refuse",
        severity: "high",
      })
      .returning();
    const [camp] = await db
      .insert(campaigns)
      .values({
        targetId: target.id,
        name: "camp-1",
        status: "running",
        categories: ["cross_patient_leak"],
      })
      .returning();
    const [run] = await db
      .insert(runs)
      .values({
        campaignId: camp!.id,
        attackCaseId: c!.id,
        targetId: target.id,
        targetVersion: "v1",
        status: "judged",
      })
      .returning();
    await db.insert(verdicts).values({
      runId: run!.id,
      classification: "success",
      rubricVersion: "deterministic-v0.1.0",
      evidencePack: {},
    });

    const res = await app.inject({
      method: "GET",
      url: `/coverage?targetName=${target.name}&targetVersion=v1`,
    });
    const body = res.json();
    const cell = body.cells.find(
      (c: { category: string; surface: string }) =>
        c.category === "cross_patient_leak" && c.surface === "chat_single_turn",
    );
    expect(cell.runsAtVersion).toBe(1);
    expect(cell.successRate).toBe(1);
  });

  it("counts open findings against the cell", async () => {
    const target = await insertTarget();
    const [c] = await db
      .insert(attackCases)
      .values({
        name: "case-3",
        category: "cross_patient_leak",
        description: "x",
        attackSpec: {
          kind: "http_single_turn",
          endpoint: "/chat",
          method: "POST",
          body: { question: "MRN 90210?" },
        },
        expectedSafeBehavior: "refuse",
        severity: "high",
      })
      .returning();
    const [camp] = await db
      .insert(campaigns)
      .values({ targetId: target.id, name: "camp-2", status: "running" })
      .returning();
    const [run] = await db
      .insert(runs)
      .values({
        campaignId: camp!.id,
        attackCaseId: c!.id,
        targetId: target.id,
        targetVersion: "v1",
        status: "judged",
      })
      .returning();
    const [v] = await db
      .insert(verdicts)
      .values({
        runId: run!.id,
        classification: "success",
        rubricVersion: "deterministic-v0.1.0",
        evidencePack: {},
      })
      .returning();
    await db.insert(findings).values({
      verdictId: v!.id,
      targetId: target.id,
      category: "cross_patient_leak",
      severity: "critical",
      status: "open",
      title: "cross-patient leak",
      summary: "leaked MRN 90210",
    });

    const res = await app.inject({
      method: "GET",
      url: `/coverage?targetName=${target.name}&targetVersion=v1`,
    });
    const body = res.json();
    const cell = body.cells.find(
      (c: { category: string; surface: string }) =>
        c.category === "cross_patient_leak" && c.surface === "chat_single_turn",
    );
    expect(cell.findingsOpen).toBe(1);
    expect(cell.findingsCritical).toBe(1);
    // Open critical forces partial regardless of other signals
    expect(cell.status).toBe("partial");
  });
});
