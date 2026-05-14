import Fastify from "fastify";
import { config } from "./config.js";
import { registerSharedSecretGate } from "./plugins/sharedSecret.js";
import { registerAttackCaseRoutes } from "./routes/attackCases.js";
import { registerCampaignRoutes } from "./routes/campaigns.js";
import { registerCostsRoutes } from "./routes/costs.js";
import { registerCoverageRoutes } from "./routes/coverage.js";
import { registerEventRoutes } from "./routes/events.js";
import { registerFindingRoutes } from "./routes/findings.js";
import { registerOrchestratorRoutes } from "./routes/orchestrator.js";
import { registerOrchestratorDecisionsRoutes } from "./routes/orchestratorDecisions.js";
import { registerOverviewRoutes } from "./routes/overview.js";
import { registerRegressionRoutes } from "./routes/regressions.js";
import { registerRegressionCasesRoutes } from "./routes/regressionCases.js";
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

  await registerSharedSecretGate(app);

  await registerTargetRoutes(app);
  await registerCampaignRoutes(app);
  await registerAttackCaseRoutes(app);
  await registerRunRoutes(app);
  await registerRegressionRoutes(app);
  await registerRegressionCasesRoutes(app);
  await registerOrchestratorRoutes(app);
  await registerOrchestratorDecisionsRoutes(app);
  await registerFindingRoutes(app);
  await registerOverviewRoutes(app);
  await registerCostsRoutes(app);
  await registerCoverageRoutes(app);
  await registerEventRoutes(app);

  return app;
}

export async function main() {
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
    // Slice 5.27 — bind to loopback by default so the platform isn't
    // exposed on the LAN; the UI proxies through a server-side Route
    // Handler that injects the shared secret. On Railway / other cloud
    // hosts the gateway needs the process to bind to 0.0.0.0, so the
    // host is overridable via env. Slice 5.27's shared-secret gate +
    // slice 5.28's verified-identity gate close the trust gap that
    // loopback-only would have covered.
    await app.listen({ port: config.PORT, host: config.BIND_HOST });
  } catch (err) {
    app.log.error({ err }, "server failed to start");
    process.exit(1);
  }
}

const isEntry = import.meta.url === `file://${process.argv[1]}`;
if (isEntry) {
  void main();
}
