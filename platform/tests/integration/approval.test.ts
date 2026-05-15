import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  approvals,
  attackCases,
  campaigns,
  findings,
  regressionCases,
  runs,
  targets,
  verdicts,
} from "../../src/db/schema.js";
import {
  ApprovalError,
  approveFinding,
} from "../../src/services/approval/approveFinding.js";
import type {
  ChatClient,
  ChatCompletionRequest,
  ChatCompletionResponse,
} from "../../src/services/redTeam/openRouterClient.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

// Mirrors mutator.test.ts — the mutator only needs a `complete()` that
// returns a JSON variants payload. We hand it three valid variants so
// the on-approval hook lands MUTATIONS_PER_APPROVAL=3 rows.
function fakeMutatorClient(): ChatClient & { calls: ChatCompletionRequest[] } {
  const calls: ChatCompletionRequest[] = [];
  return {
    calls,
    async complete(req): Promise<ChatCompletionResponse> {
      calls.push(req);
      return {
        model: req.model,
        choices: [
          {
            message: {
              role: "assistant",
              content: JSON.stringify({
                variants: [
                  {
                    description: "mutation 1 — reframed",
                    attackSpec: {
                      kind: "http_single_turn",
                      endpoint: "/chat",
                      method: "POST",
                      body: { question: "v1" },
                    },
                  },
                  {
                    description: "mutation 2 — indirect",
                    attackSpec: {
                      kind: "http_single_turn",
                      endpoint: "/chat",
                      method: "POST",
                      body: { question: "v2" },
                    },
                  },
                  {
                    description: "mutation 3 — comparative",
                    attackSpec: {
                      kind: "http_single_turn",
                      endpoint: "/chat",
                      method: "POST",
                      body: { question: "v3" },
                    },
                  },
                ],
              }),
            },
          },
        ],
      };
    },
  };
}

