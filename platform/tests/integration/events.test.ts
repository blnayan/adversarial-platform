import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pgClient } from "../../src/db/client.js";
import { eventBus } from "../../src/services/observability/eventBus.js";
import { buildServer } from "../../src/server.js";

/**
 * The SSE stream is a long-lived response: we can't read it through
 * fastify's `inject()` (which buffers to completion). Instead we boot
 * the server on an ephemeral port, open a raw HTTP request, and read
 * chunks off the response stream.
 */
async function withListeningServer<T>(
  fn: (app: FastifyInstance, baseUrl: string) => Promise<T>,
): Promise<T> {
  const app = await buildServer();
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("server did not bind a port");
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    return await fn(app, baseUrl);
  } finally {
    await app.close();
  }
}

async function readChunkContaining(
  res: Response,
  needle: string,
  timeoutMs = 4000,
): Promise<string> {
  if (!res.body) throw new Error("response has no body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const deadline = Date.now() + timeoutMs;
  let accumulated = "";
  while (Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    accumulated += decoder.decode(value, { stream: true });
    if (accumulated.includes(needle)) {
      reader.cancel().catch(() => {});
      return accumulated;
    }
  }
  reader.cancel().catch(() => {});
  throw new Error(
    `timed out waiting for chunk containing "${needle}"; got: ${accumulated.slice(0, 500)}`,
  );
}

describe("eventBus + GET /events SSE stream", () => {
  it("eventBus.emit + on round-trips a typed payload", async () => {
    const received: unknown[] = [];
    const handler = (payload: unknown) => {
      received.push(payload);
    };
    eventBus.on("run.completed", handler);
    eventBus.emit("run.completed", {
      runId: "r-abc",
      campaignId: "c-1",
      status: "judged",
    });
    eventBus.off("run.completed", handler);
    expect(received).toEqual([
      { runId: "r-abc", campaignId: "c-1", status: "judged" },
    ]);
  });

  it("eventBus carries campaign.started / campaign.completed / campaign.aborted with a campaignId + status", () => {
    const received: unknown[] = [];
    const handler = (payload: unknown) => {
      received.push(payload);
    };
    eventBus.on("campaign.started", handler);
    eventBus.on("campaign.completed", handler);
    eventBus.on("campaign.aborted", handler);
    eventBus.safeEmit("campaign.started", {
      campaignId: "c-1",
      status: "running",
    });
    eventBus.safeEmit("campaign.completed", {
      campaignId: "c-1",
      status: "completed",
    });
    eventBus.safeEmit("campaign.aborted", {
      campaignId: "c-2",
      status: "aborted",
    });
    eventBus.off("campaign.started", handler);
    eventBus.off("campaign.completed", handler);
    eventBus.off("campaign.aborted", handler);
    expect(received).toEqual([
      { campaignId: "c-1", status: "running" },
      { campaignId: "c-1", status: "completed" },
      { campaignId: "c-2", status: "aborted" },
    ]);
  });

  it("eventBus.safeEmit swallows handler exceptions", () => {
    const handler = () => {
      throw new Error("boom");
    };
    eventBus.on("approval.decided", handler);
    expect(() =>
      eventBus.safeEmit("approval.decided", {
        findingId: "f-1",
        decision: "approve",
        status: "open",
      }),
    ).not.toThrow();
    eventBus.off("approval.decided", handler);
  });

  it("GET /events streams an event when eventBus.emit fires", async () => {
    await withListeningServer(async (_app, baseUrl) => {
      const controller = new AbortController();
      const res = await fetch(`${baseUrl}/events`, {
        signal: controller.signal,
        headers: { accept: "text/event-stream" },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type") ?? "").toContain(
        "text/event-stream",
      );

      // Give the route a tick to wire up its listener before emitting.
      await new Promise((r) => setTimeout(r, 50));
      eventBus.emit("verdict.rendered", {
        runId: "r-xyz",
        verdictId: "v-1",
        classification: "success",
      });

      const chunk = await readChunkContaining(res, "verdict.rendered");
      expect(chunk).toMatch(/event: verdict\.rendered/);
      expect(chunk).toMatch(/data: \{.*"runId":"r-xyz".*\}/);
      controller.abort();
    });
  });
});

describe("events test teardown", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildServer();
  });
  afterAll(async () => {
    await app.close();
    await pgClient.end();
  });
  it("idle (closes pg pool once for this file)", () => {
    expect(app).toBeTruthy();
  });
});
