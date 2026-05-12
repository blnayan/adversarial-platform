import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
  usePathname: () => "/targets",
}));

import TargetsPage from "@/app/targets/page";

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
      allowedCategories: ["cross_patient_leak", "prompt_injection"],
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
      status: "disabled",
      engagementWindowStart: null,
      engagementWindowEnd: null,
      allowedCategories: ["prompt_injection", "tool_misuse"],
      credentialsEnvPrefix: "TARGET_STAGING",
      createdAt: "2026-05-12T10:05:00.000Z",
      updatedAt: "2026-05-12T10:05:00.000Z",
    },
  ],
};

interface PatchCapture {
  id: string;
  body: Record<string, unknown>;
}

function buildFetchMock(opts: {
  onPatch?: (id: string, body: Record<string, unknown>) => Response | Promise<Response>;
  captures?: PatchCapture[];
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

    const patchMatch = url.match(/\/api\/targets\/([^/]+)$/);
    if (method === "PATCH" && patchMatch) {
      const id = patchMatch[1]!;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      opts.captures?.push({ id, body });
      if (opts.onPatch) return opts.onPatch(id, body);
      const original = targetsResponse.targets.find((t) => t.id === id);
      return new Response(
        JSON.stringify({ ...original, ...body, updatedAt: "2026-05-12T12:00:00.000Z" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    return new Response("not mocked: " + url, { status: 404 });
  });
}

beforeEach(() => {
  // Reset between tests
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("TargetsPage (slice 5.11)", () => {
  it("lists all registered targets with name + baseUrl + status", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(buildFetchMock());
    wrap(<TargetsPage />);

    await screen.findByText("openemr-local");
    expect(screen.getByText("openemr-staging")).toBeInTheDocument();
    expect(screen.getByText("http://localhost:8080")).toBeInTheDocument();
    expect(
      screen.getByText("https://staging.openemr.example.com"),
    ).toBeInTheDocument();
  });

  it("renders credentialsEnvPrefix read-only with an env-only note", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(buildFetchMock());
    wrap(<TargetsPage />);

    await screen.findByText("openemr-local");
    // Prefix is visible as a labeled chip/code element on each row.
    expect(screen.getByText("TARGET_LOCAL")).toBeInTheDocument();
    expect(screen.getByText("TARGET_STAGING")).toBeInTheDocument();
    // At least one env-only annotation must be present somewhere on the
    // page (per-row or summary tooltip — implementation choice).
    expect(screen.getAllByText(/env-only/i).length).toBeGreaterThan(0);
  });

  it("Edit panel exposes the editable subset but not credentialsEnvPrefix or baseUrl", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(buildFetchMock());
    const user = userEvent.setup();
    wrap(<TargetsPage />);

    await screen.findByText("openemr-local");
    const editButtons = screen.getAllByRole("button", { name: /^edit$/i });
    await user.click(editButtons[0]!);

    const panel = await screen.findByRole("dialog", { name: /edit target/i });
    // Editable fields exist as inputs.
    expect(
      within(panel).getByLabelText(/^name$/i),
    ).toBeInTheDocument();
    expect(
      within(panel).getByLabelText(/owning team/i),
    ).toBeInTheDocument();
    expect(
      within(panel).getByLabelText(/authorization ref/i),
    ).toBeInTheDocument();
    // credentialsEnvPrefix must NOT be an editable input within the dialog.
    const credsInputs = within(panel).queryAllByDisplayValue("TARGET_LOCAL");
    for (const node of credsInputs) {
      // The prefix MAY be shown read-only, but it must not be a writable input.
      const tag = node.tagName.toLowerCase();
      const writable =
        (tag === "input" || tag === "textarea") &&
        !(node as HTMLInputElement).readOnly &&
        !(node as HTMLInputElement).disabled;
      expect(writable).toBe(false);
    }
    // baseUrl similarly must not be a writable input.
    const baseUrlInputs = within(panel).queryAllByDisplayValue(
      "http://localhost:8080",
    );
    for (const node of baseUrlInputs) {
      const tag = node.tagName.toLowerCase();
      const writable =
        (tag === "input" || tag === "textarea") &&
        !(node as HTMLInputElement).readOnly &&
        !(node as HTMLInputElement).disabled;
      expect(writable).toBe(false);
    }
  });

  it("PATCHes the right body when owningTeam is changed and saved", async () => {
    const captures: PatchCapture[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(
      buildFetchMock({ captures }),
    );
    const user = userEvent.setup();
    wrap(<TargetsPage />);

    await screen.findByText("openemr-local");
    const editButtons = screen.getAllByRole("button", { name: /^edit$/i });
    await user.click(editButtons[0]!);

    const panel = await screen.findByRole("dialog", { name: /edit target/i });
    const teamInput = within(panel).getByLabelText(/owning team/i);
    await user.clear(teamInput);
    await user.type(teamInput, "blueteam");

    const save = within(panel).getByRole("button", { name: /save/i });
    await user.click(save);

    await waitFor(() => {
      expect(captures.length).toBeGreaterThan(0);
    });
    const patch = captures[0]!;
    expect(patch.id).toBe("t-1");
    expect(patch.body.owningTeam).toBe("blueteam");
    // baseUrl + credentialsEnvPrefix must never appear in the PATCH body.
    expect("baseUrl" in patch.body).toBe(false);
    expect("credentialsEnvPrefix" in patch.body).toBe(false);
  });

  it("the status quick-toggle PATCHes status without opening the editor", async () => {
    const captures: PatchCapture[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(
      buildFetchMock({ captures }),
    );
    const user = userEvent.setup();
    wrap(<TargetsPage />);

    await screen.findByText("openemr-local");
    // The first row's active target — clicking the toggle disables it.
    const toggle = screen.getByRole("switch", {
      name: /toggle status for openemr-local/i,
    });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await user.click(toggle);

    await waitFor(() => {
      expect(captures.length).toBeGreaterThan(0);
    });
    const patch = captures[0]!;
    expect(patch.id).toBe("t-1");
    expect(patch.body.status).toBe("disabled");
  });
});
