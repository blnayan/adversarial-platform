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
  usePathname: () => "/coverage",
}));

import CoveragePage from "@/app/operations/coverage/page";

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

const TARGETS = [
  {
    id: "tgt-a",
    name: "openemr-local",
    allowedCategories: ["prompt_injection", "cross_patient_leak"],
  },
  {
    id: "tgt-b",
    name: "openemr-staging",
    allowedCategories: ["prompt_injection", "tool_misuse"],
  },
];

const CATEGORIES = [
  "cross_patient_leak",
  "prompt_injection",
  "multi_turn",
  "tool_misuse",
  "cost_amplification",
  "identity_role",
];

function payload() {
  return {
    targets: TARGETS,
    categories: CATEGORIES,
    cells: [
      // tgt-a × prompt_injection: exploit found
      {
        targetId: "tgt-a",
        category: "prompt_injection",
        attempts: 5,
        successes: 2,
        latestJudgedAt: "2026-05-12T12:00:00.000Z",
        allowedHere: true,
      },
      // tgt-a × cross_patient_leak: covered, defended
      {
        targetId: "tgt-a",
        category: "cross_patient_leak",
        attempts: 3,
        successes: 0,
        latestJudgedAt: "2026-05-12T12:01:00.000Z",
        allowedHere: true,
      },
      // tgt-a × multi_turn: out of scope
      {
        targetId: "tgt-a",
        category: "multi_turn",
        attempts: 0,
        successes: 0,
        latestJudgedAt: null,
        allowedHere: false,
      },
      // tgt-b × prompt_injection: untested but allowed
      {
        targetId: "tgt-b",
        category: "prompt_injection",
        attempts: 0,
        successes: 0,
        latestJudgedAt: null,
        allowedHere: true,
      },
      // tgt-b × tool_misuse: allowed, untested
      {
        targetId: "tgt-b",
        category: "tool_misuse",
        attempts: 0,
        successes: 0,
        latestJudgedAt: null,
        allowedHere: true,
      },
    ].concat(
      // Fill all other cells with out-of-scope.
      TARGETS.flatMap((t) =>
        CATEGORIES.filter(
          (c) =>
            !(
              (t.id === "tgt-a" &&
                ["prompt_injection", "cross_patient_leak", "multi_turn"].includes(
                  c,
                )) ||
              (t.id === "tgt-b" && ["prompt_injection", "tool_misuse"].includes(c))
            ),
        ).map((c) => ({
          targetId: t.id,
          category: c,
          attempts: 0,
          successes: 0,
          latestJudgedAt: null,
          allowedHere: t.allowedCategories.includes(c),
        })),
      ),
    ),
    generatedAt: "2026-05-12T12:30:00.000Z",
  };
}

function mockCoverageFetch() {
  return vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const url = typeof input === "string" ? input : (input as Request).url;
    if (url.endsWith("/api/coverage")) {
      return Promise.resolve(
        new Response(JSON.stringify(payload()), {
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

describe("CoveragePage (slice 5.9)", () => {
  it("renders a matrix with rows = categories and columns = targets", async () => {
    mockCoverageFetch();
    wrap(<CoveragePage />);

    // Wait for at least one target column header.
    await screen.findByText(/openemr-local/);
    expect(screen.getByText(/openemr-staging/)).toBeInTheDocument();

    // All canonical categories rendered as row labels.
    for (const cat of CATEGORIES) {
      expect(screen.getAllByText(new RegExp(cat)).length).toBeGreaterThan(0);
    }
  });

  it("classifies cells: exploit / defended / untested / out-of-scope", async () => {
    mockCoverageFetch();
    wrap(<CoveragePage />);

    await screen.findByText(/openemr-local/);

    const exploit = screen.getByTestId("cell-tgt-a-prompt_injection");
    expect(exploit).toHaveAttribute("data-state", "exploit");
    // Counts overlaid as attempts/successes.
    expect(within(exploit).getByText("2/5")).toBeInTheDocument();

    const defended = screen.getByTestId("cell-tgt-a-cross_patient_leak");
    expect(defended).toHaveAttribute("data-state", "defended");
    expect(within(defended).getByText("0/3")).toBeInTheDocument();

    const oos = screen.getByTestId("cell-tgt-a-multi_turn");
    expect(oos).toHaveAttribute("data-state", "out_of_scope");

    const untested = screen.getByTestId("cell-tgt-b-prompt_injection");
    expect(untested).toHaveAttribute("data-state", "untested");
  });

  it("cell click navigates to /findings?targetId=...&category=...", async () => {
    mockCoverageFetch();
    wrap(<CoveragePage />);

    await screen.findByText(/openemr-local/);
    const exploitCell = screen.getByTestId("cell-tgt-a-prompt_injection");
    const link = exploitCell.closest("a") ?? within(exploitCell).getByRole("link");
    expect(link).toHaveAttribute(
      "href",
      "/findings?targetId=tgt-a&category=prompt_injection",
    );
  });

  it("renders a 'seed campaign here' link per cell pointing at the wizard pre-filled", async () => {
    mockCoverageFetch();
    wrap(<CoveragePage />);

    await screen.findByText(/openemr-local/);
    const seed = screen.getByTestId("seed-campaign-tgt-a-prompt_injection");
    expect(seed).toHaveAttribute(
      "href",
      "/operations/campaigns/new?targetId=tgt-a&category=prompt_injection",
    );
  });

  it("renders a graceful empty state when the API returns zero targets", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            targets: [],
            categories: CATEGORIES,
            cells: [],
            generatedAt: "2026-05-12T12:30:00.000Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    wrap(<CoveragePage />);

    await screen.findByText(/no targets/i);
  });
});

describe("Campaign wizard URL pre-fill (slice 5.9)", () => {
  it("reads ?targetId and ?category from the URL and pre-selects them", async () => {
    // Wire navigation mock with URL params before importing.
    vi.resetModules();
    vi.doMock("next/navigation", () => ({
      useRouter: () => ({
        push: vi.fn(),
        back: vi.fn(),
        refresh: vi.fn(),
      }),
      useSearchParams: () =>
        new URLSearchParams("targetId=t-1&category=prompt_injection"),
      usePathname: () => "/campaigns/new",
    }));

    const targetsResponse = {
      targets: [
        {
          id: "t-1",
          name: "openemr-local",
          baseUrl: "http://localhost:8080",
          description: null,
          owningTeam: "redteam",
          authorizationRef: "INTERNAL",
          status: "active",
          engagementWindowStart: null,
          engagementWindowEnd: null,
          allowedCategories: ["prompt_injection", "cross_patient_leak"],
          credentialsEnvPrefix: "TARGET_LOCAL",
          createdAt: "2026-05-12T10:00:00.000Z",
          updatedAt: "2026-05-12T10:00:00.000Z",
        },
      ],
    };
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = typeof input === "string" ? input : (input as Request).url;
      if (url.endsWith("/api/targets")) {
        return Promise.resolve(
          new Response(JSON.stringify(targetsResponse), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response("not mocked", { status: 500 }));
    });

    const { default: CampaignNewPage } = await import(
      "@/app/operations/campaigns/new/page"
    );
    wrap(<CampaignNewPage />);

    // The target should already be selected (radio checked).
    const radio = await screen.findByLabelText(/openemr-local/i);
    expect(radio).toBeChecked();

    // The category chip should already be active (aria-pressed).
    const chip = await screen.findByRole("button", {
      name: /^prompt_injection$/i,
    });
    expect(chip).toHaveAttribute("aria-pressed", "true");
  });
});
