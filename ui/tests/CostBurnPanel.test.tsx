import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: vi.fn(),
    push: vi.fn(),
    back: vi.fn(),
    refresh: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(""),
  usePathname: () => "/",
}));

import { CostBurnPanel } from "@/components/CostBurnPanel";

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

function costsPayload(overrides?: {
  todayCost?: number;
  byAgent?: Record<string, { callCount: number; costUsd: number; tokens: number }>;
  byModel?: Record<string, { callCount: number; costUsd: number; tokens: number }>;
  daily?: Array<{ date: string; costUsd: number; callCount: number }>;
}) {
  const todayCost = overrides?.todayCost ?? 0.42;
  return {
    window: {
      since: "2026-05-12T00:00:00.000Z",
      until: "2026-05-12T23:59:59.999Z",
    },
    totals: {
      callCount: 12,
      costUsd: todayCost,
      tokens: 38450,
      callsWithoutPricing: 0,
    },
    byAgent: overrides?.byAgent ?? {
      red_team_mutator: { callCount: 6, costUsd: 0.12, tokens: 18000 },
      judge_rubric: { callCount: 4, costUsd: 0.08, tokens: 10000 },
      documentation: { callCount: 2, costUsd: 0.22, tokens: 10450 },
    },
    byModel: overrides?.byModel ?? {
      "anthropic/claude-haiku-4.5": {
        callCount: 2,
        costUsd: 0.22,
        tokens: 10450,
      },
      "deepseek/deepseek-chat": { callCount: 6, costUsd: 0.12, tokens: 18000 },
      "openai/gpt-4o-mini": { callCount: 4, costUsd: 0.08, tokens: 10000 },
    },
    daily: overrides?.daily ?? [
      { date: "2026-05-06", costUsd: 0.18, callCount: 5 },
      { date: "2026-05-07", costUsd: 0.05, callCount: 2 },
      { date: "2026-05-08", costUsd: 0.32, callCount: 8 },
      { date: "2026-05-09", costUsd: 0.12, callCount: 4 },
      { date: "2026-05-10", costUsd: 0.08, callCount: 3 },
      { date: "2026-05-11", costUsd: 0.25, callCount: 6 },
      { date: "2026-05-12", costUsd: todayCost, callCount: 12 },
    ],
  };
}

function overviewPayload(opts?: { todaySpendUsd?: number; budgetMaxUsd?: number | null }) {
  return {
    activeCampaigns: 1,
    inFlightRuns: 2,
    pendingApprovals: 0,
    todaySpendUsd: opts?.todaySpendUsd ?? 0.42,
    budgetMaxUsd: opts?.budgetMaxUsd === undefined ? 1.0 : opts.budgetMaxUsd,
    recentVerdicts: [],
    asOf: "2026-05-12T12:00:00.000Z",
  };
}

function mockFetch(
  costs = costsPayload(),
  overview = overviewPayload(),
) {
  return vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const url = typeof input === "string" ? input : (input as Request).url;
    if (url.endsWith("/api/costs/summary")) {
      return Promise.resolve(
        new Response(JSON.stringify(costs), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    if (url.endsWith("/api/overview")) {
      return Promise.resolve(
        new Response(JSON.stringify(overview), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    return Promise.resolve(new Response("not mocked: " + url, { status: 500 }));
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CostBurnPanel (slice 5.16)", () => {
  it("renders per-role rows with $ amounts and call counts", async () => {
    mockFetch();
    wrap(<CostBurnPanel />);

    const roleSection = await screen.findByTestId("cost-by-role");
    expect(
      within(roleSection).getByTestId("role-row-red_team_mutator"),
    ).toBeInTheDocument();
    expect(
      within(roleSection).getByTestId("role-row-judge_rubric"),
    ).toBeInTheDocument();
    // Documentation row should show $0.22.
    const docRow = within(roleSection).getByTestId("role-row-documentation");
    expect(within(docRow).getByText(/\$0\.22/)).toBeInTheDocument();
  });

  it("renders per-model rows sorted by spend descending", async () => {
    mockFetch();
    wrap(<CostBurnPanel />);

    const modelSection = await screen.findByTestId("cost-by-model");
    const rows = within(modelSection).getAllByTestId(/^model-row-/);
    // First row is most expensive — anthropic/claude-haiku-4.5 at $0.22.
    expect(rows[0]).toHaveAttribute(
      "data-model",
      "anthropic/claude-haiku-4.5",
    );
    expect(rows[1]).toHaveAttribute("data-model", "deepseek/deepseek-chat");
    expect(rows[2]).toHaveAttribute("data-model", "openai/gpt-4o-mini");
  });

  it("renders the budget meter with phosphor tone when well under budget", async () => {
    mockFetch(costsPayload({ todayCost: 0.42 }), overviewPayload({
      todaySpendUsd: 0.42,
      budgetMaxUsd: 1.0,
    }));
    wrap(<CostBurnPanel />);

    const meter = await screen.findByTestId("budget-meter");
    expect(meter).toHaveAttribute("data-tone", "phosphor");
  });

  it("flips the meter to amber when today's spend exceeds 0.85 × budget", async () => {
    mockFetch(costsPayload({ todayCost: 0.9 }), overviewPayload({
      todaySpendUsd: 0.9,
      budgetMaxUsd: 1.0,
    }));
    wrap(<CostBurnPanel />);

    const meter = await screen.findByTestId("budget-meter");
    expect(meter).toHaveAttribute("data-tone", "amber");
  });

  it("flips the meter to crimson when today's spend is over budget", async () => {
    mockFetch(costsPayload({ todayCost: 1.2 }), overviewPayload({
      todaySpendUsd: 1.2,
      budgetMaxUsd: 1.0,
    }));
    wrap(<CostBurnPanel />);

    const meter = await screen.findByTestId("budget-meter");
    expect(meter).toHaveAttribute("data-tone", "crimson");
  });

  it("renders a 7-day sparkline as an inline SVG with one bar per day", async () => {
    mockFetch();
    wrap(<CostBurnPanel />);

    const spark = await screen.findByTestId("weekly-sparkline");
    expect(spark.tagName.toLowerCase()).toBe("svg");
    const bars = spark.querySelectorAll("[data-spark-bar]");
    expect(bars.length).toBe(7);
  });

  it("renders an empty state when there are no calls in the window", async () => {
    mockFetch({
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
    });
    wrap(<CostBurnPanel />);

    expect(await screen.findByText(/no llm activity/i)).toBeInTheDocument();
  });
});
