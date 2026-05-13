// Server-side better-auth instance. The UI ships with a single seeded
// admin (slice 5.26); public signup is *not* exposed — the form lives at
// /login only and the catch-all route handler at /api/auth/* delegates
// here. We point the drizzle adapter at the shared :5433 Postgres.

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";

import { db } from "./db";
import * as schema from "./auth-schema";

const baseUrl = process.env.BETTER_AUTH_URL ?? "http://localhost:4001";
const secret =
  process.env.BETTER_AUTH_SECRET ??
  // Dev fallback. Production must set BETTER_AUTH_SECRET — startup logs
  // a warning when this is the resolved value.
  "dev-only-better-auth-secret-change-me-please-32+chars";

if (
  secret === "dev-only-better-auth-secret-change-me-please-32+chars" &&
  process.env.NODE_ENV === "production"
) {
  console.warn(
    "[auth] BETTER_AUTH_SECRET not set in production; refusing to start with a placeholder.",
  );
  throw new Error("BETTER_AUTH_SECRET is required in production.");
}

export const auth = betterAuth({
  baseURL: baseUrl,
  secret,
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: schema.user,
      session: schema.session,
      account: schema.account,
      verification: schema.verification,
    },
  }),
  emailAndPassword: {
    enabled: true,
    // We never expose a /signup page or call signUp.email() from the
    // client — the only way to create an account is the boot-time seed
    // in lib/auth-seed.ts. Disabling auto-sign-in is a belt-and-braces
    // measure if signup is ever accidentally hit.
    autoSignIn: false,
    // Lowered from the default (8) so the OpenEMR-style ADMIN_PASSWORD=pass
    // is acceptable in dev. Production deploys must override
    // ADMIN_PASSWORD via env to something serious.
    minPasswordLength: 4,
  },
});

export type Session = typeof auth.$Infer.Session;
