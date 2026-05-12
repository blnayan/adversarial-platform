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
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url().default("redis://localhost:6380"),
  OPENROUTER_API_KEY: z.string().optional(),
  // Per CLAUDE.md "pin model IDs in env vars, never `latest`" rule.
  RED_TEAM_MUTATOR_MODEL: z.string().default("deepseek/deepseek-chat"),
  // Rubric-tier Judge model. Empty/undefined => rubric tier disabled
  // and only the deterministic layer runs. Must be a different model
  // family than RED_TEAM_MUTATOR_MODEL (CLAUDE.md non-negotiable).
  JUDGE_RUBRIC_MODEL: z.string().optional(),
  // Documentation Agent model. Empty/undefined => POST /findings/document
  // returns 503 documentation_disabled; programmatic documentFinding()
  // still works when callers pass an explicit client.
  DOCUMENTATION_MODEL: z.string().optional(),
});

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment configuration:");
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = Object.freeze(parsed.data);
export type Config = typeof config;
