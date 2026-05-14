import { sql } from "drizzle-orm";
import { db } from "../../../src/db/client.js";

// TRUNCATE CASCADE handles the FK graph regardless of order; we list tables
// explicitly so a new table doesn't silently survive across tests.
const TABLES = [
  "llm_calls",
  "approvals",
  "regression_cases",
  "orchestrator_decisions",
  "campaign_plans",
  "findings",
  "verdicts",
  "run_turns",
  "runs",
  "campaigns",
  "attack_cases",
  "targets",
] as const;

export async function truncateAll(): Promise<void> {
  await db.execute(sql.raw(`TRUNCATE TABLE ${TABLES.join(", ")} RESTART IDENTITY CASCADE`));
}