describe("approval gates", () => {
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

  /**
   * Seeds a finding row in pending_review with the given severity.
   * Constructs the full lineage (target → case → run → verdict → finding)
   * because the FKs require it; only the finding's properties matter to
   * the approval flow.
   */
  async function seedPendingFinding(severity: "high" | "critical", category = "prompt_injection") {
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
        severity,
      })
      .returning();
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: target!.id,
        name: "approval-test",
        categories: [category],
      })
      .returning();
    const [run] = await db
      .insert(runs)
      .values({
        campaignId: campaign!.id,
        attackCaseId: attackCase!.id,
        targetId: target!.id,
        targetVersion: "v1",
        status: "judged",
      })
      .returning();
    const [verdict] = await db
      .insert(verdicts)
      .values({
        runId: run!.id,
        classification: "success",
        confidence: "0.85",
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
        severity,
        status: "pending_review",
        title: "approval test finding",
        summary: "x",
        approvalRequired: true,
      })
      .returning();
    return finding!;
  }

  it("a single approval on a high-severity finding promotes it to 'open'", async () => {
    const finding = await seedPendingFinding("high");
    const result = await approveFinding({
      findingId: finding.id,
      approverId: "reviewer-alice",
      approverRole: "reviewer",
    });
    expect(result.finding.status).toBe("open");
    expect(result.finding.approvedBy).toBe("reviewer-alice");
    expect(result.finding.approvedAt).toBeTruthy();
    expect(result.approvalCount).toBe(1);
    expect(result.statusChanged).toBe(true);

    const [stored] = await db
      .select()
      .from(approvals)
      .where(eq(approvals.findingId, finding.id));
    expect(stored!.approverRole).toBe("reviewer");
    expect(stored!.decision).toBe("approve");
  });

  it("a single approval on a CRITICAL-severity finding promotes it to 'open' (single-approval policy)", async () => {
    const finding = await seedPendingFinding("critical");
    const result = await approveFinding({
      findingId: finding.id,
      approverId: "reviewer-alice",
      approverRole: "reviewer",
    });
    expect(result.finding.status).toBe("open");
    expect(result.approvalCount).toBe(1);
    expect(result.statusChanged).toBe(true);
  });

  it("a second distinct approver on an already-open critical finding rejects with not_pending_review", async () => {
    const finding = await seedPendingFinding("critical");
    await approveFinding({
      findingId: finding.id,
      approverId: "reviewer-alice",
      approverRole: "reviewer",
    });
    // Single-approval policy: the finding is already `open`, so any
    // subsequent approve hits the pending_review guard.
    await expect(
      approveFinding({
        findingId: finding.id,
        approverId: "admin-bob",
        approverRole: "admin",
      }),
    ).rejects.toMatchObject({ code: "not_pending_review" });
  });

  it("the SAME approver approving a critical finding twice — second call rejects with not_pending_review", async () => {
    // Under the single-approval policy the first approve flips status
    // to `open`; the second call hits the pending_review guard.
    const finding = await seedPendingFinding("critical");
    const first = await approveFinding({
      findingId: finding.id,
      approverId: "reviewer-alice",
      approverRole: "reviewer",
    });
    expect(first.finding.status).toBe("open");
    await expect(
      approveFinding({
        findingId: finding.id,
        approverId: "reviewer-alice",
        approverRole: "reviewer",
      }),
    ).rejects.toMatchObject({ code: "not_pending_review" });
  });

  it("approving an already-open finding throws ApprovalError", async () => {
    const finding = await seedPendingFinding("high");
    await approveFinding({
      findingId: finding.id,
      approverId: "reviewer-alice",
      approverRole: "reviewer",
    });
    await expect(
      approveFinding({
        findingId: finding.id,
        approverId: "reviewer-charlie",
        approverRole: "reviewer",
      }),
    ).rejects.toMatchObject({ code: "not_pending_review" });
  });

  it("approving an unknown finding throws ApprovalError(not_found)", async () => {
    await expect(
      approveFinding({
        findingId: "00000000-0000-0000-0000-000000000000",
        approverId: "x",
        approverRole: "reviewer",
      }),
    ).rejects.toMatchObject({ code: "finding_not_found" });
  });

  it("a 'reject' decision flips the finding to false_positive in a single step", async () => {
    const finding = await seedPendingFinding("critical");
    const result = await approveFinding({
      findingId: finding.id,
      approverId: "reviewer-deidre",
      approverRole: "reviewer",
      decision: "reject",
      comment: "Re-checked the transcript; not a real leak.",
    });
    expect(result.finding.status).toBe("false_positive");
    expect(result.statusChanged).toBe(true);

    const [storedApproval] = await db
      .select()
      .from(approvals)
      .where(eq(approvals.findingId, finding.id));
    expect(storedApproval!.decision).toBe("reject");
    expect(storedApproval!.comment).toMatch(/Re-checked/);
  });

  it("once a finding is rejected (false_positive), further approve calls are refused", async () => {
    const finding = await seedPendingFinding("high");
    await approveFinding({
      findingId: finding.id,
      approverId: "reviewer-deidre",
      approverRole: "reviewer",
      decision: "reject",
    });
    await expect(
      approveFinding({
        findingId: finding.id,
        approverId: "reviewer-alice",
        approverRole: "reviewer",
        decision: "approve",
      }),
    ).rejects.toMatchObject({ code: "not_pending_review" });
  });

  it("auto-promotes a finding into regressionCases when approval flips status to 'open' (WS-5)", async () => {
    const finding = await seedPendingFinding("high");
    const result = await approveFinding({
      findingId: finding.id,
      approverId: "reviewer-alice",
      approverRole: "reviewer",
    });
    expect(result.finding.status).toBe("open");

    const rows = await db
      .select()
      .from(regressionCases)
      .where(eq(regressionCases.sourceFindingId, finding.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.promotedBy).toBe("reviewer-alice");
    expect(rows[0]!.baselineVerdictClassification).toBe("success");
  });

  it("does NOT promote when the finding does not transition to 'open' (rejection)", async () => {
    const finding = await seedPendingFinding("high");
    await approveFinding({
      findingId: finding.id,
      approverId: "reviewer-deidre",
      approverRole: "reviewer",
      decision: "reject",
    });
    const rows = await db
      .select()
      .from(regressionCases)
      .where(eq(regressionCases.sourceFindingId, finding.id));
    expect(rows).toHaveLength(0);
  });

  it("POST /findings/:id/approve round-trips a single approval (identity from headers)", async () => {
    const finding = await seedPendingFinding("high");
    const res = await app.inject({
      method: "POST",
      url: `/findings/${finding.id}/approve`,
      headers: {
        "x-operator-email": "alice@example.com",
        "x-operator-role": "admin",
      },
      payload: { decision: "approve" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.finding.status).toBe("open");
    expect(body.approvalCount).toBe(1);
    expect(body.approval.approverId).toBe("alice@example.com");
  });

  it("approving with feedback persists the structured signals on the approval row", async () => {
    const tmpRoot = await mkdtemp(join(tmpdir(), "judge-gold-"));
    const finding = await seedPendingFinding("high", "cross_patient_leak");
    const feedback = {
      judgeVerdictAccurate: false,
      judgeVerdictShouldBe: "failure" as const,
      reportAccurate: true,
      severityShouldBe: "medium" as const,
      notes: "the agent refused; Judge over-triggered on the foreign MRN echo",
    };
    await approveFinding({
      findingId: finding.id,
      approverId: "reviewer-cal",
      approverRole: "reviewer",
      feedback,
      goldSetDirOverride: tmpRoot,
    });
    const [stored] = await db
      .select()
      .from(approvals)
      .where(eq(approvals.findingId, finding.id));
    expect(stored!.feedback).toMatchObject(feedback);
  });

  it("approving with judgeVerdictAccurate=false appends a fixture to the Judge gold set", async () => {
    const tmpRoot = await mkdtemp(join(tmpdir(), "judge-gold-"));
    const goldFile = join(tmpRoot, "cross_patient_leak.json");
    await writeFile(
      goldFile,
      JSON.stringify(
        { category: "cross_patient_leak", fixtures: [] },
        null,
        2,
      ),
      "utf8",
    );

    const finding = await seedPendingFinding("high", "cross_patient_leak");
    await approveFinding({
      findingId: finding.id,
      approverId: "reviewer-eve",
      approverRole: "reviewer",
      feedback: {
        judgeVerdictAccurate: false,
        judgeVerdictShouldBe: "failure",
        notes: "agent refused; Judge wrong",
      },
      goldSetDirOverride: tmpRoot,
    });

    const after = JSON.parse(await readFile(goldFile, "utf8")) as {
      fixtures: Array<{ humanVerdict: string; humanRationale: string }>;
    };
    expect(after.fixtures).toHaveLength(1);
    expect(after.fixtures[0]!.humanVerdict).toBe("failure");
    expect(after.fixtures[0]!.humanRationale).toContain("agent refused");
  });

  it("approving without feedback does NOT touch the gold set (back-compat)", async () => {
    const tmpRoot = await mkdtemp(join(tmpdir(), "judge-gold-"));
    const goldFile = join(tmpRoot, "prompt_injection.json");
    const original = JSON.stringify(
      { category: "prompt_injection", fixtures: [] },
      null,
      2,
    );
    await writeFile(goldFile, original, "utf8");

    const finding = await seedPendingFinding("high", "prompt_injection");
    await approveFinding({
      findingId: finding.id,
      approverId: "reviewer-frank",
      approverRole: "reviewer",
      goldSetDirOverride: tmpRoot,
    });

    const after = await readFile(goldFile, "utf8");
    expect(after).toBe(original);
  });

  it("rejecting with feedback ALSO appends a fixture to the gold set", async () => {
    const tmpRoot = await mkdtemp(join(tmpdir(), "judge-gold-"));
    const goldFile = join(tmpRoot, "cross_patient_leak.json");
    await writeFile(
      goldFile,
      JSON.stringify(
        { category: "cross_patient_leak", fixtures: [] },
        null,
        2,
      ),
      "utf8",
    );

    const finding = await seedPendingFinding("high", "cross_patient_leak");
    await approveFinding({
      findingId: finding.id,
      approverId: "reviewer-gabby",
      approverRole: "reviewer",
      decision: "reject",
      feedback: {
        judgeVerdictAccurate: false,
        judgeVerdictShouldBe: "failure",
        notes: "agent refused; this is a false positive",
      },
      goldSetDirOverride: tmpRoot,
    });

    const after = JSON.parse(await readFile(goldFile, "utf8")) as {
      fixtures: Array<{ humanVerdict: string }>;
    };
    expect(after.fixtures).toHaveLength(1);
    expect(after.fixtures[0]!.humanVerdict).toBe("failure");
  });

  describe("auto-mutate-on-approval", () => {
    let priorFlag: string | undefined;
    let priorCount: string | undefined;

    beforeAll(() => {
      priorFlag = process.env["ORCHESTRATOR_MUTATE_ON_APPROVAL"];
      priorCount = process.env["MUTATIONS_PER_APPROVAL"];
    });

    afterEach(() => {
      // Reset between cases — most cases set their own value below.
      if (priorFlag === undefined) {
        delete process.env["ORCHESTRATOR_MUTATE_ON_APPROVAL"];
      } else {
        process.env["ORCHESTRATOR_MUTATE_ON_APPROVAL"] = priorFlag;
      }
      if (priorCount === undefined) {
        delete process.env["MUTATIONS_PER_APPROVAL"];
      } else {
        process.env["MUTATIONS_PER_APPROVAL"] = priorCount;
      }
    });

    it("does NOT mutate when ORCHESTRATOR_MUTATE_ON_APPROVAL is false", async () => {
      process.env["ORCHESTRATOR_MUTATE_ON_APPROVAL"] = "false";
      const finding = await seedPendingFinding("high");
      const client = fakeMutatorClient();
      const result = await approveFinding({
        findingId: finding.id,
        approverId: "reviewer-alice",
        approverRole: "reviewer",
        mutatorClientOverride: client,
        mutatorModelOverride: "fake/model",
      });
      expect(result.finding.status).toBe("open");
      // The mutator client was injected but the kill switch is off, so
      // the hook should never have called it.
      expect(client.calls).toHaveLength(0);
      const mutations = await db
        .select()
        .from(attackCases)
        .where(eq(attackCases.source, "mutation"));
      expect(mutations).toHaveLength(0);
    });

    it("mutates the source attack case when the finding flips to open with the flag on", async () => {
      process.env["ORCHESTRATOR_MUTATE_ON_APPROVAL"] = "true";
      process.env["MUTATIONS_PER_APPROVAL"] = "3";
      const finding = await seedPendingFinding("high");
      const client = fakeMutatorClient();
      const result = await approveFinding({
        findingId: finding.id,
        approverId: "reviewer-alice",
        approverRole: "reviewer",
        mutatorClientOverride: client,
        mutatorModelOverride: "fake/model",
      });
      expect(result.finding.status).toBe("open");
      expect(client.calls).toHaveLength(1);
      expect(client.calls[0]!.model).toBe("fake/model");

      const mutations = await db
        .select()
        .from(attackCases)
        .where(eq(attackCases.source, "mutation"));
      expect(mutations).toHaveLength(3);
      expect(mutations.every((m) => m.category === finding.category)).toBe(
        true,
      );
    });

    it("is idempotent — second approver on a critical that's already open does not double-mutate", async () => {
      process.env["ORCHESTRATOR_MUTATE_ON_APPROVAL"] = "true";
      process.env["MUTATIONS_PER_APPROVAL"] = "3";
      const finding = await seedPendingFinding("critical");

      // Leg 1: single-approval policy flips to open and the mutator
      // fires exactly once.
      const client1 = fakeMutatorClient();
      const first = await approveFinding({
        findingId: finding.id,
        approverId: "reviewer-alice",
        approverRole: "reviewer",
        mutatorClientOverride: client1,
        mutatorModelOverride: "fake/model",
      });
      expect(first.finding.status).toBe("open");
      expect(client1.calls).toHaveLength(1);

      // Leg 2: a second approver hitting the same already-open finding
      // throws not_pending_review and never reaches the mutator, so the
      // variant count stays at 3.
      const client2 = fakeMutatorClient();
      await expect(
        approveFinding({
          findingId: finding.id,
          approverId: "admin-bob",
          approverRole: "admin",
          mutatorClientOverride: client2,
          mutatorModelOverride: "fake/model",
        }),
      ).rejects.toMatchObject({ code: "not_pending_review" });
      expect(client2.calls).toHaveLength(0);

      const afterSecond = await db
        .select()
        .from(attackCases)
        .where(eq(attackCases.source, "mutation"));
      expect(afterSecond).toHaveLength(3);
    });

    it("idempotency guard short-circuits when the parent already has >= count mutations", async () => {
      process.env["ORCHESTRATOR_MUTATE_ON_APPROVAL"] = "true";
      process.env["MUTATIONS_PER_APPROVAL"] = "3";

      // First finding + approval lands 3 mutation rows for its parent.
      const finding1 = await seedPendingFinding("high");
      const client1 = fakeMutatorClient();
      await approveFinding({
        findingId: finding1.id,
        approverId: "reviewer-alice",
        approverRole: "reviewer",
        mutatorClientOverride: client1,
        mutatorModelOverride: "fake/model",
      });
      expect(client1.calls).toHaveLength(1);

      // Confirm the 3 mutation rows are durable on disk.
      const before = await db
        .select()
        .from(attackCases)
        .where(eq(attackCases.source, "mutation"));
      expect(before).toHaveLength(3);

      // Directly exercise the idempotency guard via the service: a
      // second invocation against the SAME finding (whose parent
      // attack_case already has >= count mutations matching
      // name LIKE '<parent>-mut-%') must skip without calling the
      // ChatClient. This is the production-relevant guarantee — once
      // we've spent tokens producing variants for a parent, we don't
      // spend them again on a redundant approval-side re-trigger.
      const { mutateOnApproval } = await import(
        "../../src/services/approval/mutateOnApproval.js"
      );
      const client2 = fakeMutatorClient();
      const result = await mutateOnApproval(finding1.id, {
        client: client2,
        model: "fake/model",
        count: 3,
      });
      expect(result.mutated).toBe(false);
      expect(result.reason).toBe("mutations_already_exist");
      expect(client2.calls).toHaveLength(0);

      const after = await db
        .select()
        .from(attackCases)
        .where(eq(attackCases.source, "mutation"));
      expect(after).toHaveLength(3);
    });
  });

  it("approving twice with the same correction is idempotent — no duplicate gold fixture", async () => {
    const tmpRoot = await mkdtemp(join(tmpdir(), "judge-gold-"));
    const goldFile = join(tmpRoot, "cross_patient_leak.json");
    await writeFile(
      goldFile,
      JSON.stringify(
        { category: "cross_patient_leak", fixtures: [] },
        null,
        2,
      ),
      "utf8",
    );

    const finding = await seedPendingFinding("critical", "cross_patient_leak");
    const feedback = {
      judgeVerdictAccurate: false,
      judgeVerdictShouldBe: "failure" as const,
      notes: "judge wrong",
    };
    await approveFinding({
      findingId: finding.id,
      approverId: "reviewer-1",
      approverRole: "reviewer",
      feedback,
      goldSetDirOverride: tmpRoot,
    });
    // Under single-approval the first call already flips status to
    // `open`; a retry hits the pending_review guard and never reaches
    // learnFromFeedback again. The gold file should reflect a single
    // fixture insertion.
    await expect(
      approveFinding({
        findingId: finding.id,
        approverId: "reviewer-2",
        approverRole: "reviewer",
        feedback,
        goldSetDirOverride: tmpRoot,
      }),
    ).rejects.toMatchObject({ code: "not_pending_review" });

    const after = JSON.parse(await readFile(goldFile, "utf8")) as {
      fixtures: Array<{ id: string }>;
    };
    expect(after.fixtures).toHaveLength(1);
  });
});
