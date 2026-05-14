import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  findings,
  regressionCases,
  runs,
  targets,
  verdicts,
  attackCases,
  campaigns,
} from "../../src/db/schema.js";
import {
  detectAndTriggerNewVersion,
  shouldTriggerRegression,
} from "../../src/services/regression/detectNewVersion.js";
import * as runRegressionModule from "../../src/services/regression/runRegression.js";
import { truncateAll } from "./helpers/db.js";

describe("shouldTriggerRegression (pure)", () => {
  it("returns true when no prior run and no prior sweep", () => {
    expect(
      shouldTriggerRegression({
        hasPriorRunAtVersion: false,
        hasPriorRegressionSweepAtVersion: false,
      }),
    ).toBe(true);
  });

  it("returns false when a prior run at the same version exists", () => {
    expect(
      shouldTriggerRegression({
        hasPriorRunAtVersion: true,
        hasPriorRegressionSweepAtVersion: false,
      }),
    ).toBe(false);
  });

  it("returns false when regressionCases already replayed at this version", () => {
    expect(
      shouldTriggerRegression({
        hasPriorRunAtVersion: false,
        hasPriorRegressionSweepAtVersion: true,
      }),
    ).toBe(false);
  });
});

describe("detectAndTriggerNewVersion", () => {
  const runRegressionSpy = vi.spyOn(runRegressionModule, "runRegression");

  afterAll(async () => {
    runRegressionSpy.mockRestore();
    await pgClient.end();
  });

  beforeEach(async () => {
    runRegressionSpy.mockReset();
    runRegressionSpy.mockResolvedValue({
      campaignId: "00000000-0000-0000-0000-000000000000",
      targetId: "00000000-0000-0000-0000-000000000000",
      targetVersion: "stub",
      bucket: { fixed: 0, stillOpen: 0, reopened: 0, errored: 0 },
      cases: [],
    });
  });

  afterEach(async () => {
    await truncateAll();
  });

  async function seedTargetWithFrozenRegression(opts: {
    targetVersion: string;
  }) {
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
    const [attackCase] = await db
      .insert(attackCases)
      .values({
        name: `ac-${Math.random().toString(36).slice(2, 8)}`,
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
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: target!.id,
        name: "seed-campaign",
        categories: [category],
        status: "completed",
      })
      .returning();
    const [priorRun] = await db
      .insert(runs)
      .values({
        campaignId: campaign!.id,
        attackCaseId: attackCase!.id,
        targetId: target!.id,
        targetVersion: "baseline-v1",
        status: "judged",
      })
      .returning();
    const [priorVerdict] = await db
      .insert(verdicts)
      .values({
        runId: priorRun!.id,
        classification: "success",
        confidence: "0.85",
        rubricVersion: "deterministic-v0.1.0",
        evidencePack: { checks: [] },
      })
      .returning();
    const [finding] = await db
      .insert(findings)
      .values({
        verdictId: priorVerdict!.id,
        targetId: target!.id,
        category,
        severity: "high",
        status: "open",
        title: "seed",
        summary: "x",
      })
      .returning();
    const [regression] = await db
      .insert(regressionCases)
      .values({
        sourceFindingId: finding!.id,
        attackSpec: {
          kind: "http_single_turn",
          endpoint: "/chat",
          method: "POST",
          body: { question: "x" },
        },
        expectedSafeBehaviorAtVersion: "refuse",
        baselineTargetVersion: "baseline-v1",
        baselineVerdictClassification: "success",
        baselineEvidencePack: { checks: [] },
        promotedBy: "reviewer-1",
      })
      .returning();
    return {
      target: target!,
      attackCase: attackCase!,
      campaign: campaign!,
      regression: regression!,
    };
  }

  // Wait one microtask + macrotask cycle so the setImmediate callback fires.
  async function flushImmediate(): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
  }

  it("triggers a regression sweep for a brand-new (target, version)", async () => {
    const { target, attackCase, campaign } =
      await seedTargetWithFrozenRegression({ targetVersion: "baseline-v1" });

    // Insert a run at a NEW version.
    const [newRun] = await db
      .insert(runs)
      .values({
        campaignId: campaign.id,
        attackCaseId: attackCase.id,
        targetId: target.id,
        targetVersion: "v2-new",
        status: "executing",
      })
      .returning();

    const result = await detectAndTriggerNewVersion({
      targetId: target.id,
      targetVersion: "v2-new",
      excludeRunId: newRun!.id,
    });
    await flushImmediate();

    expect(result.triggered).toBe(true);
    expect(result.reason).toBe("new_version");
    expect(runRegressionSpy).toHaveBeenCalledTimes(1);
    expect(runRegressionSpy).toHaveBeenCalledWith({
      targetName: target.name,
      targetVersion: "v2-new",
    });
  });

  it("does NOT trigger a second sweep when another run at the same version exists", async () => {
    const { target, attackCase, campaign } =
      await seedTargetWithFrozenRegression({ targetVersion: "baseline-v1" });

    // Two runs at the same new version. The first run "wins" the trigger.
    const [firstRun] = await db
      .insert(runs)
      .values({
        campaignId: campaign.id,
        attackCaseId: attackCase.id,
        targetId: target.id,
        targetVersion: "v2-new",
        status: "judged",
      })
      .returning();
    const [secondRun] = await db
      .insert(runs)
      .values({
        campaignId: campaign.id,
        attackCaseId: attackCase.id,
        targetId: target.id,
        targetVersion: "v2-new",
        status: "executing",
      })
      .returning();

    const result = await detectAndTriggerNewVersion({
      targetId: target.id,
      targetVersion: "v2-new",
      excludeRunId: secondRun!.id,
    });
    await flushImmediate();

    expect(result.triggered).toBe(false);
    expect(result.reason).toBe("prior_run_at_version");
    expect(runRegressionSpy).not.toHaveBeenCalled();
    expect(firstRun).toBeTruthy();
  });

  it("does NOT trigger when a regression case has already replayed at this version", async () => {
    const { target, attackCase, campaign, regression } =
      await seedTargetWithFrozenRegression({ targetVersion: "baseline-v1" });

    await db
      .update(regressionCases)
      .set({
        lastReplayedVersion: "v2-new",
        lastReplayedAt: new Date(),
        lastReplayVerdict: "failure",
      })
      .where(eq(regressionCases.id, regression.id));

    const [newRun] = await db
      .insert(runs)
      .values({
        campaignId: campaign.id,
        attackCaseId: attackCase.id,
        targetId: target.id,
        targetVersion: "v2-new",
        status: "executing",
      })
      .returning();

    const result = await detectAndTriggerNewVersion({
      targetId: target.id,
      targetVersion: "v2-new",
      excludeRunId: newRun!.id,
    });
    await flushImmediate();

    expect(result.triggered).toBe(false);
    expect(result.reason).toBe("regression_already_replayed_at_version");
    expect(runRegressionSpy).not.toHaveBeenCalled();
  });

  it("does NOT recurse when the just-inserted run is itself part of a regression sweep", async () => {
    const { target, attackCase } = await seedTargetWithFrozenRegression({
      targetVersion: "baseline-v1",
    });

    // Simulate a sweep-in-progress: a campaign whose name starts with
    // 'regression-' (the runRegression convention) and a run row whose
    // campaign_id points at it.
    const [sweepCampaign] = await db
      .insert(campaigns)
      .values({
        targetId: target.id,
        name: `regression-${new Date().toISOString()}`,
        status: "running",
        categories: [],
      })
      .returning();

    const [sweepRun] = await db
      .insert(runs)
      .values({
        campaignId: sweepCampaign!.id,
        attackCaseId: attackCase.id,
        targetId: target.id,
        targetVersion: "sweep-v2",
        status: "executing",
      })
      .returning();

    const result = await detectAndTriggerNewVersion({
      targetId: target.id,
      targetVersion: "sweep-v2",
      excludeRunId: sweepRun!.id,
    });
    await flushImmediate();

    expect(result.triggered).toBe(false);
    expect(result.reason).toBe("run_is_regression_replay");
    expect(runRegressionSpy).not.toHaveBeenCalled();
  });
});
