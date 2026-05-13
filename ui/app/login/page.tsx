"use client";

// This page uses useSearchParams(); Next 15 prerender bails unless the
// consumer sits inside a Suspense boundary (force-dynamic doesn't apply
// to client pages). The body component is wrapped at the bottom of the
// file.
export const dynamic = "force-dynamic";

import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { signIn } from "@/lib/auth-client";

// Single-admin login (slice 5.26). We seed exactly one user from env
// vars on boot — there's no signup, no password reset, no second factor.
// The form labels the email field "username" because the OpenEMR-derived
// UX expects `admin` / `pass`, but under the hood it's email+password
// (admin@local + pass by default — see ui/.env.example).

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginBody />
    </Suspense>
  );
}

function LoginBody() {
  const search = useSearchParams();
  const next = search.get("next") || "/";

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);

    // better-auth's email field is what the operator types as
    // "username". For the seeded admin we auto-complete the bare local
    // part with @local.host so an OpenEMR-style `admin` typed in the
    // username field still resolves to the seeded email.
    const email = username.includes("@") ? username : `${username}@local.host`;

    try {
      const result = await signIn.email({ email, password });
      if (result?.error) {
        setError(result.error.message ?? "Sign-in failed.");
        return;
      }
      // Hard navigation so the session cookie set by signIn.email() is
      // attached to the next request — soft router.push races with the
      // Set-Cookie and the edge middleware sometimes redirects back here.
      window.location.assign(next);
      return;
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Sign-in failed unexpectedly.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-6">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-sm rounded-lg border border-[var(--hairline)] bg-[var(--bg-elev)] p-8 shadow-lg"
        aria-labelledby="login-title"
      >
        <div className="mb-6">
          <p className="eyebrow-small text-[var(--phosphor)]">AgentForge</p>
          <h1
            id="login-title"
            className="mt-1 text-xl font-semibold tracking-tight text-[var(--bone)]"
            style={{ fontFamily: "var(--font-body)" }}
          >
            Operator sign-in
          </h1>
          <p className="mt-2 text-sm text-[var(--bone-dim)]">
            Single-admin console. Credentials are seeded from
            <code className="mx-1">ADMIN_EMAIL</code>/
            <code className="mx-1">ADMIN_PASSWORD</code>.
          </p>
        </div>

        <label className="block">
          <span className="mono text-[0.7rem] uppercase tracking-[0.16em] text-[var(--bone-dim)]">
            Username
          </span>
          <input
            type="text"
            name="username"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            className="mt-1 w-full rounded border border-[var(--hairline)] bg-[var(--bg-base)] px-3 py-2 text-[var(--bone)] focus:border-[var(--phosphor)] focus:outline-none"
          />
        </label>

        <label className="mt-4 block">
          <span className="mono text-[0.7rem] uppercase tracking-[0.16em] text-[var(--bone-dim)]">
            Password
          </span>
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="mt-1 w-full rounded border border-[var(--hairline)] bg-[var(--bg-base)] px-3 py-2 text-[var(--bone)] focus:border-[var(--phosphor)] focus:outline-none"
          />
        </label>

        {error ? (
          <div
            role="alert"
            className="mt-4 rounded border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-200"
          >
            {error}
          </div>
        ) : null}

        <button
          type="submit"
          disabled={submitting}
          className="mt-6 w-full rounded bg-[var(--phosphor)] px-3 py-2 text-sm font-semibold uppercase tracking-[0.14em] text-[var(--bg-base)] hover:opacity-90 disabled:opacity-50"
        >
          {submitting ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}
