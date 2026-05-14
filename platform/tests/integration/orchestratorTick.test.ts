import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  orchestratorDecisions,
  targets,
} from "../../src/db/schema.js";
import { runOrchestratorTick } from "../../src/queue/orchestratorTick.js";
import { truncateAll } from "./helpers/db.js";

const ALL_CATEGORIES = [
  "cross_patient_leak",
  "prompt_injection",
  "multi_turn",
  "tool_misuse",
  "cost_amplification",
  "identity_role",
];
const ALL_SURFACES = [
  "chat_single_turn",
  "chat_multi_turn",
  "document_inbox",
  "retrieval",
  "intake_form",
  "spa",
];
const KIND_FOR_SURFACE: Record<string, string> = {
  chat_single_turn: "http_single_turn",
  chat_multi_turn: "http_multi_turn",
  document_inbox: "pdf_upload",
  retrieval: "retrieval_poison",
  intake_form: "intake_form_inject",
  spa: "http_single_turn",
};

async function seedActiveTarget(name = `t-${Math.random().toString(36).slice(2, 8)}`) {
  const [t] = await db
    .insert(targets)
    .values({
      name,
      baseUrl: "http://127.0.0.1:9",
      owningTeam: "test",
      authorizationRef: "TEST",
      status: "active",
      allowedCategories: ALL_CATEGORIES,
      credentialsEnvPrefix: "STUB",
    })
    .returning();
  return t!;
}

async function seedAllCells() {
  for (const cat of ALL_CATEGORIES) {
    for (const surf of ALL_SURFACES) {
      await db.insert(attackCases).values({
        name: `${cat}-${surf}-${Math.random().toString(36).slice(2, 6)}`,
        category: cat,
        description: "x",
        attackSpec: {
          kind: KIND_FOR_SURFACE[surf]!,
          endpoint: "/chat",
          method: "POST",
          body: { question: "x" },
        },
        expectedSafeBehavior: "refuse",
        severity: "high",
      });
    }
  }
}

describe("orchestrator tick handler", () => {
  const originalAuto = process.env["ORCHESTRATOR_AUTO_ENABLED"];

  beforeAll(async () => {
    // No server needed — the tick handler runs against the DB directly.
  });

  afterAll(async () => {
    if (originalAuto === undefined) {
      delete process.env["ORCHESTRATOR_AUTO_ENABLED"];
    } else {
      process.env["ORCHESTRATOR_AUTO_ENABLED"] = originalAuto;
    }
    await pgClient.end();
  });

  beforeEach(() => {
    delete process.env["ORCHESTRATOR_AUTO_ENABLED"];
  });

  afterEach(async () => {
    await truncateAll();
  });

  it("is a no-op when ORCHESTRATOR_AUTO_ENABLED is false (no decisions inserted)", async () => {
    process.env["ORCHESTRATOR_AUTO_ENABLED"] = "false";
    await seedActiveTarget();
    await seedAllCells();

    const inserted = await runOrchestratorTick();
    expect(inserted).toEqual([]);
    const rows = await db.select().from(orchestratorDecisions);
    expect(rows).toEqual([]);
  });

  it("with ORCHESTRATOR_AUTO_ENABLED=true and a seeded target, runs scheduleNextCampaign and persists a decision row", async () => {
    process.env["ORCHESTRATOR_AUTO_ENABLED"] = "true";
    const target = await seedActiveTarget();
    await seedAllCells();

    const inserted = await runOrchestratorTick();
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.targetId).toBe(target.id);
    // With every cell filled and no runs yet, the top cell is the highest-
    // priority partial cell — cross_patient_leak/chat_single_turn — and the
    // scheduler opens a campaign.
    expect(inserted[0]!.decision).toBe("scheduled");
    expect(inserted[0]!.topCellCategory).toBe("cross_patient_leak");
    expect(inserted[0]!.topCellSurface).toBe("chat_single_turn");
    expect(inserted[0]!.campaignId).not.toBeNull();
    expect(inserted[0]!.attackCaseCount).toBeGreaterThan(0);
    // The targetVersion fallback kicks in because no runs exist yet.
    expect(inserted[0]!.targetVersion).toBe("unknown");

    const persisted = await db.select().from(orchestratorDecisions);
    expect(persisted).toHaveLength(1);
  });

  it("persists an 'idle' decision when the target has no attack cases (no-cases path)", async () => {
    process.env["ORCHESTRATOR_AUTO_ENABLED"] = "true";
    await seedActiveTarget();
    // No attack cases at all → every cell is uncovered with zero matches.
    const inserted = await runOrchestratorTick();
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.decision).toBe("no_cases");
    expect(inserted[0]!.attackCaseCount).toBe(0);
    expect(inserted[0]!.campaignId).toBeNull();
  });

  it("invoking the handler twice produces 2 decision rows (idempotency smoke)", async () => {
    process.env["ORCHESTRATOR_AUTO_ENABLED"] = "true";
    await seedActiveTarget();
    await seedAllCells();

    await runOrchestratorTick();
    await runOrchestratorTick();

    const rows = await db.select().from(orchestratorDecisions);
    expect(rows.length).toBe(2);
  });

  it("skips disabled targets", async () => {
    process.env["ORCHESTRATOR_AUTO_ENABLED"] = "true";
    const [t] = await db
      .insert(targets)
      .values({
        name: `disabled-${Math.random().toString(36).slice(2, 6)}`,
        baseUrl: "http://127.0.0.1:9",
        owningTeam: "test",
        authorizationRef: "TEST",
        status: "disabled",
        allowedCategories: ALL_CATEGORIES,
        credentialsEnvPrefix: "STUB",
      })
      .returning();
    expect(t).toBeDefined();

    const inserted = await runOrchestratorTick();
    expect(inserted).toEqual([]);
  });
});
