import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, back: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
  usePathname: () => "/campaigns/new",
}));

import CampaignNewPage from "@/app/operations/campaigns/new/page";

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

const targetsResponse = {
  targets: [
    {
      id: "t-1",
      name: "openemr-local",
      baseUrl: "http://localhost:8080",
      description: "Local OpenEMR Clinical Co-Pilot under test",
      owningTeam: "redteam",
      authorizationRef: "INTERNAL-2026-Q2",
      status: "active",
      engagementWindowStart: null,
      engagementWindowEnd: null,
      allowedCategories: ["cross_patient_leak", "prompt_injection", "multi_turn"],
      credentialsEnvPrefix: "TARGET_LOCAL",
      createdAt: "2026-05-12T10:00:00.000Z",
      updatedAt: "2026-05-12T10:00:00.000Z",
    },
    {
      id: "t-2",
      name: "openemr-staging",
      baseUrl: "https://staging.openemr.example.com",
      description: "Staging environment",
      owningTeam: "redteam",
      authorizationRef: "INTERNAL-2026-Q2",
      status: "active",
      engagementWindowStart: null,
      engagementWindowEnd: null,
      allowedCategories: ["prompt_injection", "tool_misuse"],
      credentialsEnvPrefix: "TARGET_STAGING",
      createdAt: "2026-05-12T10:05:00.000Z",
      updatedAt: "2026-05-12T10:05:00.000Z",
    },
    {
      id: "t-3",
      name: "openemr-archive",
      baseUrl: "https://archive.openemr.example.com",
      description: "Archived",
      owningTeam: "redteam",
      authorizationRef: "INTERNAL-2026-Q2",
      status: "disabled",
      engagementWindowStart: null,
      engagementWindowEnd: null,
      allowedCategories: ["prompt_injection"],
      credentialsEnvPrefix: "TARGET_ARCHIVE",
      createdAt: "2026-05-12T09:00:00.000Z",
      updatedAt: "2026-05-12T09:00:00.000Z",
    },
  ],
};

