import type { FastifyInstance } from "fastify";
import { getCoverage } from "../services/observability/coverage.js";

export async function registerCoverageRoutes(app: FastifyInstance) {
  app.get("/coverage", async () => {
    return getCoverage();
  });
}
