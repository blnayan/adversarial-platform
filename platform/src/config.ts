import "dotenv/config";
import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace"])
    .default("info"),
  PORT: z.coerce.number().int().positive().default(4000),
  // Default loopback so dev doesn't accidentally expose Fastify on the
  // LAN; Railway / cloud deploys override to 0.0.0.0 so the gateway can
  // reach the process.
  BIND_HOST: z.string().default("127.0.0.1"),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url().default("redis://localhost:6380"),
  OPENROUTER_API_KEY: z.string().optional(),
  // Per CLAUDE.md "pin model IDs in env vars, never `latest`" rule.
  // ARCHITECTURE.md §"Recommended Model Stack" — DeepSeek V3 (primary).
  RED_TEAM_MUTATOR_MODEL: z.string().default("deepseek/deepseek-chat"),
  // ARCHITECTURE.md fallback for the mutator: Qwen 3 or Kimi K2. Optional;
  // unset disables fallback retry.
  RED_TEAM_MUTATOR_FALLBACK_MODEL: z.string().optional(),
  // Cap on how many mutation-source descendants a single seed (or other
  // non-mutation parent) may accumulate before the mutator skips it
  // further. Prevents unbounded growth from autonomous ticks repeatedly
  // mutating the same defended seed. Set to 0 to disable the cap.
  RED_TEAM_MUTATION_MAX_DESCENDANTS: z.coerce.number().int().min(0).default(10),
  // When a campaign completes with at least one defended seed, optionally
  // spawn a follow-up campaign that re-runs the same cell with the
  // Red Team Mutator enabled. This is the "press Start once, the mutator
  // chases the defenses automatically" behavior. Set to "false" or "0"
  // to disable; default is on. NOTE: must NOT use `z.coerce.boolean()`
  // here — Zod's coerce-to-boolean treats any non-empty string as true,
  // so "false" would silently mean true. Parse manually instead.
  AUTO_FOLLOWUP_ENABLED: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? true : !(v === "false" || v === "0"))),
  // How many variants the auto-followup campaign asks for per defended
  // seed. Independent of the value the operator passed on the initial
  // /campaigns/:id/start call so the autonomy can be tuned without
  // touching UI behavior. Capped at 5 like the manual route.
  AUTO_FOLLOWUP_MUTATIONS_PER_SEED: z.coerce.number().int().min(1).max(5).default(2),
  // WS-6 — Red Team Planner. ARCHITECTURE.md slots an Anthropic-family
  // reasoning model here (e.g. claude-sonnet-4-5). Empty/undefined =>
  // planner disabled and scheduler skips plan generation. Family
  // separation from the Judge is enforced at env-var assignment, not
  // in code — see CLAUDE.md §1.
  RED_TEAM_PLANNER_MODEL: z.string().optional(),
  // ARCHITECTURE.md rubric tier: GPT-5-mini primary. Empty/undefined =>
  // rubric tier disabled and only the deterministic layer runs. Must be a
  // different model family than RED_TEAM_MUTATOR_MODEL (CLAUDE.md
  // non-negotiable).
  JUDGE_RUBRIC_MODEL: z.string().optional(),
  // ARCHITECTURE.md §"Judge Strategy" step 3 — escalation model for the
  // rubric/deterministic disagree case. Must be a different model family
  // than the rubric tier so a single-family bias can't lock in the
  // wrong verdict. Empty/undefined => escalation tier disabled.
  JUDGE_ESCALATION_MODEL: z.string().optional(),
  // WS-4b — how many consistency replays to perform when a verdict is
  // success before promoting it to a finding. Set to 0 to disable.
  JUDGE_CONSISTENCY_REPLAYS: z.coerce.number().int().min(0).default(2),
  // Eval-only: model the Red Team Mutator agent-eval uses as an
  // LLM-as-judge for intent-preservation scoring. MUST be a different
  // model family than RED_TEAM_MUTATOR_MODEL so the mutator does not
  // grade its own output (same self-favoring concern as CLAUDE.md §1).
  // Unset => the eval falls back to JUDGE_RUBRIC_MODEL, then to the
  // legacy keyword heuristic.
  MUTATOR_INTENT_JUDGE_MODEL: z.string().optional(),
  // ARCHITECTURE.md documentation tier — routine reports default model.
  // Empty/undefined => POST /findings/document returns 503; programmatic
  // documentFinding() still works when callers pass an explicit client.
  DOCUMENTATION_MODEL: z.string().optional(),
  // ARCHITECTURE.md documentation tier — critical-severity model
  // (Sonnet 4.6 primary). When unset, critical reports fall back to
  // DOCUMENTATION_MODEL.
  DOCUMENTATION_CRITICAL_MODEL: z.string().optional(),
  // Langfuse (slice 4.1). All three are required together — any missing
  // disables tracing. Use Langfuse Cloud (https://cloud.langfuse.com) or
  // a self-hosted base URL.
  LANGFUSE_PUBLIC_KEY: z.string().optional(),
  LANGFUSE_SECRET_KEY: z.string().optional(),
  // Accept empty string (test setup blanks it) — don't enforce .url()
  // until we actually try to instantiate the client.
  LANGFUSE_BASE_URL: z.string().optional(),
  // The Clinical Co-Pilot agent's base URL. The only target-related env
  // var the operator has to set — everything else (name, owning team,
  // authorization ref, credentials env prefix, allowed categories) is
  // derived to keep the local single-target setup zero-config.
  TARGET_BASE_URL: z.string().url().default("http://localhost:8080"),
  // Slice 5.27 — shared secret required on every /api request via the
  // Fastify onRequest hook. When unset we log a loud warning at boot
  // and leave the hook permissive so local dev still works.
  PLATFORM_SHARED_SECRET: z.string().min(16).optional(),
  // WS-1 — orchestrator auto-tick interval. The repeating BullMQ job
  // calls scheduleNextCampaign on this cadence; default 60s. Floor at 5s
  // so a misconfig doesn't busy-loop the scheduler.
  ORCHESTRATOR_TICK_INTERVAL_MS: z.coerce.number().int().min(5000).default(60000),
  // WS-1 — autonomous-scheduling kill switch. Defaults OFF so the
  // platform is reversibly autonomous per PLAN.md; flip to true after
  // operators are comfortable watching the decisions log.
  ORCHESTRATOR_AUTO_ENABLED: z.coerce.boolean().default(false),
  // WS-6 — separate kill switch for the Red Team Planner inside the
  // autonomous tick. Flipping ORCHESTRATOR_AUTO_ENABLED on should NOT
  // immediately start spending Sonnet money; an operator opts into
  // planner-in-tick by setting this true AND configuring
  // RED_TEAM_PLANNER_MODEL. Defaults OFF.
  ORCHESTRATOR_USE_PLANNER: z.coerce.boolean().default(false),
  // Default per-campaign budget the autonomous tick passes to
  // scheduleNextCampaign. Without this the planner's rationale notes
  // "$0 budget" and per-category allocation collapses to zero. Set per
  // your campaign-volume target — default 2.0 covers a few Sonnet plan
  // calls plus mutator/judge round-trips. Set to 0 to keep the prior
  // unbudgeted behavior. nonnegative so a misconfig can't go negative.
  ORCHESTRATOR_DEFAULT_BUDGET_USD: z.coerce.number().nonnegative().default(2.0),
  // Auto-mutate-on-approval kill switch (WS — approval gates the Mutator).
  // When a finding flips to `open` via dual approval, fire the Mutator
  // against the source attack case to produce variants. Defaults OFF so
  // flipping ORCHESTRATOR_AUTO_ENABLED on does NOT immediately start
  // spending OpenRouter money on every approval. Read live from
  // process.env inside mutateOnApproval so operators can toggle without
  // restart.
  ORCHESTRATOR_MUTATE_ON_APPROVAL: z.coerce.boolean().default(false),
  // How many mutation variants to generate per approval. Floor at 1 so a
  // misconfig doesn't silently no-op the mutator.
  MUTATIONS_PER_APPROVAL: z.coerce.number().int().min(1).default(3),
});

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment configuration:");
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = Object.freeze(parsed.data);
export type Config = typeof config;
