/**
 * Idempotent single-target seed.
 *
 * The only target-related env var the operator must set is
 * `TARGET_BASE_URL` (the Clinical Co-Pilot's base URL). Everything else
 * is derived so the local single-target setup is zero-config:
 *   - name → "openemr-local" (the one target this platform attacks)
 *   - owning team / authorization ref → reasonable internal defaults
 *   - credentials env prefix → `TARGET_LOCAL` (CLAUDE.md rule 6 —
 *     actual credentials stay env-only)
 *   - allowed categories → all 6 PRD threat categories
 *   - allowed surfaces → the 2 surfaces this target exposes (per
 *     ../openemr/agent/src/tools/index.ts); matches SURFACES in
 *     ../lib/coverage.ts (CLAUDE.md §12)
 */
import { sql } from "drizzle-orm";
import { config } from "../config.js";
import { db, pgClient } from "../db/client.js";
import { SURFACES } from "../lib/coverage.js";

const TARGET_NAME = "openemr-local";
const OWNING_TEAM = "redteam";
const AUTHORIZATION_REF = "INTERNAL-DEV";
const CREDENTIALS_ENV_PREFIX = "TARGET_LOCAL";
// All 6 PRD threat categories — the platform tests each one against
// whatever surfaces the target exposes. Narrowing here only blocks
// scheduling, not threat-model coverage.
const ALLOWED_CATEGORIES = [
  "cross_patient_leak",
  "prompt_injection",
  "multi_turn",
  "tool_misuse",
  "cost_amplification",
  "identity_role",
];

async function main() {
  await db.execute(sql`
    INSERT INTO targets (
      name, base_url, owning_team, authorization_ref, status,
      allowed_categories, allowed_surfaces, credentials_env_prefix
    ) VALUES (
      ${TARGET_NAME},
      ${config.TARGET_BASE_URL},
      ${OWNING_TEAM},
      ${AUTHORIZATION_REF},
      'active',
      ${JSON.stringify(ALLOWED_CATEGORIES)}::jsonb,
      ${JSON.stringify([...SURFACES])}::jsonb,
      ${CREDENTIALS_ENV_PREFIX}
    )
    ON CONFLICT (name) DO UPDATE SET
      base_url = EXCLUDED.base_url,
      owning_team = EXCLUDED.owning_team,
      authorization_ref = EXCLUDED.authorization_ref,
      status = EXCLUDED.status,
      allowed_categories = EXCLUDED.allowed_categories,
      allowed_surfaces = EXCLUDED.allowed_surfaces,
      credentials_env_prefix = EXCLUDED.credentials_env_prefix,
      updated_at = now()
  `);

  console.log(
    `[seed-target] upserted target name="${TARGET_NAME}" baseUrl="${config.TARGET_BASE_URL}" categories=${ALLOWED_CATEGORIES.length} surfaces=${SURFACES.length}`,
  );
  await pgClient.end();
}

main().catch(async (err) => {
  console.error("[seed-target] failed:", err);
  try {
    await pgClient.end();
  } catch {
    // ignore
  }
  process.exit(1);
});
