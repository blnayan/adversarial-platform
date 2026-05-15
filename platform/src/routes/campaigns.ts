import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "../db/client.js";
import { campaigns, targets } from "../db/schema.js";
import { ATTACK_CATEGORIES } from "../lib/attackCategories.js";
import { SURFACES } from "../lib/coverage.js";
import {
  getCampaignDetail,
  listCampaigns,
} from "../services/campaign/campaignViews.js";
import {
  CampaignControlError,
  cancelCampaign,
  pauseCampaign,
} from "../services/campaign/controlCampaign.js";
import {
  EnqueueCampaignError,
  enqueueCampaign,
} from "../services/campaign/enqueueCampaign.js";

const CreateCampaignBody = z.object({
  targetId: z.string().uuid(),
  name: z.string().min(1).max(200),
  categories: z.array(z.enum(ATTACK_CATEGORIES)).default([]),
  surfaces: z.array(z.enum(SURFACES)).default([]),
  budgetMaxUsd: z.number().positive().optional(),
  budgetMaxTokens: z.number().int().positive().optional(),
  deadlineAt: z.string().datetime().optional(),
});

const IdParam = z.object({ id: z.string().uuid() });

export async function registerCampaignRoutes(app: FastifyInstance) {
  app.get("/campaigns", async () => {
    const rows = await listCampaigns();
    return { campaigns: rows };
  });

  app.post("/campaigns", async (request, reply) => {
    const parse = CreateCampaignBody.safeParse(request.body);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    const body = parse.data;

    const [target] = await db
      .select()
      .from(targets)
      .where(eq(targets.id, body.targetId))
      .limit(1);
    if (!target) {
      return reply.status(404).send({ error: "target_not_found" });
    }

    const [row] = await db
      .insert(campaigns)
      .values({
        targetId: body.targetId,
        name: body.name,
        categories: body.categories,
        surfaces: body.surfaces,
        budgetMaxUsd: body.budgetMaxUsd ? body.budgetMaxUsd.toString() : null,
        budgetMaxTokens: body.budgetMaxTokens ?? null,
        deadlineAt: body.deadlineAt ? new Date(body.deadlineAt) : null,
      })
      .returning();

    return reply.status(201).send(row);
  });

  app.get("/campaigns/:id", async (request, reply) => {
    const parse = IdParam.safeParse(request.params);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    const detail = await getCampaignDetail(parse.data.id);
    if (!detail) {
      return reply.status(404).send({ error: "not_found" });
    }
    return detail;
  });

  const StartBody = z.object({
    targetVersion: z.string().min(1).max(200),
    limit: z.number().int().positive().optional(),
    // Red Team Mutator: when set, generate this many variants per seed
    // before enqueueing. Floor at 1; cap at 5 so an operator can't
    // accidentally fire a 6×35-seed mutation burst from a single click.
    // Defaults to 0 (mutator off — pure seed replay).
    mutationsPerSeed: z.number().int().min(0).max(5).optional(),
  });

  app.post("/campaigns/:id/start", async (request, reply) => {
    const paramParse = IdParam.safeParse(request.params);
    if (!paramParse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: paramParse.error.flatten() });
    }
    const bodyParse = StartBody.safeParse(request.body);
    if (!bodyParse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: bodyParse.error.flatten() });
    }

    try {
      const result = await enqueueCampaign({
        campaignId: paramParse.data.id,
        targetVersion: bodyParse.data.targetVersion,
        ...(bodyParse.data.limit !== undefined ? { limit: bodyParse.data.limit } : {}),
        ...(bodyParse.data.mutationsPerSeed !== undefined
          ? { mutationsPerSeed: bodyParse.data.mutationsPerSeed }
          : {}),
      });
      return reply.status(202).send(result);
    } catch (err) {
      if (err instanceof EnqueueCampaignError) {
        const status = err.code.endsWith("_not_found") ? 404 : 409;
        return reply.status(status).send({ error: err.code, message: err.message });
      }
      request.log.error({ err }, "enqueueCampaign failed");
      return reply.status(500).send({ error: "internal_error" });
    }
  });

  app.post("/campaigns/:id/pause", async (request, reply) => {
    const parse = IdParam.safeParse(request.params);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    try {
      const updated = await pauseCampaign(parse.data.id);
      return reply.status(200).send(updated);
    } catch (err) {
      if (err instanceof CampaignControlError) {
        const status = err.code === "campaign_not_found" ? 404 : 409;
        return reply.status(status).send({ error: err.code, message: err.message });
      }
      request.log.error({ err }, "pauseCampaign failed");
      return reply.status(500).send({ error: "internal_error" });
    }
  });

  app.post("/campaigns/:id/cancel", async (request, reply) => {
    const parse = IdParam.safeParse(request.params);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    try {
      const updated = await cancelCampaign(parse.data.id);
      return reply.status(200).send(updated);
    } catch (err) {
      if (err instanceof CampaignControlError) {
        const status = err.code === "campaign_not_found" ? 404 : 409;
        return reply.status(status).send({ error: err.code, message: err.message });
      }
      request.log.error({ err }, "cancelCampaign failed");
      return reply.status(500).send({ error: "internal_error" });
    }
  });
}
