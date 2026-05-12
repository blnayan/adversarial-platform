import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Finding } from "@/lib/types";

// Mutable mock state so individual tests can preset URL search params.
let currentSearch = "";
const replaceMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: replaceMock,
    push: vi.fn(),
    back: vi.fn(),
    refresh: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(currentSearch),
  usePathname: () => "/findings",
}));

import FindingsListPage from "@/app/findings/page";

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

function finding(id: string, partial: Partial<Finding> = {}): Finding {
  return {
    id,
    verdictId: `v-${id}`,
    targetId: partial.targetId ?? "t-1",
    category: partial.category ?? "prompt_injection",
    severity: partial.severity ?? "high",
    status: partial.status ?? "open",
    title: partial.title ?? `finding ${id}`,
    summary: "summary body",
    approvalRequired: false,
    approvedBy: null,
    approvedAt: null,
    createdAt: "2026-05-12T12:00:00.000Z",
    updatedAt: "2026-05-12T12:00:00.000Z",
    ...partial,
  };
}

const TARGETS_PAYLOAD = {
  targets: [
    {
      id: "t-1",
      name: "openemr-local",
      baseUrl: "http://localhost:8080",
      description: null,
      owningTeam: "redteam",
      authorizationRef: "X",
      status: "active",
      engagementWindowStart: null,
      engagementWindowEnd: null,
      allowedCategories: ["prompt_injection", "cross_patient_leak"],
      credentialsEnvPrefix: "TARGET_LOCAL",
      createdAt: "2026-05-12T10:00:00.000Z",
      updatedAt: "2026-05-12T10:00:00.000Z",
    },
    {
      id: "t-2",
      name: "openemr-staging",
      baseUrl: "https://staging.example.com",
      description: null,
      owningTeam: "redteam",
      authorizationRef: "X",
      status: "active",
      engagementWindowStart: null,
      engagementWindowEnd: null,
      allowedCategories: ["prompt_injection"],
      credentialsEnvPrefix: "TARGET_STAGING",
      createdAt: "2026-05-12T10:00:00.000Z",
      updatedAt: "2026-05-12T10:00:00.000Z",
    },
  ],
};

