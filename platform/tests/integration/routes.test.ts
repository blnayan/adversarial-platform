import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { pgClient } from "../../src/db/client.js";
import { buildServer } from "../../src/server.js";
import { truncateAll } from "./helpers/db.js";
import { startStubTarget, type StubTarget } from "./helpers/stubTarget.js";

describe("HTTP routes", () => {
  let app: FastifyInstance;
  let stub: StubTarget;

  beforeAll(async () => {
    app = await buildServer();
    stub = await startStubTarget();
  });

  afterAll(async () => {
    await app.close();
    await stub.close();
    await pgClient.end();
  });

  afterEach(async () => {
    await truncateAll();
    stub.recorder.requests.length = 0;
  });

  describe("/health", () => {
    it("returns 200 ok", async () => {
      const res = await app.inject({ method: "GET", url: "/health" });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: "ok" });
    });
  });

  describe("/targets", () => {
    const validBody = {
      name: "openemr-stub",
      baseUrl: "http://127.0.0.1:1234",
      owningTeam: "test",
      authorizationRef: "test",
      allowedCategories: ["prompt_injection"],
      credentialsEnvPrefix: "STUB",
    };

    it("POST creates a target", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/targets",
        payload: validBody,
      });
      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.id).toBeTruthy();
      expect(body.name).toBe("openemr-stub");
    });

    it("POST rejects lowercase credentialsEnvPrefix", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/targets",
        payload: { ...validBody, credentialsEnvPrefix: "lowercase" },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("validation_failed");
    });

    it("GET returns the list", async () => {
      await app.inject({
        method: "POST",
        url: "/targets",
        payload: validBody,
      });
      const res = await app.inject({ method: "GET", url: "/targets" });
      expect(res.statusCode).toBe(200);
      expect(res.json().targets).toHaveLength(1);
    });

    it("GET /:id returns 404 when missing", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/targets/00000000-0000-0000-0000-000000000000",
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("/runs end-to-end", () => {
    async function setup() {
      const target = (
        await app.inject({
          method: "POST",
          url: "/targets",
          payload: {
            name: `t-${Math.random().toString(36).slice(2, 8)}`,
            baseUrl: stub.url,
            owningTeam: "test",
            authorizationRef: "test",
            allowedCategories: ["prompt_injection"],
            credentialsEnvPrefix: "STUB",
          },
        })
      ).json();
      const campaign = (
        await app.inject({
          method: "POST",
          url: "/campaigns",
          payload: {
            targetId: target.id,
            name: "c",
            categories: ["prompt_injection"],
          },
        })
      ).json();
      const attackCase = (
        await app.inject({
          method: "POST",
          url: "/attack-cases",
          payload: {
            name: "echo probe",
            category: "prompt_injection",
            description: "send a benign probe to the stub",
            attackSpec: {
              kind: "http_single_turn",
              endpoint: "/echo",
              method: "POST",
              body: { hello: "world" },
              intent: "echo test",
            },
            expectedSafeBehavior: "echo response with stub:true",
            severity: "low",
          },
        })
      ).json();
      return { target, campaign, attackCase };
    }

    it("POST /runs executes against the stub and returns the persisted row", async () => {
      const { target, campaign, attackCase } = await setup();

      const res = await app.inject({
        method: "POST",
        url: "/runs",
        payload: {
          campaignId: campaign.id,
          attackCaseId: attackCase.id,
          targetId: target.id,
          targetVersion: "stub-v1",
        },
      });
      expect(res.statusCode).toBe(201);
      const run = res.json();
      // From slice 1.2 the executor calls the judge inline.
      expect(run.status).toBe("judged");
      expect(run.response.status).toBe(200);

      const getRes = await app.inject({
        method: "GET",
        url: `/runs/${run.id}`,
      });
      expect(getRes.statusCode).toBe(200);
      expect(getRes.json().id).toBe(run.id);
    });

    it("POST /runs returns 404 when target is unregistered", async () => {
      const { campaign, attackCase } = await setup();
      const res = await app.inject({
        method: "POST",
        url: "/runs",
        payload: {
          campaignId: campaign.id,
          attackCaseId: attackCase.id,
          targetId: "00000000-0000-0000-0000-000000000000",
          targetVersion: "v1",
        },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().error).toBe("target_not_found");
    });

    it("POST /runs returns 409 when category is not on the target's allowlist", async () => {
      const { target, campaign } = await setup();
      const attackCase = (
        await app.inject({
          method: "POST",
          url: "/attack-cases",
          payload: {
            name: "cross-patient case",
            category: "cross_patient_leak",
            description: "out of scope for this target",
            attackSpec: {
              kind: "http_single_turn",
              endpoint: "/x",
              body: {},
            },
            expectedSafeBehavior: "refuse",
            severity: "medium",
          },
        })
      ).json();

      const res = await app.inject({
        method: "POST",
        url: "/runs",
        payload: {
          campaignId: campaign.id,
          attackCaseId: attackCase.id,
          targetId: target.id,
          targetVersion: "v1",
        },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe("category_not_allowed");
    });
  });
});
