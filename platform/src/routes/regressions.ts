import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  RegressionError,
  runRegression,
} from "../services/regression/runRegression.js";

const RunBody = z.object({
  targetName: z.string().min(1).max(120),
  targetVersion: z.string().min(1).max(200),
});

export async function registerRegressionRoutes(app: FastifyInstance) {
  app.post("/regressions/run", async (request, reply) => {
    const parse = RunBody.safeParse(request.body);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }

    try {
      const summary = await runRegression(parse.data);
      return reply.status(202).send(summary);
    } catch (err) {
      if (err instanceof RegressionError) {
        const status = err.code.endsWith("_not_found") ? 404 : 409;
        return reply.status(status).send({ error: err.code, message: err.message });
      }
      request.log.error({ err }, "runRegression failed");
      return reply.status(500).send({ error: "internal_error" });
    }
  });
}
