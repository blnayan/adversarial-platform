"use client";

// Tiny "signed in as <email> · sign out" strip in the top bar. Replaces
// the slice 3.3 DemoBanner now that auth is real (slice 5.26).
//
// Session is fetched lazily via the auth client — kept deliberately
// boring to avoid pulling SSR-incompatible hooks into the server-rendered
// root layout.

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

interface SessionUser {
  id: string;
  email: string;
  name?: string | null;
}

export function IdentityStrip() {
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/get-session", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data && data.user) setUser(data.user as SessionUser);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!user) return null;

  async function onSignOut() {
    if (busy) return;
    setBusy(true);
    try {
      await fetch("/api/auth/sign-out", {
        method: "POST",
        credentials: "include",
      });
      router.push("/login");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-2 text-[0.7rem]">
      <span className="mono uppercase tracking-[0.14em] text-[var(--bone-dim)]">
        {user.email}
      </span>
      <span className="text-[var(--hairline)]">·</span>
      <button
        type="button"
        onClick={onSignOut}
        disabled={busy}
        className="mono uppercase tracking-[0.14em] text-[var(--bone-dim)] hover:text-[var(--bone)] disabled:opacity-50"
      >
        {busy ? "Signing out…" : "Sign out"}
      </button>
    </div>
  );
}
