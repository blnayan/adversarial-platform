import type { FastifyInstance } from "fastify";
import { getOverview } from "../services/observability/overview.js";

export async function registerOverviewRoutes(app: FastifyInstance) {
  app.get("/overview", async () => {
    return getOverview();
  });
}
