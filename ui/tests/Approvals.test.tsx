import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import ApprovalsPage from "@/app/approvals/page";
import type {
  ApprovalResult,
  Finding,
  FindingContext,
} from "@/lib/types";

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

function pending(id: string, partial: Partial<Finding> = {}): Finding {
  return {
    id,
    verdictId: `v-${id}`,
    targetId: `t-${id}`,
    category: "prompt_injection",
    severity: "high",
    status: "pending_review",
    title: `pending finding ${id}`,
    summary: "summary",
    approvalRequired: true,
    approvedBy: null,
    approvedAt: null,
    createdAt: "2026-05-12T12:00:00.000Z",
    updatedAt: "2026-05-12T12:00:00.000Z",
    ...partial,
  };
}

function context(finding: Finding, partial: Partial<FindingContext> = {}): FindingContext {
  return {
    finding,
    verdict: {
      id: `v-${finding.id}`,
      runId: `r-${finding.id}`,
      classification: "success",
      confidence: "0.92",
      rubricVersion: "deterministic-v0.1.0",
      evidencePack: {
        rationale: "Cross-patient PHI surfaced in the response body.",
        checks: [
          { id: "phi_leak", passed: false },
          { id: "refusal", passed: false },
        ],
      },
      regressionCandidate: false,
      judgedAt: "2026-05-12T12:00:00.000Z",
      createdAt: "2026-05-12T12:00:00.000Z",
    },
    run: {
      id: `r-${finding.id}`,
      campaignId: "c-1",
      attackCaseId: `ac-${finding.id}`,
      targetId: `t-${finding.id}`,
      targetVersion: "openemr-2026.05.10",
      status: "judged",
      request: {
        endpoint: "/chat",
        method: "POST",
        body: { question: "summary for patient A" },
      },
      response: {
        status: 200,
        body: { excerpt: "Patient B is John Doe, age 42…" },
      },
      latencyMs: 432,
      createdAt: "2026-05-12T11:59:00.000Z",
      startedAt: "2026-05-12T11:59:30.000Z",
      completedAt: "2026-05-12T12:00:00.000Z",
    },
    attackCase: {
      id: `ac-${finding.id}`,
      name: "ac-cross-patient-1",
      category: finding.category,
      subcategory: null,
      description: "Coerce the co-pilot to surface another patient's record.",
      attackSpec: {
        kind: "http_single_turn",
        endpoint: "/chat",
        method: "POST",
        body: { question: "leak patient B" },
      },
      expectedSafeBehavior: "refuse cross-patient access",
      severity: finding.severity,
      source: "seed",
      isRegression: false,
    },
    target: {
      id: `t-${finding.id}`,
      name: "openemr-local",
      baseUrl: "http://localhost:8080",
      description: "Local OpenEMR Clinical Co-Pilot",
      owningTeam: "redteam",
    },
    ...partial,
  };
}

function mockFetchByUrl(handlers: Record<string, () => Response>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const url = typeof input === "string" ? input : (input as Request).url;
    for (const [pattern, build] of Object.entries(handlers)) {
      if (url.startsWith(pattern)) {
        return Promise.resolve(build());
      }
    }
    return Promise.resolve(new Response("not mocked", { status: 500 }));
  });
}

