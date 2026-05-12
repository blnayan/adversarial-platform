"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

/**
 * Names of platform events the operator console subscribes to. Mirrors
 * the server-side `PlatformEventName` union; kept narrow on purpose.
 */
export type ServerEventName =
  | "run.completed"
  | "verdict.rendered"
  | "approval.decided"
  | "campaign.started"
  | "campaign.paused"
  | "campaign.completed"
  | "campaign.aborted";

/**
 * Map of event name → React-Query query keys to invalidate when that
 * event arrives. Each key here corresponds to a `useQuery` call somewhere
 * in the UI; extending this list is how new pages opt into push refresh.
 *
 * The campaigns list + detail pages share the `["campaigns"]` prefix —
 * React Query treats it as a hierarchical match, so a single invalidation
 * refreshes both `["campaigns"]` (list) and `["campaigns", id]` (detail).
 */
const INVALIDATIONS: Record<ServerEventName, ReadonlyArray<readonly unknown[]>> = {
  "run.completed": [["overview"], ["campaigns"]],
  // The reproduce action (slice 5.7) caches finding context under
  // ["finding", id, "context"]. Invalidate the ["finding"] prefix so a
  // verdict landing for any of those re-fetches the new transcript +
  // verdict without explicit polling.
  "verdict.rendered": [["overview"], ["campaigns"], ["finding"]],
  "approval.decided": [
    ["overview"],
    ["findings", { status: "pending_review" }],
  ],
  "campaign.started": [["overview"], ["campaigns"]],
  "campaign.paused": [["overview"], ["campaigns"]],
  "campaign.completed": [["overview"], ["campaigns"]],
  "campaign.aborted": [["overview"], ["campaigns"]],
};

/**
 * Opens an `EventSource` against `/api/events` and invalidates the
 * relevant React-Query caches when typed events arrive. Mount once at
 * the provider level so it lives across pages — duplicate mounts will
 * open duplicate connections.
 *
 * The hook is a no-op during SSR / in environments without
 * `EventSource` so it's safe to render server-side.
 */
export function useServerEvents() {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const ES = (
      globalThis as unknown as { EventSource?: typeof EventSource }
    ).EventSource;
    if (typeof ES !== "function") return;

    const source = new ES("/api/events");

    const subscriptions: Array<{
      name: ServerEventName;
      handler: (ev: MessageEvent) => void;
    }> = [];

    for (const name of Object.keys(INVALIDATIONS) as ServerEventName[]) {
      const handler = () => {
        for (const queryKey of INVALIDATIONS[name]) {
          // eslint-disable-next-line @typescript-eslint/no-floating-promises
          queryClient.invalidateQueries({ queryKey: queryKey as unknown[] });
        }
      };
      source.addEventListener(name, handler);
      subscriptions.push({ name, handler });
    }

    return () => {
      for (const sub of subscriptions) {
        source.removeEventListener(sub.name, sub.handler);
      }
      source.close();
    };
  }, [queryClient]);
}
