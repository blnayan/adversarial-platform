import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { pgClient } from "../../src/db/client.js";
import { eventBus } from "../../src/services/observability/eventBus.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

/**
 * Slice 5.11 — PATCH /targets/:id editable-subset update path.
 *
 * Editable: name, description, owningTeam, authorizationRef, status,
 * engagementWindowStart, engagementWindowEnd, allowedCategories.
 *
 * Never editable: baseUrl (post-registration is a fresh authorization
 * conversation), credentialsEnvPrefix (CLAUDE.md rule 6 — credentials
 * live in env, never in the DB; the prefix is its anchor and must not
 * be re-pointed from the UI).
 */
describe("PATCH /targets/:id (slice 5.11)", () => {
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

  const baseBody = {
    name: "openemr-local",
    baseUrl: "http://127.0.0.1:8080",
    description: "local target",
    owningTeam: "redteam",
    authorizationRef: "INTERNAL-2026-Q2",
    allowedCategories: ["prompt_injection"],
    credentialsEnvPrefix: "TARGET_LOCAL",
  };

  async function createTarget() {
    const res = await app.inject({
      method: "POST",
      url: "/targets",
      payload: baseBody,
    });
    expect(res.statusCode).toBe(201);
    return res.json();
  }

  it("updates name + owningTeam + status and returns the new row", async () => {
    const created = await createTarget();
    const res = await app.inject({
      method: "PATCH",
      url: `/targets/${created.id}`,
      payload: {
        name: "openemr-local-renamed",
        owningTeam: "blueteam",
        status: "disabled",
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.id).toBe(created.id);
    expect(body.name).toBe("openemr-local-renamed");
    expect(body.owningTeam).toBe("blueteam");
    expect(body.status).toBe("disabled");
    // Unchanged fields retain their original values.
    expect(body.baseUrl).toBe(baseBody.baseUrl);
    expect(body.credentialsEnvPrefix).toBe(baseBody.credentialsEnvPrefix);
  });

  it("updates allowedCategories + engagement window", async () => {
    const created = await createTarget();
    const res = await app.inject({
      method: "PATCH",
      url: `/targets/${created.id}`,
      payload: {
        allowedCategories: ["prompt_injection", "tool_misuse"],
        engagementWindowStart: "2026-05-12T00:00:00.000Z",
        engagementWindowEnd: "2026-05-13T00:00:00.000Z",
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.allowedCategories).toEqual([
      "prompt_injection",
      "tool_misuse",
    ]);
    expect(new Date(body.engagementWindowStart).toISOString()).toBe(
      "2026-05-12T00:00:00.000Z",
    );
    expect(new Date(body.engagementWindowEnd).toISOString()).toBe(
      "2026-05-13T00:00:00.000Z",
    );
  });

  it("updates allowedSurfaces (WS-2)", async () => {
    const created = await createTarget();
    expect(created.allowedSurfaces).toEqual([]);
    const res = await app.inject({
      method: "PATCH",
      url: `/targets/${created.id}`,
      payload: {
        allowedSurfaces: ["chat_single_turn", "chat_multi_turn"],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.allowedSurfaces).toEqual([
      "chat_single_turn",
      "chat_multi_turn",
    ]);
  });

  it("rejects unknown allowedSurfaces values", async () => {
    const created = await createTarget();
    const res = await app.inject({
      method: "PATCH",
      url: `/targets/${created.id}`,
      payload: { allowedSurfaces: ["telnet"] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("validation_failed");
  });

  it("rejects credentialsEnvPrefix in the body (CLAUDE.md rule 6)", async () => {
    const created = await createTarget();
    const res = await app.inject({
      method: "PATCH",
      url: `/targets/${created.id}`,
      payload: { credentialsEnvPrefix: "DIFFERENT_PREFIX" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("validation_failed");

    // Confirm the row was not mutated.
    const fetch = await app.inject({
      method: "GET",
      url: `/targets/${created.id}`,
    });
    expect(fetch.json().credentialsEnvPrefix).toBe(baseBody.credentialsEnvPrefix);
  });

  it("rejects baseUrl edits (allowlist gate is not re-pointable)", async () => {
    const created = await createTarget();
    const res = await app.inject({
      method: "PATCH",
      url: `/targets/${created.id}`,
      payload: { baseUrl: "http://attacker.example.com" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("validation_failed");

    const fetch = await app.inject({
      method: "GET",
      url: `/targets/${created.id}`,
    });
    expect(fetch.json().baseUrl).toBe(baseBody.baseUrl);
  });

  it("rejects unknown allowedCategories values", async () => {
    const created = await createTarget();
    const res = await app.inject({
      method: "PATCH",
      url: `/targets/${created.id}`,
      payload: { allowedCategories: ["not_a_real_category"] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("validation_failed");
  });

  it("returns 404 when the target does not exist", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: "/targets/00000000-0000-0000-0000-000000000000",
      payload: { name: "ghost" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("emits a target.updated event after a successful PATCH", async () => {
    const created = await createTarget();
    const events: Array<{ targetId: string }> = [];
    const handler = (payload: { targetId: string }) => events.push(payload);
    eventBus.on("target.updated", handler);
    try {
      const res = await app.inject({
        method: "PATCH",
        url: `/targets/${created.id}`,
        payload: { owningTeam: "blueteam" },
      });
      expect(res.statusCode).toBe(200);
      expect(events).toHaveLength(1);
      expect(events[0]!.targetId).toBe(created.id);
    } finally {
      eventBus.off("target.updated", handler);
    }
  });
});
