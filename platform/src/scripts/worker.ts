import { config } from "../config.js";
import { closeAttackQueue } from "../queue/attackQueue.js";
import { startAttackWorker } from "../queue/attackWorker.js";
import {
  closeOrchestratorTickQueue,
  scheduleOrchestratorTick,
  startOrchestratorTickWorker,
} from "../queue/orchestratorTick.js";
import { pgClient } from "../db/client.js";

async function main(): Promise<void> {
  const worker = startAttackWorker({ concurrency: 4 });
  await worker.waitUntilReady();
  console.log("[worker] ready, processing the attack queue");

  const tickWorker = startOrchestratorTickWorker();
  await tickWorker.waitUntilReady();
  await scheduleOrchestratorTick();
  if (config.ORCHESTRATOR_AUTO_ENABLED) {
    // Loud warning per PLAN.md "default OFF, reversible" — autonomous
    // scheduling can open campaigns without operator intervention.
    console.warn(
      "[worker] !!! ORCHESTRATOR_AUTO_ENABLED=true — autonomous campaign scheduling is ON !!!",
    );
  } else {
    console.log(
      "[worker] orchestrator-tick scheduled (auto-enabled=false; tick is a no-op until flipped)",
    );
  }

  const shutdown = async (signal: string) => {
    console.log(`[worker] ${signal} — draining`);
    try {
      await worker.close();
      await tickWorker.close();
      await closeAttackQueue();
      await closeOrchestratorTickQueue();
      await pgClient.end();
    } catch (err) {
      console.error("[worker] shutdown error:", err);
    }
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch(async (err) => {
  console.error("[worker] failed to start:", err);
  try {
    await pgClient.end();
  } catch {
    // ignore
  }
  process.exit(1);
});
