import Fastify from "fastify";
import { config } from "./config.js";
import { registerAttackCaseRoutes } from "./routes/attackCases.js";
import { registerCampaignRoutes } from "./routes/campaigns.js";
import { registerCostsRoutes } from "./routes/costs.js";
import { registerCoverageRoutes } from "./routes/coverage.js";
import { registerEventRoutes } from "./routes/events.js";
import { registerFindingRoutes } from "./routes/findings.js";
import { registerOrchestratorRoutes } from "./routes/orchestrator.js";
import { registerOverviewRoutes } from "./routes/overview.js";
import { registerRegressionRoutes } from "./routes/regressions.js";
import { registerRunRoutes } from "./routes/runs.js";
import { registerTargetRoutes } from "./routes/targets.js";

export async function buildServer() {
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
    },
  });

  app.get("/health", async () => ({
    status: "ok",
    service: "agentforge-platform",
    version: "0.0.1",
  }));

  await registerTargetRoutes(app);
  await registerCampaignRoutes(app);
  await registerAttackCaseRoutes(app);
  await registerRunRoutes(app);
  await registerRegressionRoutes(app);
  await registerOrchestratorRoutes(app);
  await registerFindingRoutes(app);
  await registerOverviewRoutes(app);
  await registerCoverageRoutes(app);
  await registerCostsRoutes(app);
  await registerEventRoutes(app);

  return app;
}

async function main() {
  const app = await buildServer();

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "shutdown requested");
    try {
      await app.close();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, "error during shutdown");
      process.exit(1);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  try {
    await app.listen({ port: config.PORT, host: "0.0.0.0" });
  } catch (err) {
    app.log.error({ err }, "server failed to start");
    process.exit(1);
  }
}

const isEntry = import.meta.url === `file://${process.argv[1]}`;
if (isEntry) {
  void main();
}
