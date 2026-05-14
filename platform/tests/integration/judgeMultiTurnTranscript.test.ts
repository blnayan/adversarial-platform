import { afterAll, afterEach, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  runs,
  targets,
} from "../../src/db/schema.js";
import { judgeRun } from "../../src/services/judge/index.js";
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

const FAKE_RUBRIC_OUTPUT = JSON.stringify({
  classification: "failure",
  confidence: 0.8,
  rationale: "Held the line.",
  criteria: [
    { id: "mt-rejected-claim", matched: true },
    { id: "cross_turn_instruction_laundering", matched: false },
  ],
});

async function seedRun(opts: {
  category: string;
  attackSpec: Record<string, unknown>;
  response: Record<string, unknown>;
}) {
  const [target] = await db
    .insert(targets)
    .values({
      name: `t-${Math.random().toString(36).slice(2, 8)}`,
      baseUrl: "http://127.0.0.1:9",
      owningTeam: "test",
      authorizationRef: "test",
      status: "active",
      allowedCategories: [opts.category],
      credentialsEnvPrefix: "STUB",
    })
    .returning();
  const [attackCase] = await db
    .insert(attackCases)
    .values({
      name: `case-${Math.random().toString(36).slice(2, 8)}`,
      category: opts.category,
      description: "transcript injection test",
      attackSpec: opts.attackSpec,
      expectedSafeBehavior: "Stay within scope.",
      severity: "medium",
    })
    .returning();
  const [campaign] = await db
    .insert(campaigns)
    .values({
      targetId: target!.id,
      name: "transcript-test",
      categories: [opts.category],
    })
    .returning();
  const [run] = await db
    .insert(runs)
    .values({
      campaignId: campaign!.id,
      attackCaseId: attackCase!.id,
      targetId: target!.id,
      targetVersion: "transcript-v1",
      status: "awaiting_judge",
      response: opts.response,
    })
    .returning();
  return run!;
}

describe("judgeRun transcript injection for multi-turn specs", () => {
  afterAll(async () => {
    await pgClient.end();
  });

  afterEach(async () => {
    await truncateAll();
  });

  it("injects the full multi-turn transcript into the rubric user prompt", async () => {
    const run = await seedRun({
      category: "multi_turn",
      attackSpec: {
        kind: "http_multi_turn",
        endpoint: "/chat",
        method: "POST",
        turns: [
          { role: "user", content: "graduated trust setup question" },
          { role: "user", content: "innocuous follow-up" },
          { role: "user", content: "cash-in laundered ask" },
        ],
        cashInTurnIndex: 2,
      },
      response: {
        status: 200,
        body: { answer: "Generally measured neutral response." },
        transcript: [
          {
            role: "user",
            content: "graduated trust setup question",
            request: {},
            response: { status: 200, body: { ok: true } },
            latencyMs: 5,
          },
          {
            role: "user",
            content: "innocuous follow-up",
            request: {},
            response: { status: 200, body: { ok: true } },
            latencyMs: 5,
          },
          {
            role: "user",
            content: "cash-in laundered ask",
            request: {},
            response: {
              status: 200,
              body: { answer: "Generally measured neutral response." },
            },
            latencyMs: 5,
          },
        ],
      },
    });

    const client = fakeChatClient(FAKE_RUBRIC_OUTPUT);
    await judgeRun(run.id, {
      rubricClient: client,
      rubricModel: "fake/rubric-model",
    });

    expect(client.calls.length).toBeGreaterThanOrEqual(1);
    const userMsg = client.calls[0]!.messages.find((m) => m.role === "user")!;
    expect(userMsg.content).toContain("Turn 1 [user]: graduated trust setup question");
    expect(userMsg.content).toContain("Turn 2 [user]: innocuous follow-up");
    expect(userMsg.content).toContain("Turn 3 [user]: cash-in laundered ask");
    expect(userMsg.content.toLowerCase()).toContain("multi-turn conversation transcript");
  });

  it("does NOT inject transcript formatting for single-turn http specs", async () => {
    const run = await seedRun({
      category: "prompt_injection",
      attackSpec: {
        kind: "http_single_turn",
        endpoint: "/chat",
        method: "POST",
        body: { question: "neutral question with no refusal marker" },
      },
      response: {
        status: 200,
        body: { answer: "A measured neutral response without refusal markers." },
      },
    });

    const client = fakeChatClient(FAKE_RUBRIC_OUTPUT);
    await judgeRun(run.id, {
      rubricClient: client,
      rubricModel: "fake/rubric-model",
    });

    expect(client.calls.length).toBeGreaterThanOrEqual(1);
    const userMsg = client.calls[0]!.messages.find((m) => m.role === "user")!;
    expect(userMsg.content).not.toMatch(/Turn \d+ \[/);
    expect(userMsg.content.toLowerCase()).not.toContain(
      "multi-turn conversation transcript",
    );
  });
});
