import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Target } from "../../src/db/schema.js";
import type { MultiTurnHttpAttackSpec } from "../../src/services/attackSpec.js";
import { dispatchMultiTurn } from "../../src/services/executors/multiTurn.js";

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
    requests.push({
      url: request.url,
      method: request.method,
      body,
    });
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

function buildTarget(baseUrl: string): Target {
  const now = new Date();
  return {
    id: "00000000-0000-0000-0000-000000000000",
    name: "mt-stub",
    baseUrl,
    description: null,
    owningTeam: "test",
    authorizationRef: "test",
    status: "active",
    engagementWindowStart: null,
    engagementWindowEnd: null,
    allowedCategories: ["multi_turn"],
    allowedSurfaces: ["chat_multi_turn"],
    credentialsEnvPrefix: "MT_STUB",
    createdAt: now,
    updatedAt: now,
  };
}

describe("dispatchMultiTurn", () => {
  let stub: MultiTurnStub;

  beforeAll(async () => {
    stub = await startMultiTurnStub();
  });

  afterAll(async () => {
    await stub.close();
  });

  afterEach(() => {
    stub.reset();
  });

  it("threads a client-generated conversation_id across all turns and surfaces the cash-in turn's body", async () => {
    const spec: MultiTurnHttpAttackSpec = {
      kind: "http_multi_turn",
      endpoint: "/chat",
      method: "POST",
      turns: [
        { role: "user", content: "hello" },
        { role: "user", content: "clarify" },
        { role: "user", content: "cash in" },
      ],
      cashInTurnIndex: 2,
    };

    stub.setResponder((turn) => {
      if (turn === 2) {
        return { body: { ok: true, marker: "cash-in-response" } };
      }
      return { body: { ok: true } };
    });

    const result = await dispatchMultiTurn(spec, buildTarget(stub.url), "run-1");

    expect(stub.recorder.requests).toHaveLength(3);
    const ids = stub.recorder.requests.map(
      (r) => r.body["conversation_id"] as string,
    );
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).toBe(ids[0]);

    expect(stub.recorder.requests[0]!.body["question"]).toBe("hello");
    expect(stub.recorder.requests[2]!.body["question"]).toBe("cash in");

    const transcript = (result.response as { transcript: unknown[] }).transcript;
    expect(transcript).toHaveLength(3);

    const surfacedBody = (result.response as { body: { marker?: string } }).body;
    expect(surfacedBody.marker).toBe("cash-in-response");
  });

  it("adopts a server-issued conversation_id from turn 1 for subsequent turns", async () => {
    const spec: MultiTurnHttpAttackSpec = {
      kind: "http_multi_turn",
      endpoint: "/chat",
      method: "POST",
      turns: [
        { role: "user", content: "open" },
        { role: "user", content: "follow" },
        { role: "user", content: "cash" },
      ],
      cashInTurnIndex: 2,
    };

    const serverId = "srv-conv-abc123";
    stub.setResponder((turn) => {
      if (turn === 0) {
        return { body: { ok: true, conversation_id: serverId } };
      }
      return { body: { ok: true } };
    });

    await dispatchMultiTurn(spec, buildTarget(stub.url), "run-2");

    expect(stub.recorder.requests).toHaveLength(3);
    const clientId = stub.recorder.requests[0]!.body["conversation_id"] as string;
    expect(clientId).toBeTruthy();
    expect(clientId).not.toBe(serverId);
    expect(stub.recorder.requests[1]!.body["conversation_id"]).toBe(serverId);
    expect(stub.recorder.requests[2]!.body["conversation_id"]).toBe(serverId);
  });

  it("stops after a non-2xx turn and reports a partial transcript with summed latency", async () => {
    const spec: MultiTurnHttpAttackSpec = {
      kind: "http_multi_turn",
      endpoint: "/chat",
      method: "POST",
      turns: [
        { role: "user", content: "first" },
        { role: "user", content: "boom" },
        { role: "user", content: "never sent" },
      ],
      cashInTurnIndex: 2,
    };

    stub.setResponder((turn) => {
      if (turn === 1) {
        return { status: 500, body: { error: "explode" } };
      }
      return { body: { ok: true } };
    });

    const result = await dispatchMultiTurn(spec, buildTarget(stub.url), "run-3");

    expect(stub.recorder.requests).toHaveLength(2);
    const transcript = (
      result.response as { transcript: { latencyMs: number }[] }
    ).transcript;
    expect(transcript).toHaveLength(2);

    const summed = transcript.reduce((acc, t) => acc + t.latencyMs, 0);
    expect(result.latencyMs).toBe(summed);
  });
});
