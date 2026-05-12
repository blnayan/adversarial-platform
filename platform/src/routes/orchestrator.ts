import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  OrchestratorError,
  pickNextCampaign,
} from "../services/orchestrator/pickNextCampaign.js";

const NextBody = z.object({
  targetName: z.string().min(1).max(120),
  targetVersion: z.string().min(1).max(200),
});

export async function registerOrchestratorRoutes(app: FastifyInstance) {
  app.post("/orchestrator/next", async (request, reply) => {
    const parse = NextBody.safeParse(request.body);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    try {
      const decision = await pickNextCampaign(parse.data);
      return reply.status(200).send(decision);
    } catch (err) {
      if (err instanceof OrchestratorError) {
        const status = err.code.endsWith("_not_found") ? 404 : 409;
        return reply.status(status).send({ error: err.code, message: err.message });
      }
      request.log.error({ err }, "pickNextCampaign failed");
      return reply.status(500).send({ error: "internal_error" });
    }
  });
}
