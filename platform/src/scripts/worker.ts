import { closeAttackQueue } from "../queue/attackQueue.js";
import { startAttackWorker } from "../queue/attackWorker.js";
import { pgClient } from "../db/client.js";

async function main(): Promise<void> {
  const worker = startAttackWorker({ concurrency: 4 });
  await worker.waitUntilReady();
  console.log("[worker] ready, processing the attack queue");

  const shutdown = async (signal: string) => {
    console.log(`[worker] ${signal} — draining`);
    try {
      await worker.close();
      await closeAttackQueue();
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
