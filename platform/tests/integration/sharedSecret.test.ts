// Slice 5.27 — Shared-secret gate on every /api Fastify request.
//
// We exercise the hook via fastify.inject() so this test is bind-agnostic
// (the 127.0.0.1 listen-host change is a runtime-only concern).

import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pgClient } from "../../src/db/client.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";

const TEST_SECRET = "test-secret-1234567890abc";

describe("platform shared-secret gate", () => {
  describe("when PLATFORM_SHARED_SECRET is set", () => {
    let app: FastifyInstance;
    const priorSecret = process.env.PLATFORM_SHARED_SECRET;

    beforeAll(async () => {
      process.env.PLATFORM_SHARED_SECRET = TEST_SECRET;
      app = await buildServer();
    });

    afterAll(async () => {
      await app.close();
      if (priorSecret === undefined) {
        delete process.env.PLATFORM_SHARED_SECRET;
      } else {
        process.env.PLATFORM_SHARED_SECRET = priorSecret;
      }
    });

    afterEach(async () => {
      await truncateAll();
    });

    it("rejects /targets without the header (401)", async () => {
      const res = await app.inject({ method: "GET", url: "/targets" });
      expect(res.statusCode).toBe(401);
    });

    it("rejects /targets with the wrong header (401)", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/targets",
        headers: { "x-platform-secret": "wrong" },
      });
      expect(res.statusCode).toBe(401);
    });

    it("accepts /targets with the matching header (200)", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/targets",
        headers: { "x-platform-secret": TEST_SECRET },
      });
      expect(res.statusCode).toBe(200);
    });

    it("exempts /health from the gate", async () => {
      const res = await app.inject({ method: "GET", url: "/health" });
      expect(res.statusCode).toBe(200);
    });
  });

  describe("when PLATFORM_SHARED_SECRET is unset", () => {
    let app: FastifyInstance;
    const priorSecret = process.env.PLATFORM_SHARED_SECRET;

    beforeAll(async () => {
      delete process.env.PLATFORM_SHARED_SECRET;
      app = await buildServer();
    });

    afterAll(async () => {
      await app.close();
      await pgClient.end();
      if (priorSecret !== undefined) {
        process.env.PLATFORM_SHARED_SECRET = priorSecret;
      }
    });

    afterEach(async () => {
      await truncateAll();
    });

    it("accepts requests without a header (permissive dev fallback)", async () => {
      const res = await app.inject({ method: "GET", url: "/targets" });
      expect(res.statusCode).toBe(200);
    });
  });
});
