// Boot-time admin seed. Called once from instrumentation.ts (Next.js).
// We never expose signup, so this is the *only* code path that creates
// users. Idempotent: if the email already exists we just log and return.

import { auth } from "./auth";

export async function seedAdmin(): Promise<void> {
  const email = process.env.ADMIN_EMAIL ?? "admin@local";
  const password = process.env.ADMIN_PASSWORD ?? "pass";
  const name = process.env.ADMIN_NAME ?? "Operator";

  try {
    await auth.api.signUpEmail({
      body: { email, password, name },
    });
    console.log(`[auth-seed] created admin user ${email}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // better-auth raises an APIError when the email is already taken —
    // the message contains "USER_ALREADY_EXISTS" or "exists". Treat as
    // success.
    if (/exist/i.test(message) || /already/i.test(message)) {
      console.log(`[auth-seed] admin user ${email} already present`);
      return;
    }
    console.error("[auth-seed] failed to seed admin:", message);
  }
}