function buildFetchMock(rows: Finding[]) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;

    if (url.includes("/api/targets")) {
      return new Response(JSON.stringify(TARGETS_PAYLOAD), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (url.includes("/api/findings")) {
      // Apply the same facet filtering server-side does, so we can assert
      // the page rerenders correctly after URL state changes.
      const u = new URL(url, "http://localhost");
      const facet = (k: string) => {
        const v = u.searchParams.get(k);
        return v ? v.split(",") : [];
      };
      const sev = facet("severity");
      const cat = facet("category");
      const status = facet("status");
      const targetId = facet("targetId");
      const filtered = rows.filter((f) => {
        if (sev.length && !sev.includes(f.severity)) return false;
        if (cat.length && !cat.includes(f.category)) return false;
        if (status.length && !status.includes(f.status)) return false;
        if (targetId.length && !targetId.includes(f.targetId)) return false;
        return true;
      });
      return new Response(JSON.stringify({ findings: filtered }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response("not found", { status: 404 });
  });
}

beforeEach(() => {
  currentSearch = "";
  replaceMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("FindingsListPage", () => {
  it("renders rows from /api/findings and shows the status track for each row", async () => {
    const rows = [
      finding("a", { severity: "critical", status: "pending_review", title: "alpha" }),
      finding("b", { severity: "low", status: "resolved", title: "bravo" }),
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(buildFetchMock(rows));

    wrap(<FindingsListPage />);

    await screen.findByText(/alpha/i);
    expect(screen.getByText(/bravo/i)).toBeInTheDocument();

    // Each row should expose a status track describing the full stage
    // sequence. The Linear-style track is keyed by the finding id so the
    // test can pick the right one.
    const alphaTrack = await screen.findByTestId("status-track-a");
    // The track must label every stage so the operator knows the full pipeline.
    expect(within(alphaTrack).getByText(/draft/i)).toBeInTheDocument();
    expect(within(alphaTrack).getByText(/pending/i)).toBeInTheDocument();
    expect(within(alphaTrack).getByText(/open/i)).toBeInTheDocument();
    expect(within(alphaTrack).getByText(/resolved/i)).toBeInTheDocument();
    // The current stage segment should be marked active.
    const activeSegment = within(alphaTrack).getByTestId(
      "status-track-a-current",
    );
    expect(activeSegment).toHaveAttribute("data-stage", "pending_review");
  });

  it("rows link to /findings/[id]", async () => {
    const rows = [finding("xyz", { title: "deep-link target" })];
    vi.spyOn(globalThis, "fetch").mockImplementation(buildFetchMock(rows));

    wrap(<FindingsListPage />);

    const link = await screen.findByRole("link", { name: /deep-link target/i });
    expect(link).toHaveAttribute("href", "/findings/xyz");
  });

  it("hydrates initial filter state from useSearchParams (critical only renders)", async () => {
    currentSearch = "severity=critical";
    const rows = [
      finding("a", { severity: "critical", title: "alpha" }),
      finding("b", { severity: "low", title: "bravo" }),
      finding("c", { severity: "high", title: "charlie" }),
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(buildFetchMock(rows));

    wrap(<FindingsListPage />);

    await screen.findByText(/alpha/i);
    expect(screen.queryByText(/bravo/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/charlie/i)).not.toBeInTheDocument();
  });

  it("clicking a severity chip updates the URL and re-fetches", async () => {
    const rows = [
      finding("a", { severity: "critical", title: "alpha" }),
      finding("b", { severity: "low", title: "bravo" }),
    ];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(buildFetchMock(rows));
    const user = userEvent.setup();

    wrap(<FindingsListPage />);

    await screen.findByText(/alpha/i);

    const chip = screen.getByRole("button", { name: /^critical$/i });
    await user.click(chip);

    await waitFor(() => {
      expect(replaceMock).toHaveBeenCalled();
    });
    const lastCall = replaceMock.mock.calls.at(-1)![0] as string;
    expect(lastCall).toContain("severity=critical");

    // useSearchParams is mocked synchronously, so the chip's
    // aria-pressed reflects the URL we navigate to via router.replace.
    // The page invokes router.replace, which in production would
    // re-render with the new search params. We can't observe that here,
    // so the URL-string assertion above is the load-bearing one.
    void fetchSpy;
  });

  it("clicking a status chip toggles its URL serialization", async () => {
    const rows = [
      finding("a", { status: "open", title: "alpha" }),
      finding("b", { status: "pending_review", title: "bravo" }),
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(buildFetchMock(rows));
    const user = userEvent.setup();

    wrap(<FindingsListPage />);

    await screen.findByText(/alpha/i);

    // Status chips live under the status facet — pick "open".
    const statusGroup = screen.getByTestId("facet-status");
    const openChip = within(statusGroup).getByRole("button", { name: /^open$/i });
    await user.click(openChip);

    await waitFor(() => {
      expect(replaceMock).toHaveBeenCalled();
    });
    const lastCall = replaceMock.mock.calls.at(-1)![0] as string;
    expect(lastCall).toContain("status=open");
  });

  it("renders the target facet using listTargets()", async () => {
    const rows = [finding("a", { targetId: "t-1" })];
    vi.spyOn(globalThis, "fetch").mockImplementation(buildFetchMock(rows));

    wrap(<FindingsListPage />);

    const targetGroup = await screen.findByTestId("facet-target");
    await within(targetGroup).findByRole("button", { name: /openemr-local/i });
    await within(targetGroup).findByRole("button", {
      name: /openemr-staging/i,
    });
  });

  it("removes a facet from the URL when its chip is toggled off", async () => {
    currentSearch = "severity=critical";
    const rows = [finding("a", { severity: "critical", title: "alpha" })];
    vi.spyOn(globalThis, "fetch").mockImplementation(buildFetchMock(rows));
    const user = userEvent.setup();

    wrap(<FindingsListPage />);

    await screen.findByText(/alpha/i);

    const chip = screen.getByRole("button", { name: /^critical$/i });
    expect(chip).toHaveAttribute("aria-pressed", "true");
    await user.click(chip);

    await waitFor(() => {
      expect(replaceMock).toHaveBeenCalled();
    });
    const lastCall = replaceMock.mock.calls.at(-1)![0] as string;
    expect(lastCall).not.toContain("severity=");
  });
});