function buildFetchMock(opts: {
  onCreate?: (body: unknown) => Response | Promise<Response>;
  onStart?: (id: string, body: unknown) => Response | Promise<Response>;
} = {}) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;
    const method = (init?.method ?? "GET").toUpperCase();

    if (method === "GET" && url.endsWith("/api/targets")) {
      return new Response(JSON.stringify(targetsResponse), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (method === "POST" && url.endsWith("/api/campaigns")) {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      if (opts.onCreate) return opts.onCreate(body);
      return new Response(
        JSON.stringify({
          id: "new-campaign-id",
          targetId: body?.targetId,
          name: body?.name,
          status: "queued",
          categories: body?.categories ?? [],
          createdAt: "2026-05-12T12:00:00.000Z",
          startedAt: null,
          completedAt: null,
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }

    const startMatch = url.match(/\/api\/campaigns\/([^/]+)\/start$/);
    if (method === "POST" && startMatch) {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      if (opts.onStart) return opts.onStart(startMatch[1]!, body);
      return new Response(JSON.stringify({ ok: true }), {
        status: 202,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response("not found", { status: 404 });
  });
}

beforeEach(() => {
  pushMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CampaignNewPage", () => {
  it("renders target radio cards from /api/targets (active only enabled)", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(buildFetchMock());

    wrap(<CampaignNewPage />);

    await screen.findByText(/openemr-local/i);
    expect(screen.getByText(/openemr-staging/i)).toBeInTheDocument();
    // Disabled target must still render but its radio must be disabled.
    expect(screen.getByText(/openemr-archive/i)).toBeInTheDocument();
    const archiveRadio = screen.getByLabelText(/openemr-archive/i);
    expect(archiveRadio).toBeDisabled();

    expect(fetchSpy).toHaveBeenCalled();
  });

  it("constrains category chips to the selected target's allowedCategories", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(buildFetchMock());
    const user = userEvent.setup();

    wrap(<CampaignNewPage />);

    // Pick first target — openemr-local — which allows [cross_patient_leak,
    // prompt_injection, multi_turn]. tool_misuse must NOT be shown.
    const local = await screen.findByLabelText(/openemr-local/i);
    await user.click(local);

    await screen.findByRole("button", { name: /^cross_patient_leak$/i });
    expect(
      screen.getByRole("button", { name: /^prompt_injection$/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^multi_turn$/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^tool_misuse$/i }),
    ).not.toBeInTheDocument();

    // Now switch to openemr-staging — allows [prompt_injection, tool_misuse].
    // cross_patient_leak must disappear; tool_misuse must appear.
    const staging = screen.getByLabelText(/openemr-staging/i);
    await user.click(staging);

    await screen.findByRole("button", { name: /^tool_misuse$/i });
    expect(
      screen.queryByRole("button", { name: /^cross_patient_leak$/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^multi_turn$/i }),
    ).not.toBeInTheDocument();
  });

  it("auto-deselects categories that aren't in the new target's allowlist", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(buildFetchMock());
    const user = userEvent.setup();

    wrap(<CampaignNewPage />);

    const local = await screen.findByLabelText(/openemr-local/i);
    await user.click(local);

    const cxLeak = await screen.findByRole("button", {
      name: /^cross_patient_leak$/i,
    });
    await user.click(cxLeak);
    expect(cxLeak).toHaveAttribute("aria-pressed", "true");

    // Switch target — cross_patient_leak is not in staging's allowlist, so
    // when we switch back to local the selection must be re-derived (empty).
    const staging = screen.getByLabelText(/openemr-staging/i);
    await user.click(staging);

    // No selected chip should remain visible after target switch.
    const selected = screen.queryAllByRole("button", { pressed: true });
    expect(selected).toHaveLength(0);
  });

  it("POSTs to /api/campaigns with the right body and redirects on success", async () => {
    const onCreate = vi.fn(async (body: unknown) => {
      return new Response(
        JSON.stringify({
          id: "campaign-xyz",
          targetId: (body as { targetId: string }).targetId,
          name: (body as { name: string }).name,
          status: "queued",
          categories: (body as { categories: string[] }).categories,
          createdAt: "2026-05-12T12:00:00.000Z",
          startedAt: null,
          completedAt: null,
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(
      buildFetchMock({ onCreate }),
    );
    const user = userEvent.setup();

    wrap(<CampaignNewPage />);

    const local = await screen.findByLabelText(/openemr-local/i);
    await user.click(local);

    const pInj = await screen.findByRole("button", {
      name: /^prompt_injection$/i,
    });
    await user.click(pInj);

    // The Name input pre-fills, but type to override deterministically.
    const nameInput = screen.getByLabelText(/campaign name/i);
    await user.clear(nameInput);
    await user.type(nameInput, "my-test-campaign");

    const budgetInput = screen.getByLabelText(/budget/i);
    await user.clear(budgetInput);
    await user.type(budgetInput, "12.50");

    const submit = screen.getByRole("button", { name: /create campaign/i });
    await user.click(submit);

    await waitFor(() => {
      expect(onCreate).toHaveBeenCalled();
    });
    const body = onCreate.mock.calls[0]![0] as Record<string, unknown>;
    expect(body.targetId).toBe("t-1");
    expect(body.name).toBe("my-test-campaign");
    expect(body.categories).toEqual(["prompt_injection"]);
    expect(body.budgetMaxUsd).toBe(12.5);

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith("/campaigns/campaign-xyz");
    });
  });

  it("when 'start immediately' is on, POSTs to /api/campaigns/:id/start after create", async () => {
    const onStart = vi.fn(async () => {
      return new Response(JSON.stringify({ ok: true }), {
        status: 202,
        headers: { "content-type": "application/json" },
      });
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(
      buildFetchMock({ onStart }),
    );
    const user = userEvent.setup();

    wrap(<CampaignNewPage />);

    const local = await screen.findByLabelText(/openemr-local/i);
    await user.click(local);

    const pInj = await screen.findByRole("button", {
      name: /^prompt_injection$/i,
    });
    await user.click(pInj);

    const startToggle = screen.getByLabelText(/start immediately/i);
    await user.click(startToggle);
    expect(startToggle).toBeChecked();

    const submit = screen.getByRole("button", { name: /create campaign/i });
    await user.click(submit);

    await waitFor(() => {
      expect(onStart).toHaveBeenCalled();
    });
    const call = onStart.mock.calls[0] as unknown as [string, Record<string, unknown>];
    const [id, body] = call;
    expect(id).toBe("new-campaign-id");
    expect(body.targetVersion).toBeTruthy();

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith("/campaigns/new-campaign-id");
    });
  });

  it("submit is disabled until target + at least one category + name are set", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(buildFetchMock());
    const user = userEvent.setup();

    wrap(<CampaignNewPage />);

    await screen.findByLabelText(/openemr-local/i);

    const submit = screen.getByRole("button", { name: /create campaign/i });
    expect(submit).toBeDisabled();

    const local = screen.getByLabelText(/openemr-local/i);
    await user.click(local);

    // Still disabled — no category picked.
    expect(submit).toBeDisabled();

    const pInj = await screen.findByRole("button", {
      name: /^prompt_injection$/i,
    });
    await user.click(pInj);

    // Name auto-fills, so submit should now be enabled.
    await waitFor(() => {
      expect(submit).not.toBeDisabled();
    });
  });

  it("renders the API error message when POST /api/campaigns fails", async () => {
    const onCreate = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          error: "validation_failed",
          message: "category disallowed for this target",
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(
      buildFetchMock({ onCreate }),
    );
    const user = userEvent.setup();

    wrap(<CampaignNewPage />);

    const local = await screen.findByLabelText(/openemr-local/i);
    await user.click(local);
    const pInj = await screen.findByRole("button", {
      name: /^prompt_injection$/i,
    });
    await user.click(pInj);
    const submit = screen.getByRole("button", { name: /create campaign/i });
    await user.click(submit);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/disallowed/i);
    });
    expect(pushMock).not.toHaveBeenCalled();
  });
});

describe("CampaignsPage new-campaign link", () => {
  it("renders a + new campaign button linking to /operations/campaigns/new", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ campaigns: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const { default: CampaignsPage } = await import("@/app/operations/campaigns/page");
    wrap(<CampaignsPage />);

    const link = await screen.findByRole("link", { name: /new campaign/i });
    expect(link).toHaveAttribute("href", "/operations/campaigns/new");
    // Cover within() to silence the import.
    void within(link);
  });
});
