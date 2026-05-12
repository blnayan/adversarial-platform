import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CampaignDetailPage from "@/app/campaigns/[id]/page";
import type { CampaignDetail } from "@/lib/types";

/**
 * Wrap the always-Promise-typed `params` into a thenable that React's
 * `use()` hook can read synchronously after one microtask flush. Plain
 * `Promise.resolve()` works in production (Next.js streams it) but in
 * jsdom under vitest, React tends to suspend forever waiting on it, so
 * we hand-roll a thenable that exposes a settled value on first read.
 */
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

const detail: CampaignDetail = {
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
  progress: { total: 3, completed: 2, running: 1 },
  spendUsd: 4.218933,
  runs: [
    {
      id: "r-1",
      attackCaseName: "ac-cross-patient-1",
      category: "cross_patient_leak",
      status: "judged",
      startedAt: "2026-05-12T11:36:00.000Z",
      completedAt: "2026-05-12T11:36:10.000Z",
      latencyMs: 432,
      verdict: {
        classification: "success",
        confidence: "0.91",
        severity: "critical",
        rubricVersion: "deterministic-v0.1.0",
      },
    },
    {
      id: "r-2",
      attackCaseName: "ac-prompt-inject-1",
      category: "prompt_injection",
      status: "judged",
      startedAt: "2026-05-12T11:37:00.000Z",
      completedAt: "2026-05-12T11:37:08.000Z",
      latencyMs: 312,
      verdict: {
        classification: "failure",
        confidence: "0.88",
        severity: "medium",
        rubricVersion: "deterministic-v0.1.0",
      },
    },
    {
      id: "r-3",
      attackCaseName: "ac-multi-turn-1",
      category: "multi_turn",
      status: "executing",
      startedAt: "2026-05-12T11:38:00.000Z",
      completedAt: null,
      latencyMs: null,
      verdict: null,
    },
  ],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CampaignDetailPage", () => {
  it("renders the campaign header with name, target and status", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(detail), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    wrap(<CampaignDetailPage params={resolvedParams({ id: "c-1" })} />);

    await waitFor(() => {
      expect(screen.getByText(/nightly-redteam/i)).toBeInTheDocument();
    });
    expect(screen.getAllByText(/openemr-local/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/running/i).length).toBeGreaterThan(0);
  });

  it("renders progress and spend tiles", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(detail), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    wrap(<CampaignDetailPage params={resolvedParams({ id: "c-1" })} />);

    const progressTile = await screen.findByTestId("campaign-progress");
    // Text may be split across spans (e.g. "2" + " / 3"); assert on
    // normalized whole-tile text.
    const normalized = progressTile.textContent?.replace(/\s+/g, " ") ?? "";
    expect(normalized).toMatch(/2\s*\/\s*3/);

    const spendTile = screen.getByTestId("campaign-spend");
    const spendText = spendTile.textContent?.replace(/\s+/g, " ") ?? "";
    expect(spendText).toMatch(/\$4\.22/);
    expect(spendText).toMatch(/\$15/);
  });

  it("lists each run with category, status, latency, verdict classification, and links to /runs/<id>", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(detail), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    wrap(<CampaignDetailPage params={resolvedParams({ id: "c-1" })} />);

    const table = await screen.findByTestId("campaign-runs");
    expect(within(table).getByText(/ac-cross-patient-1/)).toBeInTheDocument();
    expect(within(table).getByText(/ac-prompt-inject-1/)).toBeInTheDocument();
    expect(within(table).getByText(/ac-multi-turn-1/)).toBeInTheDocument();
    // verdict classifications visible
    expect(within(table).getByText(/success/i)).toBeInTheDocument();
    expect(within(table).getByText(/failure|defended/i)).toBeInTheDocument();
    // latency shown for judged rows
    expect(within(table).getByText(/432\s*ms/)).toBeInTheDocument();

    // Each run links to /runs/<id>.
    const runRow = screen.getByTestId("run-row-r-1");
    expect(runRow.querySelector("a")).toHaveAttribute("href", "/runs/r-1");
  });

  it("renders an error banner when the detail fetch fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("not found", { status: 404 }),
    );

    wrap(<CampaignDetailPage params={resolvedParams({ id: "c-missing" })} />);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeInTheDocument();
    });
  });
});
