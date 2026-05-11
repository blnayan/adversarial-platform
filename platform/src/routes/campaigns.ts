import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "../db/client.js";
import { campaigns, targets } from "../db/schema.js";
import { ATTACK_CATEGORIES } from "../lib/attackCategories.js";

const CreateCampaignBody = z.object({
  targetId: z.string().uuid(),
  name: z.string().min(1).max(200),
  categories: z.array(z.enum(ATTACK_CATEGORIES)).default([]),
  budgetMaxUsd: z.number().positive().optional(),
  budgetMaxTokens: z.number().int().positive().optional(),
  deadlineAt: z.string().datetime().optional(),
});

const IdParam = z.object({ id: z.string().uuid() });

export async function registerCampaignRoutes(app: FastifyInstance) {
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
    const [row] = await db
      .select()
      .from(campaigns)
      .where(eq(campaigns.id, parse.data.id))
      .limit(1);
    if (!row) {
      return reply.status(404).send({ error: "not_found" });
    }
    return row;
  });
}
