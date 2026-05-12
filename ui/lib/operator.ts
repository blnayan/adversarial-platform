"use client";

import { useCallback, useEffect, useState } from "react";

// Identity for the current operator. Slice 4.0 stores this in
// localStorage with no server-side validation — see BUILDPLAN slice
// debt: real auth (RBAC + session-derived identity) is a later slice.
// When real auth lands, swap the body of useOperator() to read from
// the session; nothing else in the UI changes.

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
