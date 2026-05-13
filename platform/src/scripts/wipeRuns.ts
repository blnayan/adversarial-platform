/**
 * Wipe the per-execution tables — campaigns, runs, verdicts, findings,
 * approvals, llm_calls — while preserving the durable catalog
 * (`attack_cases`) and the registered targets. Useful when you want
 * to re-run a sweep against a clean slate without re-seeding the
 * corpus or the target.
 *
 * NOTE: `attack_cases` and `targets` are *referenced by* the truncated
 * tables (via FK), not the other way around, so TRUNCATE … CASCADE
 * does NOT touch them. If they're empty after running this, that's
 * orthogonal — re-run `pnpm seed:cases` and `pnpm seed:target` to
 * restore them.
 */
import { sql } from "drizzle-orm";
import { db, pgClient } from "../db/client.js";

await db.execute(
  sql.raw(
    "TRUNCATE TABLE llm_calls, approvals, findings, verdicts, runs RESTART IDENTITY CASCADE",
  ),
);
// Reset any campaigns to a clean slate too.
await db.execute(sql.raw("TRUNCATE TABLE campaigns RESTART IDENTITY CASCADE"));
console.log("[wipe-runs] truncated llm_calls + approvals + findings + verdicts + runs + campaigns");
await pgClient.end();
