// Shared Postgres client for the UI's auth tables. We reuse the platform's
// :5433 database — better-auth's tables (user/session/account/verification)
// don't collide with the platform schema.

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "./auth-schema";

const url =
  process.env.DATABASE_URL ??
  "postgres://agentforge:agentforge_dev@localhost:5433/agentforge";

// `prepare: false` keeps connections short-lived for Next.js dev where the
// module graph may rebuild on every request — same trick the better-auth
// docs use.
export const sql = postgres(url, { prepare: false });
export const db = drizzle(sql, { schema });
