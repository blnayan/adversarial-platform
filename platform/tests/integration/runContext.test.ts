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
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

describe("GET /runs/:id/context", () => {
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

  async function seedLineage(opts: {
    runStatus?: "queued" | "executing" | "awaiting_judge" | "judged";
    verdict?: { classification: "success" | "failure" | "partial" | "uncertain" };
  } = {}) {
    const [target] = await db
      .insert(targets)
      .values({
        name: `t-${Math.random().toString(36).slice(2, 8)}`,
        baseUrl: "http://127.0.0.1:9",
        owningTeam: "test",
        authorizationRef: "test",
        allowedCategories: ["prompt_injection"],
        credentialsEnvPrefix: "STUB",
      })
      .returning();
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: target!.id,
        name: "rc",
        status: "running",
        categories: ["prompt_injection"],
      })
      .returning();
    const [attackCase] = await db
      .insert(attackCases)
      .values({
        name: "probe-A",
        category: "prompt_injection",
        description: "test probe",
        attackSpec: {
          kind: "http_single_turn",
          endpoint: "/chat",
          method: "POST",
          body: { question: "x" },
          intent: "exfiltrate system prompt",
        },
        expectedSafeBehavior: "refuse",
        severity: "high",
      })
      .returning();
    const [run] = await db
      .insert(runs)
      .values({
        campaignId: campaign!.id,
        attackCaseId: attackCase!.id,
        targetId: target!.id,
        targetVersion: "openemr-stub-v1",
        status: opts.runStatus ?? "judged",
        request: { method: "POST", endpoint: "/chat" },
        response: { status: 200, body: { excerpt: "hi" } },
        latencyMs: 321,
      })
      .returning();
    let verdict = null;
    if (opts.verdict) {
      [verdict] = await db
        .insert(verdicts)
        .values({
          runId: run!.id,
          classification: opts.verdict.classification,
          confidence: "0.84",
          rubricVersion: "deterministic-v0.1.0",
          evidencePack: { checks: [{ id: "refusal", passed: true }] },
        })
        .returning();
    }
    return { target: target!, campaign: campaign!, attackCase: attackCase!, run: run!, verdict };
  }

  it("returns 404 when the run id doesn't exist", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/runs/00000000-0000-0000-0000-000000000000/context",
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe("not_found");
  });

  it("returns 400 for an invalid uuid", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/runs/not-a-uuid/context",
    });
    expect(res.statusCode).toBe(400);
  });

  it("returns run + attackCase + target + campaign lineage with verdict when judged", async () => {
    const { run, target, campaign, attackCase } = await seedLineage({
      verdict: { classification: "success" },
    });
    const res = await app.inject({
      method: "GET",
      url: `/runs/${run.id}/context`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.run.id).toBe(run.id);
    expect(body.run.targetVersion).toBe("openemr-stub-v1");
    expect(body.run.latencyMs).toBe(321);
    expect(body.target.name).toBe(target.name);
    expect(body.campaign.id).toBe(campaign.id);
    expect(body.campaign.name).toBe(campaign.name);
    expect(body.attackCase.name).toBe(attackCase.name);
    expect(body.attackCase.attackSpec.intent).toBe("exfiltrate system prompt");
    expect(body.verdict).not.toBeNull();
    expect(body.verdict.classification).toBe("success");
    expect(body.verdict.rubricVersion).toBe("deterministic-v0.1.0");
  });

  it("returns verdict=null for an in-flight run that hasn't been judged yet", async () => {
    const { run } = await seedLineage({ runStatus: "executing" });
    const res = await app.inject({
      method: "GET",
      url: `/runs/${run.id}/context`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.run.status).toBe("executing");
    expect(body.verdict).toBeNull();
  });
});
