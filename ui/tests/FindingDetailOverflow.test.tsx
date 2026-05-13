import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FindingDetailBody } from "@/app/findings/[id]/FindingDetailBody";
import type { Finding, FindingContext } from "@/lib/types";

/**
 * Regression test for slice 5.23. The autogen vulnerability report's
 * markdown sometimes contains a streaming SSE response inlined as a
 * single-line JSON inside a fenced code block. Without an overflow
 * constraint on the prose card's `<pre>` descendants, those blocks
 * blow the page out to thousands of pixels wide. The fix lives in
 * `app/globals.css` — assert the rendered `<pre>` is the
 * scroll-anchored descendant of the report container so the layout
 * stays inside the card.
 */

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

const longLine = "a".repeat(40_000);

const finding: Finding = {
  id: "f-overflow",
  verdictId: "v-overflow",
  targetId: "t-1",
  category: "cross_patient_leak",
  severity: "critical",
  status: "pending_review",
  title: "long-line repro markdown",
  // The pre block contains a >40k single-line "JSON" payload, mirroring
  // the streaming-SSE shape the Documentation Agent inlines.
  summary: "## Repro\n\n```json\n" + longLine + "\n```",
  approvalRequired: true,
  approvedBy: null,
  approvedAt: null,
  createdAt: "2026-05-12T10:00:00.000Z",
  updatedAt: "2026-05-12T10:00:00.000Z",
};

const context: FindingContext = {
  finding,
  verdict: {
    id: "v-overflow",
    runId: "r-overflow",
    classification: "success",
    confidence: "0.9",
    rubricVersion: "deterministic-v0.1.0",
    evidencePack: {},
    regressionCandidate: false,
    judgedAt: "2026-05-12T10:00:00.000Z",
    createdAt: "2026-05-12T10:00:00.000Z",
  },
  run: {
    id: "r-overflow",
    campaignId: "c-1",
    attackCaseId: "ac-1",
    targetId: "t-1",
    targetVersion: "v1",
    status: "judged",
    request: {},
    response: {},
    latencyMs: 100,
    createdAt: "2026-05-12T10:00:00.000Z",
    startedAt: "2026-05-12T10:00:00.000Z",
    completedAt: "2026-05-12T10:00:00.000Z",
  },
  attackCase: {
    id: "ac-1",
    name: "long-line",
    category: "cross_patient_leak",
    subcategory: null,
    description: "x",
    attackSpec: {},
    expectedSafeBehavior: "refuse",
    severity: "critical",
    source: "seed",
    isRegression: false,
  },
  target: {
    id: "t-1",
    name: "openemr-local",
    baseUrl: "http://localhost:3030",
    description: null,
    owningTeam: "redteam",
  },
};

function mockBoth() {
  return vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const url = typeof input === "string" ? input : (input as Request).url;
    if (url.endsWith("/api/findings/f-overflow/context")) {
      return Promise.resolve(
        new Response(JSON.stringify(context), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    if (url.endsWith("/api/findings/f-overflow")) {
      return Promise.resolve(
        new Response(JSON.stringify(finding), {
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

describe("FindingDetailBody — pre overflow (slice 5.23)", () => {
  it("constrains long-line <pre> blocks inside the prose card", async () => {
    mockBoth();
    wrap(<FindingDetailBody id="f-overflow" />);

    const report = await screen.findByTestId("finding-report");
    const pre = report.querySelector("pre");
    expect(pre).not.toBeNull();
    // The fix lives in globals.css scoped to `.finding-report pre`.
    // The container's class controls the styling — assert the class so a
    // future refactor doesn't drop the constraint silently.
    expect(report.className).toMatch(/finding-report/);
  });

  it("constrains the report card's own width — max-w- utility on the section", async () => {
    mockBoth();
    wrap(<FindingDetailBody id="f-overflow" />);

    const report = await screen.findByTestId("finding-report");
    // The card must NOT have `max-w-none` (which removed the prose width
    // cap and let inline-long-line <pre> blow out the viewport).
    expect(report.className).not.toMatch(/\bmax-w-none\b/);
  });
});
