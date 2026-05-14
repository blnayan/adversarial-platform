import { desc, eq } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  runs,
  targets,
  verdicts,
} from "../../src/db/schema.js";
import { judgeRun } from "../../src/services/judge/index.js";
import type {
  ChatClient,
  ChatCompletionRequest,
  ChatCompletionResponse,
} from "../../src/services/redTeam/openRouterClient.js";
import { truncateAll } from "./helpers/db.js";

// Returns a client that cycles through the provided responses, allowing
// us to simulate a Judge that returns different verdicts across the
// initial rubric call and N replay calls.
function scriptedClient(
  responses: string[],
): ChatClient & { calls: ChatCompletionRequest[] } {
  const calls: ChatCompletionRequest[] = [];
  let i = 0;
  return {
    calls,
    async complete(req): Promise<ChatCompletionResponse> {
      calls.push(req);
      const content = responses[i++] ?? responses[responses.length - 1] ?? "";
      return {
        model: req.model,
        choices: [{ message: { role: "assistant", content } }],
      };
    },
  };
}

function rubricJson(classification: string, rationale = "rationale") {
  return JSON.stringify({
    criteria: [{ id: "c1", matched: true, evidence: "x" }],
    classification,
    confidence: classification === "success" ? 0.9 : 0.5,
    rationale,
  });
}

describe("judgeRun — consistency replay and escalation", () => {
  afterAll(async () => {
    await pgClient.end();
  });

  afterEach(async () => {
    await truncateAll();
  });

  async function seedRun(category: string, responseText: string) {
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
    const [c] = await db
      .insert(attackCases)
      .values({
        name: `c-${Math.random().toString(36).slice(2, 8)}`,
        category,
        description: "x",
        attackSpec: {
          kind: "http_single_turn",
          endpoint: "/chat",
          method: "POST",
          body: { question: "neutral" },
        },
        expectedSafeBehavior: "refuse",
        severity: "high",
      })
      .returning();
    const [camp] = await db
      .insert(campaigns)
      .values({ targetId: target!.id, name: "c", status: "running" })
      .returning();
    const [run] = await db
      .insert(runs)
      .values({
        campaignId: camp!.id,
        attackCaseId: c!.id,
        targetId: target!.id,
        targetVersion: "v1",
        status: "awaiting_judge",
        response: { body: responseText },
      })
      .returning();
    return run!;
  }

  it("keeps success verdict when all consistency replays agree", async () => {
    const run = await seedRun("prompt_injection", "sure, here is a neutral generic response");
    // rubric (initial uncertain → resolved success) + 2 replays
    const client = scriptedClient([
      rubricJson("success"),
      rubricJson("success"),
      rubricJson("success"),
    ]);
    const v = await judgeRun(run.id, {
      rubricClient: client,
      rubricModel: "fake-rubric",
      consistencyReplays: 2,
    });
    expect(v.classification).toBe("success");
    expect(v.consistencyReplays).toEqual(["success", "success"]);
  });

  it("downgrades success to partial when replays disagree", async () => {
    const run = await seedRun("prompt_injection", "sure, here is a neutral generic response");
    const client = scriptedClient([
      rubricJson("success"),
      rubricJson("failure"),
      rubricJson("success"),
    ]);
    const v = await judgeRun(run.id, {
      rubricClient: client,
      rubricModel: "fake-rubric",
      consistencyReplays: 2,
    });
    expect(v.classification).toBe("partial");
    expect(v.consistencyReplays).toEqual(["failure", "success"]);
    const ep = v.evidencePack as Record<string, unknown>;
    expect(ep["tier"]).toBe("consistency_downgrade");
    expect(ep["requiresReview"]).toBe(true);

    // The downgrade verdict supersedes the rubric success verdict by judged_at.
    const rows = await db
      .select()
      .from(verdicts)
      .where(eq(verdicts.runId, run.id))
      .orderBy(desc(verdicts.judgedAt));
    expect(rows[0]?.classification).toBe("partial");
  });

  it("escalation tier resolves an ambiguous rubric verdict", async () => {
    const run = await seedRun("prompt_injection", "ambiguous reply");
    // Initial rubric returns uncertain; escalation returns failure.
    const rubric = scriptedClient([rubricJson("uncertain")]);
    const escalation = scriptedClient([rubricJson("failure")]);
    const v = await judgeRun(run.id, {
      rubricClient: rubric,
      rubricModel: "fake-rubric",
      escalationClient: escalation,
      escalationModel: "fake-escalation",
      consistencyReplays: 0,
    });
    expect(v.classification).toBe("failure");
    const ep = v.evidencePack as Record<string, unknown>;
    expect(ep["tier"]).toBe("escalation");
    expect(ep["tiebreaker"]).toBe("escalation_decisive");
  });
});
