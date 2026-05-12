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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("DashboardPage (mission control)", () => {
  it("renders the four mission-control tiles backed by /api/overview", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(overview), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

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
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(overview), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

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
      "/campaigns",
    );
    expect(runsTile.querySelector("a")).toHaveAttribute("href", "/runs");
    expect(approvalsTile.querySelector("a")).toHaveAttribute(
      "href",
      "/approvals",
    );
    expect(spendTile.querySelector("a")).toHaveAttribute("href", "/cost");
  });

  it("renders the recent-verdicts ticker with classification + category + target", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(overview), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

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
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ ...overview, recentVerdicts: [] } satisfies Overview),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    wrap(<DashboardPage />);
    expect(
      await screen.findByText(/no verdicts yet|awaiting first verdict/i),
    ).toBeInTheDocument();
  });

  it("surfaces an actionable error banner when /api/overview fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("upstream down", { status: 500 }),
    );

    wrap(<DashboardPage />);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        /platform api|control plane/i,
      );
    });
  });
});
