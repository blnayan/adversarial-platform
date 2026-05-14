import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  CoverageError,
  buildCoverageMatrix,
} from "../services/coverageMatrix/buildMatrix.js";

const Query = z.object({
  targetName: z.string().min(1).max(120),
  targetVersion: z.string().min(1).max(200),
});

export async function registerCoverageRoutes(app: FastifyInstance) {
  app.get("/coverage", async (request, reply) => {
    const parse = Query.safeParse(request.query);
    if (!parse.success) {
      return reply
        .status(400)
        .send({ error: "validation_failed", details: parse.error.flatten() });
    }
    try {
      const matrix = await buildCoverageMatrix(parse.data);
      return reply.status(200).send(matrix);
    } catch (err) {
      if (err instanceof CoverageError) {
        const status = err.code.endsWith("_not_found") ? 404 : 409;
        return reply
          .status(status)
          .send({ error: err.code, message: err.message });
      }
      request.log.error({ err }, "buildCoverageMatrix failed");
      return reply.status(500).send({ error: "internal_error" });
    }
  });
}
