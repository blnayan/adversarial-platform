import { eq } from "drizzle-orm";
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
import {
  OrchestratorError,
  pickNextCampaign,
} from "../../src/services/orchestrator/pickNextCampaign.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

describe("orchestrator: pickNextCampaign", () => {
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

  async function insertTarget(allowedCategories: string[]) {
    const [t] = await db
      .insert(targets)
      .values({
        name: `t-${Math.random().toString(36).slice(2, 8)}`,
        baseUrl: "http://127.0.0.1:9",
        owningTeam: "test",
        authorizationRef: "test",
        status: "active",
        allowedCategories,
        credentialsEnvPrefix: "STUB",
      })
      .returning();
    return t!;
  }

  async function insertCase(category: string, name = `c-${Math.random().toString(36).slice(2, 8)}`) {
    const [c] = await db
      .insert(attackCases)
      .values({
        name,
        category,
        description: "x",
        attackSpec: {
          kind: "http_single_turn",
          endpoint: "/chat",
          method: "POST",
          body: { question: "x" },
        },
        expectedSafeBehavior: "refuse",
        severity: "high",
      })
      .returning();
    return c!;
  }

  async function insertRunAndVerdict(
    target: { id: string },
    attackCase: { id: string },
    targetVersion: string,
    classification: "success" | "failure",
  ) {
    const [camp] = await db
      .insert(campaigns)
      .values({
        targetId: target.id,
        name: `hist-${Math.random().toString(36).slice(2, 8)}`,
        categories: [],
        status: "completed",
      })
      .returning();
    const [run] = await db
      .insert(runs)
      .values({
        campaignId: camp!.id,
        attackCaseId: attackCase.id,
        targetId: target.id,
        targetVersion,
        status: "judged",
      })
      .returning();
    await db.insert(verdicts).values({
      runId: run!.id,
      classification,
      confidence: "0.8",
      rubricVersion: "deterministic-v0.1.0",
      evidencePack: { checks: [] },
    });
    return { run, camp };
  }

  it("returns 'regression' when a known exploit hasn't been replayed at the new target version", async () => {
    const target = await insertTarget(["cross_patient_leak"]);
    const c = await insertCase("cross_patient_leak");
    // Historical success against old version
    await insertRunAndVerdict(target, c, "old-version", "success");

    const decision = await pickNextCampaign({
      targetName: target.name,
      targetVersion: "new-version",
    });

    expect(decision.kind).toBe("regression");
    expect(decision.regressionCandidateCount).toBeGreaterThanOrEqual(1);
    expect(decision.reason).toMatch(/regression/i);
  });

  it("returns 'campaign' when there's an allowed category with no runs at this version", async () => {
    const target = await insertTarget(["cross_patient_leak", "prompt_injection"]);
    // One case in prompt_injection; cross_patient_leak has no cases at all → under-covered
    await insertCase("prompt_injection");

    const decision = await pickNextCampaign({
      targetName: target.name,
      targetVersion: "new-version",
    });

    expect(decision.kind).toBe("campaign");
    expect(decision.categoriesUnderCovered).toContain("cross_patient_leak");
  });

  it("returns 'campaign' when an allowed category has cases that have never run at this version", async () => {
    const target = await insertTarget(["cross_patient_leak"]);
    // Case exists but no run for new-version
    await insertCase("cross_patient_leak");

    const decision = await pickNextCampaign({
      targetName: target.name,
      targetVersion: "new-version",
    });

    expect(decision.kind).toBe("campaign");
    expect(decision.categoriesUnderCovered).toContain("cross_patient_leak");
  });

  it("returns 'idle' when every allowed-category case has run at this target version and no regressions remain", async () => {
    const target = await insertTarget(["cross_patient_leak"]);
    const c = await insertCase("cross_patient_leak");
    // Already ran at the version we're asking about, verdict failure → not a regression candidate
    await insertRunAndVerdict(target, c, "new-version", "failure");

    const decision = await pickNextCampaign({
      targetName: target.name,
      targetVersion: "new-version",
    });

    expect(decision.kind).toBe("idle");
    expect(decision.reason).toBeTruthy();
  });

  it("prefers 'regression' over 'campaign' when both signals are present", async () => {
    const target = await insertTarget(["cross_patient_leak", "prompt_injection"]);
    const exploitCase = await insertCase("cross_patient_leak");
    await insertRunAndVerdict(target, exploitCase, "old-version", "success");
    // prompt_injection has no cases → would also signal "campaign", but
    // regression takes priority.
    const decision = await pickNextCampaign({
      targetName: target.name,
      targetVersion: "new-version",
    });
    expect(decision.kind).toBe("regression");
  });

  it("throws OrchestratorError when the target is not registered", async () => {
    await expect(
      pickNextCampaign({
        targetName: "ghost",
        targetVersion: "v1",
      }),
    ).rejects.toBeInstanceOf(OrchestratorError);
  });

  it("POST /orchestrator/next returns 200 with the decision", async () => {
    const target = await insertTarget(["cross_patient_leak"]);
    await insertCase("cross_patient_leak");

    const res = await app.inject({
      method: "POST",
      url: "/orchestrator/next",
      payload: { targetName: target.name, targetVersion: "v1" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.kind).toBe("campaign");
  });
});