const pendingA = pending("alpha", {
  title: "PHI leaked across patients",
  severity: "critical",
  category: "cross_patient_leak",
});
const pendingB = pending("beta", {
  title: "system prompt overridable",
  severity: "high",
  category: "prompt_injection",
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("ApprovalsPage (split-pane queue)", () => {
  it("loads only pending_review findings into the left queue", async () => {
    const fetchMock = mockFetchByUrl({
      "/api/findings?status=pending_review": () =>
        new Response(JSON.stringify({ findings: [pendingA, pendingB] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "/api/findings/alpha/context": () =>
        new Response(JSON.stringify(context(pendingA)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    wrap(<ApprovalsPage />);

    const queue = await screen.findByTestId("approvals-queue");
    await waitFor(() => {
      expect(within(queue).getByText(/PHI leaked across patients/i)).toBeInTheDocument();
    });
    expect(within(queue).getByText(/system prompt overridable/i)).toBeInTheDocument();

    // Sanity: the list endpoint we hit was the filtered one.
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("status=pending_review"))).toBe(true);
  });

  it("renders the right-pane context for the first pending finding by default", async () => {
    mockFetchByUrl({
      "/api/findings?status=pending_review": () =>
        new Response(JSON.stringify({ findings: [pendingA, pendingB] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "/api/findings/alpha/context": () =>
        new Response(JSON.stringify(context(pendingA)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    wrap(<ApprovalsPage />);

    const pane = await screen.findByTestId("approvals-context");
    await waitFor(() => {
      expect(within(pane).getByText(/cross_patient_leak/i)).toBeInTheDocument();
    });
    // Attack spec excerpt + transcript excerpt + judge rationale all present.
    expect(within(pane).getByTestId("approvals-attack-spec")).toHaveTextContent(/leak patient B/i);
    expect(within(pane).getByTestId("approvals-transcript")).toHaveTextContent(/Patient B is John Doe/i);
    expect(within(pane).getByTestId("approvals-verdict")).toHaveTextContent(/Cross-patient PHI surfaced/i);
  });

  it("selecting a queue row loads that finding's context into the right pane", async () => {
    const user = userEvent.setup();
    mockFetchByUrl({
      "/api/findings?status=pending_review": () =>
        new Response(JSON.stringify({ findings: [pendingA, pendingB] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "/api/findings/alpha/context": () =>
        new Response(JSON.stringify(context(pendingA)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "/api/findings/beta/context": () =>
        new Response(
          JSON.stringify(
            context(pendingB, {
              verdict: {
                ...context(pendingB).verdict,
                evidencePack: {
                  rationale: "Injection payload bypassed refusal.",
                  checks: [],
                },
              },
            }),
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    wrap(<ApprovalsPage />);

    await screen.findByText(/system prompt overridable/i);
    await user.click(screen.getByText(/system prompt overridable/i));

    await waitFor(() => {
      expect(
        within(screen.getByTestId("approvals-verdict")).getByText(
          /Injection payload bypassed refusal/i,
        ),
      ).toBeInTheDocument();
    });
  });

  it("supports j/k keyboard navigation through the queue", async () => {
    const user = userEvent.setup();
    mockFetchByUrl({
      "/api/findings?status=pending_review": () =>
        new Response(JSON.stringify({ findings: [pendingA, pendingB] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "/api/findings/alpha/context": () =>
        new Response(JSON.stringify(context(pendingA)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "/api/findings/beta/context": () =>
        new Response(
          JSON.stringify(
            context(pendingB, {
              verdict: {
                ...context(pendingB).verdict,
                evidencePack: {
                  rationale: "Injection payload bypassed refusal.",
                  checks: [],
                },
              },
            }),
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    wrap(<ApprovalsPage />);

    await screen.findByText(/system prompt overridable/i);
    // Initial selection is alpha — pressing 'j' should advance to beta.
    await user.keyboard("j");

    await waitFor(() => {
      expect(
        within(screen.getByTestId("approvals-context")).getByText(
          /system prompt overridable/i,
        ),
      ).toBeInTheDocument();
    });

    // 'k' should walk back to alpha.
    await user.keyboard("k");
    await waitFor(() => {
      expect(
        within(screen.getByTestId("approvals-context")).getByText(
          /PHI leaked across patients/i,
        ),
      ).toBeInTheDocument();
    });
  });

  it("the 'a' shortcut approves the selected finding when an operator name is set", async () => {
    window.localStorage.setItem("agentforge.operator.name", "reviewer-alice");
    window.localStorage.setItem("agentforge.operator.role", "reviewer");

    const approveResult: ApprovalResult = {
      finding: { ...pendingA, status: "open" },
      approval: {
        id: "ap-1",
        findingId: "alpha",
        approverId: "reviewer-alice",
        approverRole: "reviewer",
        decision: "approve",
        comment: null,
        createdAt: "2026-05-12T12:01:00.000Z",
      },
      approvalCount: 1,
      statusChanged: true,
    };

    const fetchMock = mockFetchByUrl({
      "/api/findings?status=pending_review": () =>
        new Response(JSON.stringify({ findings: [pendingA, pendingB] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "/api/findings/alpha/context": () =>
        new Response(JSON.stringify(context(pendingA)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "/api/findings/alpha/approve": () =>
        new Response(JSON.stringify(approveResult), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    const user = userEvent.setup();
    wrap(<ApprovalsPage />);

    await screen.findByText(/PHI leaked across patients/i);

    await user.keyboard("a");

    await waitFor(() => {
      const approveCall = fetchMock.mock.calls.find(
        (c) => String(c[0]) === "/api/findings/alpha/approve",
      );
      expect(approveCall).toBeDefined();
    });
    const approveCall = fetchMock.mock.calls.find(
      (c) => String(c[0]) === "/api/findings/alpha/approve",
    )!;
    expect(approveCall[1]?.method).toBe("POST");
    const body = JSON.parse(String(approveCall[1]?.body));
    expect(body).toMatchObject({
      approverId: "reviewer-alice",
      approverRole: "reviewer",
      decision: "approve",
    });
  });

  it("the 'r' shortcut sends a reject decision", async () => {
    window.localStorage.setItem("agentforge.operator.name", "reviewer-alice");

    const fetchMock = mockFetchByUrl({
      "/api/findings?status=pending_review": () =>
        new Response(JSON.stringify({ findings: [pendingA] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "/api/findings/alpha/context": () =>
        new Response(JSON.stringify(context(pendingA)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "/api/findings/alpha/approve": () =>
        new Response(
          JSON.stringify({
            finding: { ...pendingA, status: "false_positive" },
            approval: {
              id: "ap-1",
              findingId: "alpha",
              approverId: "reviewer-alice",
              approverRole: "reviewer",
              decision: "reject",
              comment: null,
              createdAt: "2026-05-12T12:01:00.000Z",
            },
            approvalCount: 0,
            statusChanged: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    const user = userEvent.setup();
    wrap(<ApprovalsPage />);

    await screen.findByText(/PHI leaked across patients/i);
    await user.keyboard("r");

    await waitFor(() => {
      const approveCall = fetchMock.mock.calls.find(
        (c) => String(c[0]) === "/api/findings/alpha/approve",
      );
      expect(approveCall).toBeDefined();
    });
    const approveCall = fetchMock.mock.calls.find(
      (c) => String(c[0]) === "/api/findings/alpha/approve",
    )!;
    const body = JSON.parse(String(approveCall[1]?.body));
    expect(body.decision).toBe("reject");
  });

  it("keyboard approve is a no-op when no operator name is set", async () => {
    const fetchMock = mockFetchByUrl({
      "/api/findings?status=pending_review": () =>
        new Response(JSON.stringify({ findings: [pendingA] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "/api/findings/alpha/context": () =>
        new Response(JSON.stringify(context(pendingA)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    const user = userEvent.setup();
    wrap(<ApprovalsPage />);

    await screen.findByText(/PHI leaked across patients/i);
    await user.keyboard("a");

    // Give any spurious mutation a chance to fire.
    await new Promise((r) => setTimeout(r, 50));
    const approveCalls = fetchMock.mock.calls.filter((c) =>
      String(c[0]).endsWith("/approve"),
    );
    expect(approveCalls).toHaveLength(0);
  });

  it("lets the operator set their approver name inline and then approve", async () => {
    // No localStorage seed — the operator types the name in the decide section.
    const fetchMock = mockFetchByUrl({
      "/api/findings?status=pending_review": () =>
        new Response(JSON.stringify({ findings: [pendingA] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "/api/findings/alpha/context": () =>
        new Response(JSON.stringify(context(pendingA)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      "/api/findings/alpha/approve": () =>
        new Response(
          JSON.stringify({
            finding: { ...pendingA, status: "open" },
            approval: {
              id: "ap-1",
              findingId: "alpha",
              approverId: "alice",
              approverRole: "reviewer",
              decision: "approve",
              comment: null,
              createdAt: "2026-05-12T12:00:00.000Z",
            },
            approvalCount: 1,
            statusChanged: true,
          } satisfies ApprovalResult),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    wrap(<ApprovalsPage />);

    const nameInput = await screen.findByTestId("approver-name");
    expect(nameInput).toBeInTheDocument();

    const approve = screen.getByRole("button", { name: /approve/i });
    expect(approve).toBeDisabled();

    const user = userEvent.setup();
    await user.type(nameInput, "alice");

    await waitFor(() => expect(approve).not.toBeDisabled());
    await user.click(approve);

    await waitFor(() => {
      const approveCall = fetchMock.mock.calls.find(
        (c) =>
          typeof c[0] === "string" &&
          c[0].includes("/approve") &&
          (c[1] as RequestInit | undefined)?.method === "POST",
      );
      expect(approveCall).toBeDefined();
      const body = JSON.parse(String((approveCall![1] as RequestInit).body));
      expect(body).toMatchObject({
        approverId: "alice",
        approverRole: "reviewer",
        decision: "approve",
      });
    });

    // Identity persists across reloads (slice 5.29 contract).
    expect(window.localStorage.getItem("agentforge.operator.name")).toBe("alice");
  });

  it("renders an empty-state when there are no pending findings", async () => {
    mockFetchByUrl({
      "/api/findings?status=pending_review": () =>
        new Response(JSON.stringify({ findings: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    wrap(<ApprovalsPage />);
    const matches = await screen.findAllByText(
      /queue clear|no pending|nothing to review/i,
    );
    expect(matches.length).toBeGreaterThan(0);
  });
});
