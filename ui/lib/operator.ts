"use client";

import { useCallback, useEffect, useState } from "react";

// Identity for the current operator. Slice 4.0 stored this in
// localStorage with no server-side validation.
//
// DEPRECATED (slice 5.28): superseded by the verified session in
// `auth-client.ts` (`useSession`) plus the proxy Route Handler at
// `ui/app/api/[...path]/route.ts` that forwards X-Operator-Email /
// X-Operator-Role to the platform. The platform now reads identity
// from those headers — caller-supplied identity is silently dropped.
// Kept exported so any straggling import doesn't break at build time;
// new code should not call this hook.

const LS_NAME_KEY = "agentforge.operator.name";
const LS_ROLE_KEY = "agentforge.operator.role";

export type OperatorRole = "reviewer" | "admin";

export interface OperatorIdentity {
  name: string;
  role: OperatorRole;
}

const DEFAULT_IDENTITY: OperatorIdentity = {
  name: "",
  role: "reviewer",
};

function readFromStorage(): OperatorIdentity {
  if (typeof window === "undefined") return DEFAULT_IDENTITY;
  const name = window.localStorage.getItem(LS_NAME_KEY) ?? "";
  const rawRole = window.localStorage.getItem(LS_ROLE_KEY);
  const role: OperatorRole = rawRole === "admin" ? "admin" : "reviewer";
  return { name, role };
}

export function useOperator(): {
  identity: OperatorIdentity;
  setIdentity: (id: OperatorIdentity) => void;
  isReady: boolean;
} {
  // Mount-aware so SSR doesn't try to read window.
  const [identity, setIdentityState] = useState<OperatorIdentity>(DEFAULT_IDENTITY);
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    setIdentityState(readFromStorage());
    setIsReady(true);
  }, []);

  const setIdentity = useCallback((next: OperatorIdentity) => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(LS_NAME_KEY, next.name);
      window.localStorage.setItem(LS_ROLE_KEY, next.role);
    }
    setIdentityState(next);
  }, []);

  return { identity, setIdentity, isReady };
}
