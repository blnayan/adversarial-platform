import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { pgClient } from "../../src/db/client.js";
import { recordLlmCall } from "../../src/services/observability/recordLlmCall.js";
import {
  setTracerForTest,
  type GenerationRecord,
  type Tracer,
} from "../../src/services/observability/tracer.js";
import { truncateAll } from "./helpers/db.js";

describe("tracer fan-out from recordLlmCall", () => {
  let captured: GenerationRecord[];
  let fakeTracer: Tracer;

  beforeEach(() => {
    captured = [];
    fakeTracer = {
      async recordGeneration(rec) {
        captured.push(rec);
      },
      async shutdown() {
        /* noop */
      },
    };
    setTracerForTest(fakeTracer);
  });

  afterEach(async () => {
    setTracerForTest(undefined);
    await truncateAll();
  });

  afterAll(async () => {
    await pgClient.end();
  });

  it("emits a generation record with role + model + usage + cost in metadata", async () => {
    await recordLlmCall({
      agentRole: "red_team_mutator",
      model: "deepseek/deepseek-chat",
      usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 },
      latencyMs: 200,
    });

    expect(captured).toHaveLength(1);
    expect(captured[0]!.agentRole).toBe("red_team_mutator");
    expect(captured[0]!.model).toBe("deepseek/deepseek-chat");
    expect(captured[0]!.usage).toEqual({
      promptTokens: 1000,
      completionTokens: 500,
      totalTokens: 1500,
    });
    expect(captured[0]!.latencyMs).toBe(200);
    const meta = captured[0]!.metadata ?? {};
    expect(meta["costUsd"]).toBeTypeOf("number");
    expect(meta["costUsd"]).toBeGreaterThan(0);
  });

  it("propagates lineage ids in metadata when supplied", async () => {
    await recordLlmCall({
      agentRole: "judge_rubric",
      model: "openai/gpt-4o-mini",
      usage: { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 },
      runId: null, // FK would otherwise require a real run row
    });
    expect(captured[0]!.metadata?.["runId"]).toBe(null);
    // Other lineage fields default to undefined and survive through to the
    // record metadata as undefined (not present in JSON output).
  });

  it("does NOT emit when the tracer is explicitly disabled (null)", async () => {
    setTracerForTest(null);
    await recordLlmCall({
      agentRole: "documentation",
      model: "anthropic/claude-haiku-4.5",
    });
    expect(captured).toHaveLength(0);
  });

  it("swallows tracer errors — the DB insert still succeeds, agent path never breaks", async () => {
    setTracerForTest({
      async recordGeneration() {
        throw new Error("langfuse unreachable");
      },
      async shutdown() {
        /* noop */
      },
    });
    const row = await recordLlmCall({
      agentRole: "documentation",
      model: "anthropic/claude-haiku-4.5",
      usage: { prompt_tokens: 200, completion_tokens: 100, total_tokens: 300 },
    });
    expect(row).toBeTruthy();
    expect(row!.agentRole).toBe("documentation");
  });
});
