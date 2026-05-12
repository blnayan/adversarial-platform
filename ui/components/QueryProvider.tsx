"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useServerEvents } from "@/lib/events";

export function QueryProvider({ children }: { children: ReactNode }) {
  // useState to ensure one client per browser tab (not per render).
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Slice 5.2 swaps polling for push: the server emits SSE
            // events and useServerEvents invalidates the right keys.
            staleTime: 30_000,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={client}>
      <ServerEventsBridge />
      {children}
    </QueryClientProvider>
  );
}

// Lives inside the QueryClientProvider so useQueryClient() resolves; one
// EventSource connection per browser tab.
function ServerEventsBridge() {
  useServerEvents();
  return null;
}
