import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CampaignsPage from "@/app/operations/campaigns/page";
import type { CampaignsList } from "@/lib/types";

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

const list: CampaignsList = {
  campaigns: [
    {
      id: "c-1",
      name: "nightly-redteam · 2026-05-12",
      status: "running",
      targetId: "t-1",
      targetName: "openemr-local",
      categories: ["cross_patient_leak", "prompt_injection"],
      budgetMaxUsd: 15,
      createdAt: "2026-05-12T11:30:00.000Z",
      startedAt: "2026-05-12T11:35:00.000Z",
      completedAt: null,
      progress: { total: 8, completed: 5, running: 2 },
      spendUsd: 4.218933,
    },
    {
      id: "c-2",
      name: "regression-replay · cross-patient v0.3.0",
      status: "queued",
      targetId: "t-1",
      targetName: "openemr-local",
      categories: ["cross_patient_leak"],
      budgetMaxUsd: 10,
      createdAt: "2026-05-12T10:00:00.000Z",
      startedAt: null,
      completedAt: null,
      progress: { total: 0, completed: 0, running: 0 },
      spendUsd: 0,
    },
  ],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CampaignsPage", () => {
  it("renders every campaign with target, status, progress and spend", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(list), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    wrap(<CampaignsPage />);

    await waitFor(() => {
      expect(
        screen.getByText(/nightly-redteam/i),
      ).toBeInTheDocument();
    });

    expect(screen.getByText(/regression-replay/i)).toBeInTheDocument();
    expect(screen.getAllByText(/openemr-local/i).length).toBeGreaterThan(0);
    // Status pills visible
    expect(screen.getAllByText(/running/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/queued/i).length).toBeGreaterThan(0);
    // Spend formatted
    expect(screen.getByText(/\$4\.22/)).toBeInTheDocument();
    // Progress fraction rendered (5/8) — text may be split across spans.
    const row1 = screen.getByTestId("campaign-row-c-1");
    const row1Text = row1.textContent?.replace(/\s+/g, " ") ?? "";
    expect(row1Text).toMatch(/5\s*\/\s*8/);
  });

  it("links each row to /campaigns/<id>", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(list), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    wrap(<CampaignsPage />);

    await waitFor(() => {
      expect(screen.getByTestId("campaign-row-c-1")).toBeInTheDocument();
    });

    const row1 = screen.getByTestId("campaign-row-c-1");
    expect(row1.querySelector("a")).toHaveAttribute("href", "/campaigns/c-1");

    const row2 = screen.getByTestId("campaign-row-c-2");
    expect(row2.querySelector("a")).toHaveAttribute("href", "/campaigns/c-2");
  });

  it("renders an empty state when there are no campaigns", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ campaigns: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    wrap(<CampaignsPage />);

    expect(
      (await screen.findAllByText(/no campaigns yet|nothing scheduled/i))
        .length,
    ).toBeGreaterThan(0);
  });

  it("renders an error banner when /api/campaigns fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("upstream down", { status: 500 }),
    );

    wrap(<CampaignsPage />);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/campaigns/i);
    });
  });

  it("budget cap is shown alongside spend", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(list), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    wrap(<CampaignsPage />);
    const row1 = await screen.findByTestId("campaign-row-c-1");
    expect(within(row1).getByText(/\$15/)).toBeInTheDocument();
  });
});
