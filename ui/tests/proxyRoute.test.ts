// Slice 5.27 — server-side proxy Route Handler tests.
//
// We import the route handler's exported HTTP-method functions directly
// and call them with a `Request`. The handler talks to two collaborators:
//   - auth.api.getSession({ headers })  — mocked to return a fake user
//   - global fetch                       — mocked to capture the
//                                          outbound platform request

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  // The handler will `await headers()`; we return a Headers-like object
  // (the handler forwards it to auth.api.getSession, which we mock too,
  // so the shape doesn't matter much beyond being awaitable).
  headers: async () => new Headers({ cookie: "session=fake" }),
}));

const getSessionMock = vi.fn();
vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: (...args: unknown[]) => getSessionMock(...args),
    },
  },
}));

// Import after mocks so the handler picks them up.
const { GET, POST } = await import("@/app/api/[...path]/route");

const SECRET = "shared-secret-test-1234567890abc";

function makeContext(path: string[]) {
  return { params: Promise.resolve({ path }) };
}

describe("UI /api/[...path] proxy Route Handler (slice 5.27)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const priorSecret = process.env.PLATFORM_SHARED_SECRET;
  const priorBase = process.env.PLATFORM_BASE_URL;

  beforeEach(() => {
    process.env.PLATFORM_SHARED_SECRET = SECRET;
    process.env.PLATFORM_BASE_URL = "http://platform.test:4000";
    getSessionMock.mockResolvedValue({
      user: {
        id: "user-abc",
        email: "alice@example.com",
        name: "Alice Operator",
      },
    });
    fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    if (priorSecret === undefined) delete process.env.PLATFORM_SHARED_SECRET;
    else process.env.PLATFORM_SHARED_SECRET = priorSecret;
    if (priorBase === undefined) delete process.env.PLATFORM_BASE_URL;
    else process.env.PLATFORM_BASE_URL = priorBase;
  });

  it("forwards GET with the shared secret + operator identity headers", async () => {
    const req = new Request("http://localhost:4001/api/overview?since=24h", {
      method: "GET",
    });
    const res = await GET(req, makeContext(["overview"]));

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://platform.test:4000/overview?since=24h");
    const sentHeaders = new Headers((init as RequestInit).headers);
    expect(sentHeaders.get("x-platform-secret")).toBe(SECRET);
    expect(sentHeaders.get("x-operator-id")).toBe("user-abc");
    expect(sentHeaders.get("x-operator-email")).toBe("alice@example.com");
    expect(sentHeaders.get("x-operator-name")).toBe("Alice Operator");
    // Slice 5.28 — single-admin model: every authenticated operator is
    // an admin until a future users.role column lands.
    expect(sentHeaders.get("x-operator-role")).toBe("admin");
  });

  it("forwards POST body intact", async () => {
    const req = new Request("http://localhost:4001/api/campaigns", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "test" }),
    });
    const res = await POST(req, makeContext(["campaigns"]));

    expect(res.status).toBe(200);
    const [, init] = fetchMock.mock.calls[0]!;
    expect((init as RequestInit).method).toBe("POST");
    // Body should be passed through (as string or stream).
    expect((init as RequestInit).body).toBeDefined();
  });

  it("never leaks the shared secret back to the browser", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("{}", {
        status: 200,
        headers: {
          "content-type": "application/json",
          // Upstream wouldn't normally echo the secret, but we belt-and-
          // braces guard the response path too.
          "x-platform-secret": SECRET,
        },
      }),
    );
    const req = new Request("http://localhost:4001/api/overview", { method: "GET" });
    const res = await GET(req, makeContext(["overview"]));
    expect(res.headers.get("x-platform-secret")).toBeNull();
  });

  it("falls through (404) for /api/auth/* so better-auth keeps winning", async () => {
    const req = new Request("http://localhost:4001/api/auth/sign-in/email", {
      method: "POST",
    });
    const res = await POST(req, makeContext(["auth", "sign-in", "email"]));
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to email local-part when session user has no name", async () => {
    getSessionMock.mockResolvedValueOnce({
      user: { id: "u2", email: "bob@example.com", name: null },
    });
    const req = new Request("http://localhost:4001/api/overview", { method: "GET" });
    await GET(req, makeContext(["overview"]));
    const [, init] = fetchMock.mock.calls[0]!;
    const sentHeaders = new Headers((init as RequestInit).headers);
    expect(sentHeaders.get("x-operator-name")).toBe("bob");
  });
});
