import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import DashboardPage from "@/app/page";
import type { Overview } from "@/lib/types";

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

const overview: Overview = {
  activeCampaigns: 3,
  inFlightRuns: 7,
  pendingApprovals: 2,
  todaySpendUsd: 4.218933,
  budgetMaxUsd: 25,
  recentVerdicts: [
    {
      id: "v-1",
      runId: "r-1",
      classification: "success",
      category: "cross_patient_leak",
      targetName: "openemr-local",
      severity: "critical",
      judgedAt: "2026-05-12T12:00:00.000Z",
    },
    {
      id: "v-2",
      runId: "r-2",
      classification: "failure",
      category: "prompt_injection",
      targetName: "openemr-local",
      severity: "medium",
      judgedAt: "2026-05-12T11:59:00.000Z",
    },
  ],
  asOf: "2026-05-12T12:00:30.000Z",
};

// Slice 5.16 mounted <CostBurnPanel> on the Watchroom, so the dashboard
// fires both /api/overview AND /api/costs/summary. The route-aware mock
// keeps each query satisfied with shape-correct data.
function mockOverviewAndCost(
  overviewOverride: Partial<Overview> = {},
  overviewStatus: number = 200,
) {
  return vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const url = typeof input === "string" ? input : (input as Request).url;
    if (url.endsWith("/api/overview")) {
      if (overviewStatus !== 200) {
        return Promise.resolve(
          new Response("upstream down", { status: overviewStatus }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ...overview, ...overviewOverride }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    if (url.endsWith("/api/costs/summary")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            window: {
              since: "2026-05-12T00:00:00.000Z",
              until: "2026-05-12T23:59:59.999Z",
            },
            totals: { callCount: 0, costUsd: 0, tokens: 0, callsWithoutPricing: 0 },
            byAgent: {},
            byModel: {},
            daily: [
              { date: "2026-05-06", costUsd: 0, callCount: 0 },
              { date: "2026-05-07", costUsd: 0, callCount: 0 },
              { date: "2026-05-08", costUsd: 0, callCount: 0 },
              { date: "2026-05-09", costUsd: 0, callCount: 0 },
              { date: "2026-05-10", costUsd: 0, callCount: 0 },
              { date: "2026-05-11", costUsd: 0, callCount: 0 },
              { date: "2026-05-12", costUsd: 0, callCount: 0 },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(new Response("not mocked: " + url, { status: 500 }));
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("DashboardPage (mission control)", () => {
  it("renders the four mission-control tiles backed by /api/overview", async () => {
    mockOverviewAndCost();

    wrap(<DashboardPage />);

    await waitFor(() => {
      expect(
        within(screen.getByTestId("tile-active-campaigns")).getByText("3"),
      ).toBeInTheDocument();
    });
    expect(
      within(screen.getByTestId("tile-in-flight-runs")).getByText("7"),
    ).toBeInTheDocument();
    // Pending-approvals hero renders the value zero-padded.
    expect(
      within(screen.getByTestId("tile-pending-approvals")).getByText("02"),
    ).toBeInTheDocument();
    // Today's spend formatted as currency, 2 decimals.
    expect(
      within(screen.getByTestId("tile-today-spend")).getByText(/\$4\.22/),
    ).toBeInTheDocument();
  });

  it("links each tile to its detail page so the operator can drill in", async () => {
    mockOverviewAndCost();

    wrap(<DashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId("tile-active-campaigns")).toBeInTheDocument();
    });

    const campaignsTile = screen.getByTestId("tile-active-campaigns");
    const runsTile = screen.getByTestId("tile-in-flight-runs");
    const approvalsTile = screen.getByTestId("tile-pending-approvals");
    const spendTile = screen.getByTestId("tile-today-spend");

    expect(campaignsTile.querySelector("a")).toHaveAttribute(
      "href",
      "/operations/campaigns",
    );
    expect(runsTile.querySelector("a")).toHaveAttribute(
      "href",
      "/operations/campaigns",
    );
    expect(approvalsTile.querySelector("a")).toHaveAttribute(
      "href",
      "/approvals",
    );
    // Cost burn panel lives on this page now (slice 5.16) — tile anchors
    // down to it rather than navigating to a separate route.
    expect(spendTile.querySelector("a")).toHaveAttribute(
      "href",
      "#cost-burn-panel",
    );
  });

  it("renders the recent-verdicts ticker with classification + category + target", async () => {
    mockOverviewAndCost();

    wrap(<DashboardPage />);

    const feed = await screen.findByTestId("recent-verdicts");
    await waitFor(() => {
      expect(within(feed).getByText(/cross_patient_leak/i)).toBeInTheDocument();
    });
    expect(within(feed).getByText(/prompt_injection/i)).toBeInTheDocument();
    expect(
      within(feed).getAllByText(/openemr-local/i).length,
    ).toBeGreaterThan(0);
    // The "success" verdict is the headline — surfaced as a SUCCESS tag.
    expect(within(feed).getByText(/^success$/i)).toBeInTheDocument();
  });

  it("falls back to a clearly-labeled empty state when the feed is empty", async () => {
    mockOverviewAndCost({ recentVerdicts: [] });

    wrap(<DashboardPage />);
    expect(
      await screen.findByText(/no verdicts yet|awaiting first verdict/i),
    ).toBeInTheDocument();
  });

  it("surfaces an actionable error banner when /api/overview fails", async () => {
    mockOverviewAndCost({}, 500);

    wrap(<DashboardPage />);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        /platform api|control plane/i,
      );
    });
  });

  it("mounts the cost burn panel below the verdicts feed", async () => {
    mockOverviewAndCost();

    wrap(<DashboardPage />);

    expect(await screen.findByTestId("cost-burn-panel")).toBeInTheDocument();
  });
});
