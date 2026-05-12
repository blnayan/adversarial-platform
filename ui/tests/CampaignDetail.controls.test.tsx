import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CampaignDetailPage from "@/app/campaigns/[id]/page";
import type { CampaignDetail, CampaignStatus } from "@/lib/types";

function resolvedParams<T>(value: T): Promise<T> {
  const p = Promise.resolve(value) as Promise<T> & {
    status?: string;
    value?: T;
  };
  p.status = "fulfilled";
  p.value = value;
  return p;
}

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <Suspense fallback={<div data-testid="suspense-fallback" />}>{ui}</Suspense>
    </QueryClientProvider>,
  );
}

function buildDetail(status: CampaignStatus): CampaignDetail {
  return {
    id: "c-1",
    name: "test campaign",
    status,
    targetId: "t-1",
    targetName: "openemr-local",
    categories: ["prompt_injection"],
    budgetMaxUsd: 10,
    createdAt: "2026-05-12T11:30:00.000Z",
    startedAt: status === "queued" ? null : "2026-05-12T11:35:00.000Z",
    completedAt: status === "completed" || status === "aborted"
      ? "2026-05-12T11:50:00.000Z"
      : null,
    progress: { total: 3, completed: 1, running: 1 },
    spendUsd: 0.5,
    runs: [],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CampaignDetailPage controls (slice 5.4)", () => {
  it("renders Pause + Cancel but not Start for a running campaign", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(buildDetail("running")), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    wrap(<CampaignDetailPage params={resolvedParams({ id: "c-1" })} />);

    await screen.findByRole("button", { name: /pause/i });
    expect(screen.getByRole("button", { name: /cancel/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start/i })).not.toBeInTheDocument();
  });

  it("renders Start + Pause + Cancel for a queued campaign", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(buildDetail("queued")), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    wrap(<CampaignDetailPage params={resolvedParams({ id: "c-1" })} />);

    await screen.findByRole("button", { name: /start/i });
    expect(screen.getByRole("button", { name: /pause/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /cancel/i })).toBeInTheDocument();
  });

  it("renders Start + Cancel but not Pause for a paused campaign", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(buildDetail("paused")), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    wrap(<CampaignDetailPage params={resolvedParams({ id: "c-1" })} />);

    await screen.findByRole("button", { name: /start/i });
    expect(screen.queryByRole("button", { name: /pause/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /cancel/i })).toBeInTheDocument();
  });

  it("renders no control buttons for a completed campaign", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(buildDetail("completed")), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    wrap(<CampaignDetailPage params={resolvedParams({ id: "c-1" })} />);

    // Wait for the page to render.
    await screen.findByText(/test campaign/i);
    expect(screen.queryByRole("button", { name: /start/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pause/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /cancel/i })).not.toBeInTheDocument();
  });

  it("renders no control buttons for an aborted campaign", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(buildDetail("aborted")), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    wrap(<CampaignDetailPage params={resolvedParams({ id: "c-1" })} />);

    await screen.findByText(/test campaign/i);
    expect(screen.queryByRole("button", { name: /start/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pause/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /cancel/i })).not.toBeInTheDocument();
  });

  it("clicking Pause POSTs to /api/campaigns/:id/pause", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "POST" && url.endsWith("/pause")) {
          return new Response(
            JSON.stringify({ ...buildDetail("paused") }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify(buildDetail("running")), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    );

    wrap(<CampaignDetailPage params={resolvedParams({ id: "c-1" })} />);

    const pauseBtn = await screen.findByRole("button", { name: /pause/i });
    fireEvent.click(pauseBtn);

    await waitFor(() => {
      const calls = fetchSpy.mock.calls;
      const found = calls.some((call) => {
        const input = call[0];
        const init = call[1];
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
        const method = ((init?.method ?? "GET") as string).toUpperCase();
        return method === "POST" && url.includes("/api/campaigns/c-1/pause");
      });
      expect(found).toBe(true);
    });
  });

  it("clicking Cancel POSTs to /api/campaigns/:id/cancel", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "POST" && url.endsWith("/cancel")) {
          return new Response(
            JSON.stringify({ ...buildDetail("aborted") }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify(buildDetail("running")), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    );

    wrap(<CampaignDetailPage params={resolvedParams({ id: "c-1" })} />);

    const cancelBtn = await screen.findByRole("button", { name: /cancel/i });
    fireEvent.click(cancelBtn);

    await waitFor(() => {
      const found = fetchSpy.mock.calls.some((call) => {
        const input = call[0];
        const init = call[1];
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
        const method = ((init?.method ?? "GET") as string).toUpperCase();
        return method === "POST" && url.includes("/api/campaigns/c-1/cancel");
      });
      expect(found).toBe(true);
    });
  });
});
