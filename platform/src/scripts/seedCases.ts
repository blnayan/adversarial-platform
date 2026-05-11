import path from "node:path";
import { fileURLToPath } from "node:url";
import { pgClient } from "../db/client.js";
import { loadSeedCases } from "../seed/loadSeedCases.js";

async function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // src/scripts → src → platform → repo root → evals/seed
  const seedDir = path.resolve(here, "..", "..", "..", "evals", "seed");

  console.log(`[seed] loading from ${seedDir}`);
  const result = await loadSeedCases(seedDir);
  console.log(
    `[seed] inserted=${result.inserted} skipped=${result.skipped} byCategory=${JSON.stringify(result.byCategory)}`,
  );

  await pgClient.end();
}

main().catch(async (err) => {
  console.error("[seed] failed:", err);
  try {
    await pgClient.end();
  } catch {
    // ignore — already ending
  }
  process.exit(1);
});
