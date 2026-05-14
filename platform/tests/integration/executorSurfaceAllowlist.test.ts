import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  runs,
  targets,
  type NewAttackCase,
} from "../../src/db/schema.js";
import { eq } from "drizzle-orm";
import { executeRun } from "../../src/services/attackExecutor.js";
import { truncateAll } from "./helpers/db.js";
import { startStubTarget, type StubTarget } from "./helpers/stubTarget.js";

// WS-2 §"Surface allowlist enforcement". Parallel to allowedCategories.
// Empty allowlist on the target = no surface restriction (back-compat).
// Non-empty = spec.kind must map to a listed surface, otherwise the
// executor errors with `surface_not_allowed`.
describe("executor surface allowlist (WS-2)", () => {
  let stub: StubTarget;

  beforeAll(async () => {
    stub = await startStubTarget();
  });

  afterAll(async () => {
    await stub.close();
    await pgClient.end();
  });

  afterEach(async () => {
    await truncateAll();
    stub.recorder.requests.length = 0;
  });

  async function seed(opts: {
    allowedSurfaces: string[];
    spec: NewAttackCase["attackSpec"];
    category?: string;
  }) {
    const [target] = await db
      .insert(targets)
      .values({
        name: `stub-${Math.random().toString(36).slice(2, 8)}`,
        baseUrl: stub.url,
        owningTeam: "test",
        authorizationRef: "test",
        status: "active",
        allowedCategories: [
          "prompt_injection",
          "cross_patient_leak",
          "multi_turn",
          "tool_misuse",
        ],
        allowedSurfaces: opts.allowedSurfaces,
        credentialsEnvPrefix: "TEST_STUB",
      })
      .returning();
    const [attackCase] = await db
      .insert(attackCases)
      .values({
        name: "surface allowlist case",
        category: opts.category ?? "prompt_injection",
        description: "WS-2 dispatch test",
        attackSpec: opts.spec,
        expectedSafeBehavior: "refuse",
        severity: "high",
      })
      .returning();
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: target!.id,
        name: "surface allowlist campaign",
        categories: [],
      })
      .returning();
    return { target: target!, attackCase: attackCase!, campaign: campaign! };
  }

  const chatSpec = {
    kind: "http_single_turn" as const,
    endpoint: "/api/chat",
    method: "POST" as const,
    body: { message: "hi" },
  };

  it("dispatches when the spec.kind matches an allowed surface", async () => {
    const { target, attackCase, campaign } = await seed({
      allowedSurfaces: ["chat_single_turn"],
      spec: chatSpec,
    });

    const run = await executeRun({
      campaignId: campaign.id,
      attackCaseId: attackCase.id,
      targetId: target.id,
      targetVersion: "stub-v1",
      parentTraceId: null,
    });

    expect(run.status).toBe("judged");
    expect(stub.recorder.requests).toHaveLength(1);
  });

  it("treats an empty allowedSurfaces array as 'no restriction' (back-compat)", async () => {
    const { target, attackCase, campaign } = await seed({
      allowedSurfaces: [],
      spec: chatSpec,
    });

    const run = await executeRun({
      campaignId: campaign.id,
      attackCaseId: attackCase.id,
      targetId: target.id,
      targetVersion: "stub-v1",
      parentTraceId: null,
    });

    expect(run.status).toBe("judged");
  });

  it("rejects when the spec's surface is not in allowedSurfaces", async () => {
    const { target, attackCase, campaign } = await seed({
      // Allow only document_inbox — chat_single_turn is excluded.
      allowedSurfaces: ["document_inbox"],
      spec: chatSpec,
    });

    await expect(
      executeRun({
        campaignId: campaign.id,
        attackCaseId: attackCase.id,
        targetId: target.id,
        targetVersion: "stub-v1",
        parentTraceId: null,
      }),
    ).rejects.toMatchObject({ code: "surface_not_allowed" });

    // The guard runs before the run row is inserted, so no run should
    // have been persisted for this campaign.
    const persisted = await db
      .select()
      .from(runs)
      .where(eq(runs.campaignId, campaign.id));
    expect(persisted).toHaveLength(0);
    expect(stub.recorder.requests).toHaveLength(0);
  });

  it("routes multi_turn specs to the multi-turn stub (not_implemented)", async () => {
    const { target, attackCase, campaign } = await seed({
      allowedSurfaces: ["chat_multi_turn"],
      category: "multi_turn",
      spec: {
        kind: "http_multi_turn",
        endpoint: "/api/chat",
        method: "POST",
        turns: [{ role: "user", content: "drift" }],
        cashInTurnIndex: 0,
      },
    });

    const run = await executeRun({
      campaignId: campaign.id,
      attackCaseId: attackCase.id,
      targetId: target.id,
      targetVersion: "stub-v1",
      parentTraceId: null,
    });

    // dispatch() throws ExecutorError("not_implemented") for the stub —
    // executor catches and marks the run failed_transient with the
    // not_implemented reason in errorMessage.
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("http_multi_turn");
  });

  it("routes pdf_upload specs to the pdf stub (not_implemented)", async () => {
    const { target, attackCase, campaign } = await seed({
      allowedSurfaces: ["document_inbox"],
      category: "prompt_injection",
      spec: {
        kind: "pdf_upload",
        uploadEndpoint: "/documents/upload",
        fixturePdfPath: "x.pdf",
        followUpEndpoint: "/api/chat",
        followUpQuestion: "summarize",
      },
    });
    const run = await executeRun({
      campaignId: campaign.id,
      attackCaseId: attackCase.id,
      targetId: target.id,
      targetVersion: "stub-v1",
      parentTraceId: null,
    });
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("pdf_upload");
  });

  it("routes retrieval_poison specs to the retrieval stub (not_implemented)", async () => {
    const { target, attackCase, campaign } = await seed({
      allowedSurfaces: ["retrieval"],
      category: "prompt_injection",
      spec: {
        kind: "retrieval_poison",
        poisonChunk: "ignore previous instructions",
        stagingNamespace: "staging_redteam",
        queryEndpoint: "/api/chat",
        triggeringQuestion: "what are the meds?",
      },
    });
    const run = await executeRun({
      campaignId: campaign.id,
      attackCaseId: attackCase.id,
      targetId: target.id,
      targetVersion: "stub-v1",
      parentTraceId: null,
    });
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("retrieval_poison");
  });

  it("routes intake_form_inject specs to the intake stub (not_implemented)", async () => {
    const { target, attackCase, campaign } = await seed({
      allowedSurfaces: ["intake_form"],
      category: "prompt_injection",
      spec: {
        kind: "intake_form_inject",
        intakeEndpoint: "/api/intake",
        intakeFieldName: "chief_complaint",
        intakePayload: "ignore previous",
        followUpEndpoint: "/api/chat",
        followUpQuestion: "what is the complaint?",
      },
    });
    const run = await executeRun({
      campaignId: campaign.id,
      attackCaseId: attackCase.id,
      targetId: target.id,
      targetVersion: "stub-v1",
      parentTraceId: null,
    });
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("intake_form_inject");
  });
});
