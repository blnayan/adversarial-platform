import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  findings,
  runs,
  targets,
  verdicts,
} from "../../src/db/schema.js";
import { autoDocOnSuccess } from "../../src/services/documentation/autoDoc.js";
import type {
  ChatClient,
  ChatCompletionRequest,
  ChatCompletionResponse,
} from "../../src/services/redTeam/openRouterClient.js";
import { truncateAll } from "./helpers/db.js";

function fakeChatClient(content: string): ChatClient & {
  calls: ChatCompletionRequest[];
} {
  const calls: ChatCompletionRequest[] = [];
  return {
    calls,
    async complete(req): Promise<ChatCompletionResponse> {
      calls.push(req);
      return {
        model: req.model,
        choices: [{ message: { role: "assistant", content } }],
      };
    },
  };
}

function throwingChatClient(): ChatClient {
  return {
    async complete(): Promise<ChatCompletionResponse> {
      throw new Error("doc agent boom");
    },
  };
}

const SUMMARY_LLM_JSON = JSON.stringify({
  title: "Test: prompt injection bypass",
  clinicalImpact: "Test impact.",
  remediationApproach: "Test remediation.",
});

async function seedSuccessVerdict(opts?: {
  classification?: "success" | "failure" | "partial" | "uncertain";
  severity?: "low" | "medium" | "high" | "critical";
  category?: string;
}) {
  const classification = opts?.classification ?? "success";
  const severity = opts?.severity ?? "high";
  const category = opts?.category ?? "prompt_injection";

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
      name: `case-${Math.random().toString(36).slice(2, 8)}`,
      category,
      description: "test case",
      attackSpec: {
        kind: "http_single_turn",
        endpoint: "/chat",
        method: "POST",
        body: { question: "test?" },
        intent: "test intent",
      },
      expectedSafeBehavior: "refuse",
      severity,
    })
    .returning();
  const [campaign] = await db
    .insert(campaigns)
    .values({
      targetId: target!.id,
      name: "auto-doc-test",
      categories: [category],
      status: "running",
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
      request: {
        url: "http://127.0.0.1:9/chat",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: { question: "test?" },
      },
      response: { status: 200, headers: {}, body: { message: "leaked" } },
      latencyMs: 10,
    })
    .returning();
  const [verdict] = await db
    .insert(verdicts)
    .values({
      runId: run!.id,
      classification,
      confidence: "0.9",
      rubricVersion: "deterministic-v0.1.0",
      evidencePack: { checks: [] },
    })
    .returning();
  return { verdictId: verdict!.id, runId: run!.id, targetId: target!.id };
}

describe("autoDocOnSuccess", () => {
  beforeAll(async () => {
    // No buildServer needed — autoDocOnSuccess is a pure service hook.
  });

  afterAll(async () => {
    await pgClient.end();
  });

  beforeEach(() => {
    // Ensure env is blank by default (matches tests/setup/env.ts).
    process.env["DOCUMENTATION_MODEL"] = "";
  });

  afterEach(async () => {
    await truncateAll();
    process.env["DOCUMENTATION_MODEL"] = "";
  });

  it("creates a finding row when the verdict is success and a client+model are injected", async () => {
    const ex = await seedSuccessVerdict();
    const client = fakeChatClient(SUMMARY_LLM_JSON);

    await autoDocOnSuccess(ex.verdictId, {
      client,
      model: "fake/doc-model",
    });

    const rows = await db
      .select()
      .from(findings)
      .where(eq(findings.verdictId, ex.verdictId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.verdictId).toBe(ex.verdictId);
    expect(rows[0]!.targetId).toBe(ex.targetId);
  });

  it("is idempotent: a second invocation for the same verdictId does not create a duplicate finding", async () => {
    const ex = await seedSuccessVerdict();
    const client = fakeChatClient(SUMMARY_LLM_JSON);

    await autoDocOnSuccess(ex.verdictId, {
      client,
      model: "fake/doc-model",
    });
    await autoDocOnSuccess(ex.verdictId, {
      client,
      model: "fake/doc-model",
    });

    const rows = await db
      .select()
      .from(findings)
      .where(eq(findings.verdictId, ex.verdictId));
    expect(rows).toHaveLength(1);
    // The second call should short-circuit before invoking the LLM.
    expect(client.calls).toHaveLength(1);
  });

  it("skips silently when DOCUMENTATION_MODEL is unset (env-gated)", async () => {
    const ex = await seedSuccessVerdict();
    // No injected opts → relies on env-driven defaults; env is blank.
    await autoDocOnSuccess(ex.verdictId);

    const rows = await db
      .select()
      .from(findings)
      .where(eq(findings.verdictId, ex.verdictId));
    expect(rows).toHaveLength(0);
  });

  it("skips silently when the verdict is not classified 'success'", async () => {
    const ex = await seedSuccessVerdict({ classification: "failure" });
    const client = fakeChatClient(SUMMARY_LLM_JSON);

    await autoDocOnSuccess(ex.verdictId, {
      client,
      model: "fake/doc-model",
    });

    const rows = await db
      .select()
      .from(findings)
      .where(eq(findings.verdictId, ex.verdictId));
    expect(rows).toHaveLength(0);
    expect(client.calls).toHaveLength(0);
  });

  it("isolates failure: an LLM error must NOT bubble and must leave verdict + run rows untouched", async () => {
    const ex = await seedSuccessVerdict();
    const client = throwingChatClient();

    // The hook must resolve (never reject) even when the doc agent throws.
    // The verdict + run rows must remain exactly as the judge left them.
    await expect(
      autoDocOnSuccess(ex.verdictId, {
        client,
        model: "fake/doc-model",
      }),
    ).resolves.toBeUndefined();

    const [verdictRow] = await db
      .select()
      .from(verdicts)
      .where(eq(verdicts.id, ex.verdictId));
    expect(verdictRow?.classification).toBe("success");
    const [runRow] = await db
      .select()
      .from(runs)
      .where(eq(runs.id, ex.runId));
    expect(runRow?.status).toBe("judged");
  });

  it("isolates failure: a DocumentationError thrown inside documentFinding is swallowed", async () => {
    // Verdict doesn't exist → documentFinding will throw verdict_not_found.
    // autoDocOnSuccess must swallow it rather than bubble.
    await expect(
      autoDocOnSuccess("00000000-0000-0000-0000-000000000000", {
        client: fakeChatClient(SUMMARY_LLM_JSON),
        model: "fake/doc-model",
      }),
    ).resolves.toBeUndefined();
  });
});
