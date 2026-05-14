import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  targets,
} from "../../src/db/schema.js";
import { scheduleNextCampaign } from "../../src/services/orchestrator/scheduler.js";
import { truncateAll } from "./helpers/db.js";

describe("scheduleNextCampaign", () => {
  beforeAll(async () => {
    // No server needed — scheduler is pure DB.
  });

  afterAll(async () => {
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
        allowedCategories: [
          "cross_patient_leak",
          "prompt_injection",
          "multi_turn",
          "tool_misuse",
          "cost_amplification",
          "identity_role",
        ],
        credentialsEnvPrefix: "STUB",
      })
      .returning();
    return t!;
  }

  async function insertCase(
    category: string,
    kind: string,
    name = `c-${Math.random().toString(36).slice(2, 8)}`,
  ) {
    const [c] = await db
      .insert(attackCases)
      .values({
        name,
        category,
        description: "x",
        attackSpec: {
          kind,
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

  // The matrix iterates every (category × surface). To isolate a single
  // "top-priority" cell in tests, we backfill the others with stub cases
  // so they're not "uncovered" — uncovered cells (zero cases) outrank
  // any non-uncovered cell. KIND_FOR_SURFACE inverts surfaceFromSpec.
  const KIND_FOR_SURFACE: Record<string, string> = {
    chat_single_turn: "http_single_turn",
    chat_multi_turn: "http_multi_turn",
    document_inbox: "pdf_upload",
    retrieval: "retrieval_poison",
    intake_form: "intake_form_inject",
    spa: "http_single_turn",
  };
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
  async function seedAllCellsExcept(skip: Array<{ category: string; surface: string }>) {
    for (const cat of ALL_CATEGORIES) {
      for (const surf of ALL_SURFACES) {
        if (skip.some((s) => s.category === cat && s.surface === surf)) continue;
        await insertCase(cat, KIND_FOR_SURFACE[surf]!);
      }
    }
  }

  it("returns 'no_cases' when the top-ranked uncovered cell has no matching attackCases", async () => {
    const target = await insertTarget();
    // No attack cases at all → every cell uncovered, top is
    // cross_patient_leak/chat_single_turn but matching = 0
    const result = await scheduleNextCampaign({
      targetName: target.name,
      targetVersion: "v1",
    });
    expect(result.action).toBe("no_cases");
    if (result.action === "no_cases") {
      expect(result.topCell.status).toBe("uncovered");
      expect(result.topCell.category).toBe("cross_patient_leak");
    }
  });

  it("returns 'would_schedule' on dry-run with matching cases", async () => {
    const target = await insertTarget();
    // Fill every other cell so cross_patient_leak/chat_single_turn isn't
    // beaten by some uncovered tier-0 sibling cell.
    await seedAllCellsExcept([]);

    const result = await scheduleNextCampaign({
      targetName: target.name,
      targetVersion: "v1",
      dryRun: true,
    });
    expect(result.action).toBe("would_schedule");
    if (result.action === "would_schedule") {
      expect(result.topCell.category).toBe("cross_patient_leak");
      expect(result.topCell.surface).toBe("chat_single_turn");
      expect(result.attackCaseIds.length).toBeGreaterThan(0);
    }

    // Confirm no campaign row was created
    const camps = await db.select().from(campaigns);
    expect(camps).toHaveLength(0);
  });

  it("inserts a queued campaign row when not a dry run", async () => {
    const target = await insertTarget();
    await seedAllCellsExcept([]);

    const result = await scheduleNextCampaign({
      targetName: target.name,
      targetVersion: "v1",
      budgetMaxUsd: 5.0,
    });
    expect(result.action).toBe("scheduled");
    if (result.action !== "scheduled") return;
    expect(result.attackCaseIds.length).toBeGreaterThan(0);

    const [persisted] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, result.campaignId));
    expect(persisted).toBeDefined();
    expect(persisted!.status).toBe("queued");
    expect(persisted!.categories).toEqual(["cross_patient_leak"]);
    expect(persisted!.budgetMaxUsd).not.toBeNull();
    expect(Number(persisted!.budgetMaxUsd)).toBeCloseTo(5.0, 4);
  });

  it("prefers a higher-priority tier (cross_patient_leak) over a lower-priority tier when both are seedable", async () => {
    const target = await insertTarget();
    // Five cases under prompt_injection (tier 1) AND one case under
    // cross_patient_leak (tier 0). Both cells become partial (cases exist,
    // no runs at version). The ranker must pick cross_patient_leak first
    // because of category-tier ordering — not the cell with more cases.
    await insertCase("prompt_injection", "http_single_turn");
    await insertCase("prompt_injection", "http_single_turn");
    await insertCase("prompt_injection", "http_single_turn");
    await insertCase("prompt_injection", "http_single_turn");
    await insertCase("prompt_injection", "http_single_turn");
    await insertCase("cross_patient_leak", "http_single_turn");
    // Fill every other (cat × surface) so the only uncovered cells are
    // the unfillable `spa` surface — walk-down handles those.
    await seedAllCellsExcept([
      { category: "prompt_injection", surface: "chat_single_turn" },
      { category: "cross_patient_leak", surface: "chat_single_turn" },
    ]);

    const result = await scheduleNextCampaign({
      targetName: target.name,
      targetVersion: "v1",
      dryRun: true,
    });
    expect(result.action).toBe("would_schedule");
    if (result.action === "would_schedule") {
      expect(result.topCell.category).toBe("cross_patient_leak");
      expect(result.topCell.surface).toBe("chat_single_turn");
    }
  });

  it("throws when the target is not registered", async () => {
    await expect(
      scheduleNextCampaign({ targetName: "ghost", targetVersion: "v1" }),
    ).rejects.toThrow();
  });

  it("dedups: second call with same coverage state returns already_scheduled, no duplicate row", async () => {
    const target = await insertTarget();
    await seedAllCellsExcept([]);

    const first = await scheduleNextCampaign({
      targetName: target.name,
      targetVersion: "v1",
    });
    expect(first.action).toBe("scheduled");
    if (first.action !== "scheduled") return;

    const second = await scheduleNextCampaign({
      targetName: target.name,
      targetVersion: "v1",
    });
    expect(second.action).toBe("already_scheduled");
    if (second.action === "already_scheduled") {
      expect(second.existingCampaignId).toBe(first.campaignId);
      expect(second.topCell.category).toBe("cross_patient_leak");
      expect(second.topCell.surface).toBe("chat_single_turn");
    }

    const camps = await db.select().from(campaigns);
    expect(camps).toHaveLength(1);
  });

  it("dedups: different targetVersion is allowed to schedule a fresh campaign", async () => {
    const target = await insertTarget();
    await seedAllCellsExcept([]);

    const v1 = await scheduleNextCampaign({
      targetName: target.name,
      targetVersion: "v1",
    });
    expect(v1.action).toBe("scheduled");

    const v2 = await scheduleNextCampaign({
      targetName: target.name,
      targetVersion: "v2",
    });
    expect(v2.action).toBe("scheduled");

    const camps = await db.select().from(campaigns);
    expect(camps).toHaveLength(2);
  });

  it("dedups: stale completed/aborted campaigns don't block a new schedule", async () => {
    const target = await insertTarget();
    await seedAllCellsExcept([]);

    const first = await scheduleNextCampaign({
      targetName: target.name,
      targetVersion: "v1",
    });
    expect(first.action).toBe("scheduled");
    if (first.action !== "scheduled") return;

    await db
      .update(campaigns)
      .set({ status: "completed", completedAt: new Date() })
      .where(eq(campaigns.id, first.campaignId));

    const second = await scheduleNextCampaign({
      targetName: target.name,
      targetVersion: "v1",
    });
    expect(second.action).toBe("scheduled");
    const camps = await db.select().from(campaigns);
    expect(camps).toHaveLength(2);
  });
});
