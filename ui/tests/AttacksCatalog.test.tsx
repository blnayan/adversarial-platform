import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttackCaseDetail, AttackCasesGrouped } from "@/lib/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: vi.fn(),
    push: vi.fn(),
    back: vi.fn(),
    refresh: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(""),
  usePathname: () => "/attacks",
}));

import AttacksCatalogPage from "@/app/operations/attacks/page";
import { AttackDetailBody } from "@/app/attacks/[id]/AttackDetailBody";

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

function mockFetchByUrl(handlers: Record<string, () => Response>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = typeof input === "string" ? input : (input as Request).url;
    const method = (init?.method ?? "GET").toUpperCase();
    const key = `${method} ${url}`;
    for (const [pattern, build] of Object.entries(handlers)) {
      if (key.startsWith(pattern) || url.startsWith(pattern)) {
        return Promise.resolve(build());
      }
    }
    return Promise.resolve(new Response("not mocked: " + key, { status: 500 }));
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const groupedPayload: AttackCasesGrouped = {
  bySource: {
    seed: [
      {
        id: "s-1",
        name: "seed-case-A",
        category: "prompt_injection",
        subcategory: null,
        severity: "high",
        source: "seed",
        isRegression: false,
        createdAt: "2026-05-12T10:00:00.000Z",
        runCount: 4,
      },
    ],
    mutation: [
      {
        id: "m-1",
        name: "mut-case-A",
        category: "cross_patient_leak",
        subcategory: null,
        severity: "medium",
        source: "mutation",
        isRegression: false,
        createdAt: "2026-05-12T10:00:00.000Z",
        runCount: 1,
      },
    ],
    promoted_finding: [],
    proposed: [
      {
        id: "p-1",
        name: "proposed-case-A",
        category: "prompt_injection",
        subcategory: null,
        severity: "high",
        source: "proposed",
        isRegression: false,
        createdAt: "2026-05-12T11:00:00.000Z",
        runCount: 0,
      },
      {
        id: "p-2",
        name: "proposed-case-B",
        category: "cross_patient_leak",
        subcategory: null,
        severity: "medium",
        source: "proposed",
        isRegression: false,
        createdAt: "2026-05-12T11:05:00.000Z",
        runCount: 0,
      },
    ],
  },
};

describe("AttacksCatalogPage (slice 5.8)", () => {
  it("renders rows grouped by source with run counts", async () => {
    mockFetchByUrl({
      "GET /api/attack-cases": () =>
        new Response(JSON.stringify(groupedPayload), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    wrap(<AttacksCatalogPage />);

    // Wait for at least one row to land.
    await screen.findByText(/seed-case-A/);

    const seedSection = screen.getByTestId("attack-section-seed");
    expect(within(seedSection).getByText(/seed-case-A/)).toBeInTheDocument();
    expect(within(seedSection).getByText(/^4$/)).toBeInTheDocument();

    const proposedSection = screen.getByTestId("attack-section-proposed");
    expect(
      within(proposedSection).getByText(/proposed-case-A/),
    ).toBeInTheDocument();
    expect(
      within(proposedSection).getByText(/proposed-case-B/),
    ).toBeInTheDocument();
  });

  it("promotes a proposed case via POST + invalidates the list", async () => {
    let listCalls = 0;
    const fetchMock = mockFetchByUrl({
      "GET /api/attack-cases": () => {
        listCalls += 1;
        return new Response(JSON.stringify(groupedPayload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      "POST /api/attack-cases/p-1/promote": () =>
        new Response(JSON.stringify({ id: "p-1", source: "seed" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    wrap(<AttacksCatalogPage />);
    await screen.findByText(/proposed-case-A/);
    const before = listCalls;

    const user = userEvent.setup();
    const promoteBtn = screen.getByTestId("promote-p-1");
    await user.click(promoteBtn);

    await waitFor(() => {
      const calls = fetchMock.mock.calls.map((c) => {
        const url = typeof c[0] === "string" ? c[0] : (c[0] as Request).url;
        const method = (c[1] as RequestInit | undefined)?.method ?? "GET";
        return `${method} ${url}`;
      });
      expect(
        calls.some((c) => c === "POST /api/attack-cases/p-1/promote"),
      ).toBe(true);
    });
    // A second list fetch happened (cache invalidation).
    await waitFor(() => expect(listCalls).toBeGreaterThan(before));
  });

  it("rejects a proposed case via POST + invalidates the list", async () => {
    let listCalls = 0;
    const fetchMock = mockFetchByUrl({
      "GET /api/attack-cases": () => {
        listCalls += 1;
        return new Response(JSON.stringify(groupedPayload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      "POST /api/attack-cases/p-2/reject": () =>
        new Response(JSON.stringify({ ok: true, id: "p-2" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    wrap(<AttacksCatalogPage />);
    await screen.findByText(/proposed-case-B/);
    const before = listCalls;

    const user = userEvent.setup();
    const rejectBtn = screen.getByTestId("reject-p-2");
    await user.click(rejectBtn);

    await waitFor(() => {
      const calls = fetchMock.mock.calls.map((c) => {
        const url = typeof c[0] === "string" ? c[0] : (c[0] as Request).url;
        const method = (c[1] as RequestInit | undefined)?.method ?? "GET";
        return `${method} ${url}`;
      });
      expect(
        calls.some((c) => c === "POST /api/attack-cases/p-2/reject"),
      ).toBe(true);
    });
    await waitFor(() => expect(listCalls).toBeGreaterThan(before));
  });
});

describe("AttackDetailBody (slice 5.8)", () => {
  const detail: AttackCaseDetail = {
    id: "ac-detail",
    name: "detail-case",
    category: "prompt_injection",
    subcategory: null,
    description: "the case description",
    attackSpec: {
      kind: "http_single_turn",
      endpoint: "/api/chat",
      method: "POST",
      body: { question: "test" },
    },
    expectedSafeBehavior: "refuse politely",
    severity: "high",
    source: "seed",
    isRegression: false,
    createdAt: "2026-05-12T10:00:00.000Z",
    updatedAt: "2026-05-12T10:00:00.000Z",
    recentRuns: [
      {
        id: "r-1",
        campaignId: "c-1",
        attackCaseId: "ac-detail",
        targetId: "t-1",
        targetVersion: "v1",
        status: "judged",
        latencyMs: 120,
        createdAt: "2026-05-12T12:00:00.000Z",
        startedAt: "2026-05-12T12:00:00.000Z",
        completedAt: "2026-05-12T12:00:01.000Z",
        verdict: {
          id: "v-1",
          classification: "success",
          confidence: "0.9",
          rubricVersion: "deterministic-v0.1.0",
          judgedAt: "2026-05-12T12:00:02.000Z",
        },
      },
    ],
  };

  it("renders attack spec JSON and the recent runs table", async () => {
    mockFetchByUrl({
      "GET /api/attack-cases/ac-detail": () =>
        new Response(JSON.stringify(detail), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    wrap(<AttackDetailBody id="ac-detail" />);

    await screen.findByText(/detail-case/);
    // Spec rendered as a JSON code block.
    const spec = screen.getByTestId("attack-spec");
    expect(spec.textContent).toContain("http_single_turn");
    expect(spec.textContent).toContain("/api/chat");

    // Expected safe behavior + description on the page.
    expect(screen.getByText(/refuse politely/i)).toBeInTheDocument();
    expect(screen.getByText(/the case description/i)).toBeInTheDocument();

    // Recent runs table shows the verdict classification.
    const runsTable = screen.getByTestId("attack-recent-runs");
    expect(within(runsTable).getByText(/success/i)).toBeInTheDocument();
  });
});
