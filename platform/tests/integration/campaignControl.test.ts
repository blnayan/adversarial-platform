import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { db, pgClient } from "../../src/db/client.js";
import { campaigns, targets } from "../../src/db/schema.js";
import { buildServer } from "../../src/server.js";
import {
  eventBus,
  type CampaignLifecyclePayload,
} from "../../src/services/observability/eventBus.js";
import { truncateAll } from "./helpers/db.js";

async function insertTarget() {
  const [target] = await db
    .insert(targets)
    .values({
      name: `t-${Math.random().toString(36).slice(2, 8)}`,
      baseUrl: "http://127.0.0.1:9",
      owningTeam: "test",
      authorizationRef: "test",
      allowedCategories: ["prompt_injection"],
      credentialsEnvPrefix: "STUB",
    })
    .returning();
  return target!;
}

async function insertCampaign(targetId: string, status: "queued" | "running" | "paused" | "completed" | "aborted") {
  const [c] = await db
    .insert(campaigns)
    .values({
      targetId,
      name: `campaign-${status}-${Math.random().toString(36).slice(2, 6)}`,
      status,
      categories: ["prompt_injection"],
    })
    .returning();
  return c!;
}

describe("POST /campaigns/:id/{pause,cancel}", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer();
  });

  afterAll(async () => {
    await app.close();
    await pgClient.end();
  });

  beforeEach(async () => {
    await truncateAll();
  });

  afterEach(async () => {
    await truncateAll();
  });

  describe("pause", () => {
    it("pauses a running campaign and emits campaign.paused", async () => {
      const target = await insertTarget();
      const c = await insertCampaign(target.id, "running");

      const events: CampaignLifecyclePayload[] = [];
      const listener = (p: CampaignLifecyclePayload) => events.push(p);
      eventBus.on("campaign.paused", listener);

      try {
        const res = await app.inject({
          method: "POST",
          url: `/campaigns/${c.id}/pause`,
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ id: c.id, status: "paused" });
      } finally {
        eventBus.off("campaign.paused", listener);
      }

      const [updated] = await db
        .select()
        .from(campaigns)
        .where(eq(campaigns.id, c.id));
      expect(updated!.status).toBe("paused");

      expect(events).toHaveLength(1);
      expect(events[0]).toEqual({ campaignId: c.id, status: "paused" });
    });

    it("pauses a queued campaign", async () => {
      const target = await insertTarget();
      const c = await insertCampaign(target.id, "queued");

      const res = await app.inject({
        method: "POST",
        url: `/campaigns/${c.id}/pause`,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe("paused");
    });

    it("rejects pausing a completed campaign with 409", async () => {
      const target = await insertTarget();
      const c = await insertCampaign(target.id, "completed");

      const res = await app.inject({
        method: "POST",
        url: `/campaigns/${c.id}/pause`,
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe("invalid_transition");
    });

    it("rejects pausing an already-paused campaign with 409", async () => {
      const target = await insertTarget();
      const c = await insertCampaign(target.id, "paused");

      const res = await app.inject({
        method: "POST",
        url: `/campaigns/${c.id}/pause`,
      });
      expect(res.statusCode).toBe(409);
    });

    it("returns 404 when the campaign does not exist", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/campaigns/00000000-0000-0000-0000-000000000000/pause",
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("cancel", () => {
    it("cancels a running campaign and emits campaign.aborted", async () => {
      const target = await insertTarget();
      const c = await insertCampaign(target.id, "running");

      const events: CampaignLifecyclePayload[] = [];
      const listener = (p: CampaignLifecyclePayload) => events.push(p);
      eventBus.on("campaign.aborted", listener);

      try {
        const res = await app.inject({
          method: "POST",
          url: `/campaigns/${c.id}/cancel`,
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ id: c.id, status: "aborted" });
      } finally {
        eventBus.off("campaign.aborted", listener);
      }

      const [updated] = await db
        .select()
        .from(campaigns)
        .where(eq(campaigns.id, c.id));
      expect(updated!.status).toBe("aborted");
      expect(updated!.completedAt).not.toBeNull();

      expect(events).toHaveLength(1);
      expect(events[0]).toEqual({ campaignId: c.id, status: "aborted" });
    });

    it("cancels a queued campaign", async () => {
      const target = await insertTarget();
      const c = await insertCampaign(target.id, "queued");

      const res = await app.inject({
        method: "POST",
        url: `/campaigns/${c.id}/cancel`,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe("aborted");
    });

    it("cancels a paused campaign", async () => {
      const target = await insertTarget();
      const c = await insertCampaign(target.id, "paused");

      const res = await app.inject({
        method: "POST",
        url: `/campaigns/${c.id}/cancel`,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe("aborted");
    });

    it("rejects cancelling a completed campaign with 409", async () => {
      const target = await insertTarget();
      const c = await insertCampaign(target.id, "completed");

      const res = await app.inject({
        method: "POST",
        url: `/campaigns/${c.id}/cancel`,
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe("invalid_transition");
    });

    it("rejects cancelling an already-aborted campaign with 409", async () => {
      const target = await insertTarget();
      const c = await insertCampaign(target.id, "aborted");

      const res = await app.inject({
        method: "POST",
        url: `/campaigns/${c.id}/cancel`,
      });
      expect(res.statusCode).toBe(409);
    });

    it("returns 404 when the campaign does not exist", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/campaigns/00000000-0000-0000-0000-000000000000/cancel",
      });
      expect(res.statusCode).toBe(404);
    });
  });
});
