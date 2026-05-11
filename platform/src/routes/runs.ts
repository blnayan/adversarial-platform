import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "../db/client.js";
import { runs } from "../db/schema.js";
import { ExecutorError, executeRun } from "../services/attackExecutor.js";

const CreateRunBody = z.object({
  campaignId: z.string().uuid(),
  attackCaseId: z.string().uuid(),
  targetId: z.string().uuid(),
  targetVersion: z.string().min(1).max(200),
  parentTraceId: z.string().max(200).optional(),
});

const IdParam = z.object({ id: z.string().uuid() });

// Map executor error codes to HTTP statuses. Missing entries fall through
// to 400 (caller-fixable) by default; 500 is reserved for unhandled errors.
const ERROR_STATUS: Record<string, number> = {
  target_not_found: 404,
  attack_case_not_found: 404,
  campaign_not_found: 404,
  target_inactive: 409,
  engagement_not_started: 409,
  engagement_expired: 409,
  category_not_allowed: 409,
  campaign_target_mismatch: 409,
  invalid_spec: 422,
};

export async function registerRunRoutes(app: FastifyInstance) {
  app.post("/runs", async (request, reply) => {
    const parse = CreateRunBody.safeParse(request.body);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }

    try {
      const run = await executeRun({
        campaignId: parse.data.campaignId,
        attackCaseId: parse.data.attackCaseId,
        targetId: parse.data.targetId,
        targetVersion: parse.data.targetVersion,
        parentTraceId: parse.data.parentTraceId ?? null,
      });
      return reply.status(201).send(run);
    } catch (err) {
      if (err instanceof ExecutorError) {
        const status = ERROR_STATUS[err.code] ?? 400;
        return reply.status(status).send({ error: err.code, message: err.message });
      }
      request.log.error({ err }, "executor failed");
      return reply.status(500).send({ error: "internal_error" });
    }
  });

  app.get("/runs/:id", async (request, reply) => {
    const parse = IdParam.safeParse(request.params);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    const [row] = await db
      .select()
      .from(runs)
      .where(eq(runs.id, parse.data.id))
      .limit(1);
    if (!row) {
      return reply.status(404).send({ error: "not_found" });
    }
    return row;
  });
}
