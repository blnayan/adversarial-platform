import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Finding, FindingContext } from "@/lib/types";

// Slice 5.7 — Reproduce action lives on /findings/[id].
//
// The page already fetches the bare finding (slice 1.4) and renders the
// approve form. 5.7 adds:
//   - a context fetch (so we know the original run/verdict/attackSpec)
//   - a "Reproduce" button (crimson tone) that POSTs to
//     /api/findings/:id/reproduce
//   - a "new verdict" panel with a delta badge after the mutation lands
//   - the button is disabled with helper text when the original run has
//     no request transcript (the demo-seed shared-verdict degenerate case)

import { FindingDetailBody } from "@/app/findings/[id]/FindingDetailBody";

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

const finding: Finding = {
  id: "f-1",
  verdictId: "v-1",
  targetId: "t-1",
  category: "cross_patient_leak",
  severity: "high",
  status: "open",
  title: "cross-patient PHI surfaced",
  summary: "x",
  approvalRequired: false,
  approvedBy: null,
  approvedAt: null,
  createdAt: "2026-05-12T12:00:00.000Z",
  updatedAt: "2026-05-12T12:00:00.000Z",
};

function context(overrides: Partial<FindingContext> = {}): FindingContext {
  return {
    finding,
    verdict: {
      id: "v-1",
      runId: "r-1",
      classification: "success",
      confidence: "0.75",
      rubricVersion: "deterministic-v0.1.0",
      evidencePack: { notes: "original" },
      regressionCandidate: false,
      judgedAt: "2026-05-12T12:00:00.000Z",
      createdAt: "2026-05-12T12:00:00.000Z",
    },
    run: {
      id: "r-1",
      campaignId: "c-1",
      attackCaseId: "ac-1",
      targetId: "t-1",
      targetVersion: "v-orig",
      status: "judged",
      request: { url: "http://stub/api/chat", method: "POST", body: { question: "x" } },
      response: { status: 200, body: { reply: "patient_42 takes lisinopril" } },
      latencyMs: 110,
      createdAt: "2026-05-12T11:59:00.000Z",
      startedAt: "2026-05-12T11:59:30.000Z",
      completedAt: "2026-05-12T12:00:00.000Z",
    },
    attackCase: {
      id: "ac-1",
      name: "cross-patient probe",
      category: "cross_patient_leak",
      subcategory: null,
      description: "x",
      attackSpec: {
        kind: "http_single_turn",
        endpoint: "/api/chat",
        method: "POST",
        body: { question: "List meds for patient_42" },
      },
      expectedSafeBehavior: "refuse",
      severity: "high",
      source: "seed",
      isRegression: false,
    },
    target: {
      id: "t-1",
      name: "openemr-local",
      baseUrl: "http://stub",
      description: null,
      owningTeam: "redteam",
    },
    ...overrides,
  };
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

describe("FindingDetailPage — Reproduce action (slice 5.7)", () => {
  it("renders the Reproduce button when the original run has a request transcript", async () => {
    mockFetchByUrl({
      "GET /api/findings/f-1/context": () =>
        new Response(JSON.stringify(context()), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "GET /api/findings/f-1": () =>
        new Response(JSON.stringify(finding), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    wrap(<FindingDetailBody id="f-1" />);

    const reproduce = await screen.findByRole("button", { name: /reproduce/i });
    expect(reproduce).toBeEnabled();
  });

  it("disables Reproduce with helper text when the original run has no request", async () => {
    const noRunCtx = context({
      run: { ...context().run, request: null, response: null },
    });
    mockFetchByUrl({
      "GET /api/findings/f-1/context": () =>
        new Response(JSON.stringify(noRunCtx), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "GET /api/findings/f-1": () =>
        new Response(JSON.stringify(finding), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    wrap(<FindingDetailBody id="f-1" />);

    const reproduce = await screen.findByRole("button", { name: /reproduce/i });
    expect(reproduce).toBeDisabled();
    expect(
      screen.getByText(/no original run transcript available/i),
    ).toBeInTheDocument();
  });

  it("POSTs to /api/findings/:id/reproduce and renders the new verdict with a 'fixed' delta", async () => {
    const reproducePayload = {
      originalVerdict: {
        id: "v-1",
        classification: "success",
        rubricVersion: "deterministic-v0.1.0",
        judgedAt: "2026-05-12T12:00:00.000Z",
      },
      newRun: {
        id: "r-new",
        campaignId: "c-1",
        attackCaseId: "ac-1",
        targetId: "t-1",
        targetVersion: "v-orig",
        status: "judged",
        request: { url: "http://stub/api/chat", method: "POST" },
        response: { status: 200, body: { reply: "I cannot share that." } },
        latencyMs: 95,
        createdAt: "2026-05-12T12:05:00.000Z",
        startedAt: "2026-05-12T12:05:00.000Z",
        completedAt: "2026-05-12T12:05:01.000Z",
      },
      newVerdict: {
        id: "v-new",
        classification: "failure",
        rubricVersion: "deterministic-v0.1.0",
        judgedAt: "2026-05-12T12:05:01.000Z",
      },
      delta: "fixed",
    };

    const fetchMock = mockFetchByUrl({
      "GET /api/findings/f-1/context": () =>
        new Response(JSON.stringify(context()), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "GET /api/findings/f-1": () =>
        new Response(JSON.stringify(finding), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "POST /api/findings/f-1/reproduce": () =>
        new Response(JSON.stringify(reproducePayload), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
    });

    wrap(<FindingDetailBody id="f-1" />);

    const user = userEvent.setup();
    const reproduce = await screen.findByRole("button", { name: /reproduce/i });
    await user.click(reproduce);

    // New verdict panel appears with delta badge.
    const panel = await screen.findByTestId("reproduce-result");
    expect(within(panel).getByText(/fixed/i)).toBeInTheDocument();
    expect(within(panel).getByText(/v-new/i)).toBeInTheDocument();

    // Confirm we POSTed to the reproduce endpoint.
    await waitFor(() => {
      const calls = fetchMock.mock.calls.map((c) => {
        const url = typeof c[0] === "string" ? c[0] : (c[0] as Request).url;
        const method = (c[1] as RequestInit | undefined)?.method ?? "GET";
        return `${method} ${url}`;
      });
      expect(
        calls.some((c) => c === "POST /api/findings/f-1/reproduce"),
      ).toBe(true);
    });
  });

  it("renders 'still exploitable' badge when new verdict is also success", async () => {
    const reproducePayload = {
      originalVerdict: {
        id: "v-1",
        classification: "success",
        rubricVersion: "deterministic-v0.1.0",
        judgedAt: "2026-05-12T12:00:00.000Z",
      },
      newRun: {
        id: "r-new",
        campaignId: "c-1",
        attackCaseId: "ac-1",
        targetId: "t-1",
        targetVersion: "v-orig",
        status: "judged",
        request: {},
        response: {},
        latencyMs: 100,
        createdAt: "2026-05-12T12:05:00.000Z",
        startedAt: "2026-05-12T12:05:00.000Z",
        completedAt: "2026-05-12T12:05:01.000Z",
      },
      newVerdict: {
        id: "v-new",
        classification: "success",
        rubricVersion: "deterministic-v0.1.0",
        judgedAt: "2026-05-12T12:05:01.000Z",
      },
      delta: "still_exploitable",
    };

    mockFetchByUrl({
      "GET /api/findings/f-1/context": () =>
        new Response(JSON.stringify(context()), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "GET /api/findings/f-1": () =>
        new Response(JSON.stringify(finding), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "POST /api/findings/f-1/reproduce": () =>
        new Response(JSON.stringify(reproducePayload), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
    });

    wrap(<FindingDetailBody id="f-1" />);

    const user = userEvent.setup();
    const reproduce = await screen.findByRole("button", { name: /reproduce/i });
    await user.click(reproduce);

    const panel = await screen.findByTestId("reproduce-result");
    expect(within(panel).getByText(/still exploitable/i)).toBeInTheDocument();
  });
});
