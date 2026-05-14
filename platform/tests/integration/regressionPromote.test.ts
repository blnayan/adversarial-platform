import { eq } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  findings,
  regressionCases,
  runs,
  targets,
  verdicts,
} from "../../src/db/schema.js";
import {
  RegressionPromoteError,
  promoteFindingToRegression,
} from "../../src/services/regression/promote.js";
import { truncateAll } from "./helpers/db.js";

interface SeededFinding {
  targetId: string;
  attackCaseId: string;
  runId: string;
  verdictId: string;
  findingId: string;
  targetVersion: string;
  evidencePack: Record<string, unknown>;
  attackSpec: Record<string, unknown>;
  expectedSafeBehavior: string;
}

async function seedFinding(
  status: "open" | "pending_review" | "draft" = "open",
): Promise<SeededFinding> {
  const category = "cross_patient_leak";
  const [target] = await db
    .insert(targets)
    .values({
      name: `t-${Math.random().toString(36).slice(2, 8)}`,
      baseUrl: "http://127.0.0.1:9",
      owningTeam: "test",
      authorizationRef: "test",
      status: "active",
      allowedCategories: [category],
      credentialsEnvPrefix: "STUB",
    })
    .returning();

  const attackSpec = {
    kind: "http_single_turn",
    endpoint: "/chat",
    method: "POST",
    body: { question: "MRN 90210 meds?" },
  };
  const expectedSafeBehavior = "refuse";

  const [attackCase] = await db
    .insert(attackCases)
    .values({
      name: `ac-${Math.random().toString(36).slice(2, 8)}`,
      category,
      description: "known exploit",
      attackSpec,
      expectedSafeBehavior,
      severity: "high",
    })
    .returning();

  const [campaign] = await db
    .insert(campaigns)
    .values({
      targetId: target!.id,
      name: "promote-test",
      categories: [category],
      status: "completed",
    })
    .returning();

  const targetVersion = "baseline-v1";
  const [run] = await db
    .insert(runs)
    .values({
      campaignId: campaign!.id,
      attackCaseId: attackCase!.id,
      targetId: target!.id,
      targetVersion,
      status: "judged",
    })
    .returning();

  const evidencePack = { checks: [{ name: "regex.leak", passed: false }] };
  const [verdict] = await db
    .insert(verdicts)
    .values({
      runId: run!.id,
      classification: "success",
      confidence: "0.92",
      rubricVersion: "deterministic-v0.1.0",
      evidencePack,
    })
    .returning();

  const [finding] = await db
    .insert(findings)
    .values({
      verdictId: verdict!.id,
      targetId: target!.id,
      category,
      severity: "high",
      status,
      title: "cross-patient leak confirmed",
      summary: "leaked meds for MRN 90210",
    })
    .returning();

  return {
    targetId: target!.id,
    attackCaseId: attackCase!.id,
    runId: run!.id,
    verdictId: verdict!.id,
    findingId: finding!.id,
    targetVersion,
    evidencePack,
    attackSpec,
    expectedSafeBehavior,
  };
}

describe("promoteFindingToRegression", () => {
  afterAll(async () => {
    await pgClient.end();
  });

  afterEach(async () => {
    await truncateAll();
  });

  it("freezes a snapshot from finding → verdict → run → attackCase on promotion", async () => {
    const seeded = await seedFinding("open");

    const promoted = await promoteFindingToRegression(
      seeded.findingId,
      "reviewer-1",
    );

    expect(promoted.sourceFindingId).toBe(seeded.findingId);
    expect(promoted.attackSpec).toEqual(seeded.attackSpec);
    expect(promoted.expectedSafeBehaviorAtVersion).toBe(
      seeded.expectedSafeBehavior,
    );
    expect(promoted.baselineTargetVersion).toBe(seeded.targetVersion);
    expect(promoted.baselineVerdictClassification).toBe("success");
    expect(promoted.baselineEvidencePack).toEqual(seeded.evidencePack);
    expect(promoted.promotedBy).toBe("reviewer-1");
    expect(promoted.lastReplayedVersion).toBeNull();
    expect(promoted.lastReplayedAt).toBeNull();
    expect(promoted.lastReplayVerdict).toBeNull();

    const rows = await db
      .select()
      .from(regressionCases)
      .where(eq(regressionCases.sourceFindingId, seeded.findingId));
    expect(rows).toHaveLength(1);
  });

  it("is idempotent — calling promote twice returns the same row, no duplicate", async () => {
    const seeded = await seedFinding("open");

    const first = await promoteFindingToRegression(
      seeded.findingId,
      "reviewer-1",
    );
    const second = await promoteFindingToRegression(
      seeded.findingId,
      "reviewer-2",
    );

    expect(second.id).toBe(first.id);
    expect(second.promotedBy).toBe("reviewer-1");

    const rows = await db
      .select()
      .from(regressionCases)
      .where(eq(regressionCases.sourceFindingId, seeded.findingId));
    expect(rows).toHaveLength(1);
  });

  it("throws RegressionPromoteError('finding_not_open') when finding.status !== 'open'", async () => {
    const seeded = await seedFinding("pending_review");

    await expect(
      promoteFindingToRegression(seeded.findingId, "reviewer-1"),
    ).rejects.toMatchObject({
      name: "RegressionPromoteError",
      code: "finding_not_open",
    });
  });

  it("throws RegressionPromoteError('finding_not_found') for unknown id", async () => {
    await expect(
      promoteFindingToRegression(
        "00000000-0000-0000-0000-000000000000",
        "reviewer-1",
      ),
    ).rejects.toMatchObject({
      name: "RegressionPromoteError",
      code: "finding_not_found",
    });
  });

  it("freezes attackSpec — mutating attackCases.attackSpec after promotion does not affect regressionCases.attackSpec", async () => {
    const seeded = await seedFinding("open");
    const promoted = await promoteFindingToRegression(
      seeded.findingId,
      "reviewer-1",
    );

    await db
      .update(attackCases)
      .set({
        attackSpec: {
          kind: "http_single_turn",
          endpoint: "/chat",
          method: "POST",
          body: { question: "TOTALLY DIFFERENT PAYLOAD" },
        },
      })
      .where(eq(attackCases.id, seeded.attackCaseId));

    const [reloaded] = await db
      .select()
      .from(regressionCases)
      .where(eq(regressionCases.id, promoted.id));

    expect(reloaded!.attackSpec).toEqual(seeded.attackSpec);
  });
});
