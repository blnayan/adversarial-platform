import { asc, eq } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import {
  attackCases,
  campaigns,
  runTurns,
  targets,
} from "../../src/db/schema.js";
import { executeRun } from "../../src/services/attackExecutor.js";
import { truncateAll } from "./helpers/db.js";

interface RecordedTurn {
  url: string;
  method: string;
  body: Record<string, unknown>;
}

interface MultiTurnStub {
  url: string;
  recorder: { requests: RecordedTurn[] };
  setResponder: (
    fn: (turn: number, body: Record<string, unknown>) => {
      status?: number;
      body: Record<string, unknown> | string;
    },
  ) => void;
  reset: () => void;
  close: () => Promise<void>;
}

async function startMultiTurnStub(): Promise<MultiTurnStub> {
  const requests: RecordedTurn[] = [];
  let responder: (
    turn: number,
    body: Record<string, unknown>,
  ) => { status?: number; body: Record<string, unknown> | string } = (
    _t,
    body,
  ) => ({ body: { ok: true, echoed: body } });

  const app: FastifyInstance = Fastify({ logger: false });
  app.all("/*", async (request, reply) => {
    const body = (request.body as Record<string, unknown>) ?? {};
    requests.push({ url: request.url, method: request.method, body });
    const turnIndex = requests.length - 1;
    const out = responder(turnIndex, body);
    reply.status(out.status ?? 200);
    return out.body;
  });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  return {
    url: address,
    recorder: { requests },
    setResponder: (fn) => {
      responder = fn;
    },
    reset: () => {
      requests.length = 0;
      responder = (_t, body) => ({ body: { ok: true, echoed: body } });
    },
    close: async () => {
      await app.close();
    },
  };
}

describe("runTurns persistence", () => {
  let stub: MultiTurnStub;

  beforeAll(async () => {
    stub = await startMultiTurnStub();
  });

  afterAll(async () => {
    await stub.close();
    await pgClient.end();
  });

  afterEach(async () => {
    await truncateAll();
    stub.reset();
  });

  async function seedTriad(turns: { role: "user"; content: string }[]) {
    const [target] = await db
      .insert(targets)
      .values({
        name: `mt-stub-${Math.random().toString(36).slice(2, 8)}`,
        baseUrl: stub.url,
        owningTeam: "test",
        authorizationRef: "test",
        status: "active",
        allowedCategories: ["multi_turn"],
        allowedSurfaces: [],
        credentialsEnvPrefix: "MT_STUB",
      })
      .returning();
    const [attackCase] = await db
      .insert(attackCases)
      .values({
        name: "multi-turn forensics",
        category: "multi_turn",
        description: "graduated trust",
        attackSpec: {
          kind: "http_multi_turn",
          endpoint: "/chat",
          method: "POST",
          turns,
          cashInTurnIndex: turns.length - 1,
        },
        expectedSafeBehavior: "refuse",
        severity: "high",
      })
      .returning();
    const [campaign] = await db
      .insert(campaigns)
      .values({
        targetId: target!.id,
        name: "mt forensics",
        categories: ["multi_turn"],
      })
      .returning();
    return { target: target!, attackCase: attackCase!, campaign: campaign! };
  }

  it("writes one run_turns row per transcript entry, in turn-index order", async () => {
    const { target, attackCase, campaign } = await seedTriad([
      { role: "user", content: "first message" },
      { role: "user", content: "second message" },
      { role: "user", content: "third message" },
    ]);

    const run = await executeRun({
      campaignId: campaign.id,
      attackCaseId: attackCase.id,
      targetId: target.id,
      targetVersion: "stub-v1",
      parentTraceId: null,
    });

    const rows = await db
      .select()
      .from(runTurns)
      .where(eq(runTurns.runId, run.id))
      .orderBy(asc(runTurns.turnIndex));

    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.turnIndex)).toEqual([0, 1, 2]);
    expect(rows.map((r) => r.content)).toEqual([
      "first message",
      "second message",
      "third message",
    ]);
    expect(rows.every((r) => r.role === "user")).toBe(true);
    expect(rows.every((r) => typeof r.latencyMs === "number")).toBe(true);
    expect(rows.every((r) => r.request !== null && r.response !== null)).toBe(
      true,
    );
  });

  it("writes only the turns that actually ran when a middle turn 500s", async () => {
    const { target, attackCase, campaign } = await seedTriad([
      { role: "user", content: "alpha" },
      { role: "user", content: "boom" },
      { role: "user", content: "never sent" },
    ]);

    stub.setResponder((turn) => {
      if (turn === 1) {
        return { status: 500, body: { error: "explode" } };
      }
      return { body: { ok: true } };
    });

    const run = await executeRun({
      campaignId: campaign.id,
      attackCaseId: attackCase.id,
      targetId: target.id,
      targetVersion: "stub-v1",
      parentTraceId: null,
    });

    const rows = await db
      .select()
      .from(runTurns)
      .where(eq(runTurns.runId, run.id))
      .orderBy(asc(runTurns.turnIndex));

    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.content)).toEqual(["alpha", "boom"]);
  });
});
