// Client-side better-auth helper. The login page calls signIn.email().
// We never expose signUp — slice 5.26 is single-admin, seeded server-side.

"use client";

import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({
  baseURL:
    typeof window !== "undefined"
      ? window.location.origin
      : process.env.BETTER_AUTH_URL ?? "http://localhost:4001",
});

export const { signIn, signOut, useSession } = authClient;
