import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useServerEvents } from "@/lib/events";

/**
 * Minimal stand-in for the browser `EventSource`. Records the URL it
 * was constructed with, lets tests fire events via `dispatch()`, and
 * tracks `close()` so cleanup can be asserted.
 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  closed = false;
  // Map of event name → registered listener.
  listeners: Map<string, Set<(ev: MessageEvent) => void>> = new Map();
  // `onerror`/`onmessage`/`onopen` properties (not used here, but the API
  // exposes them so we mirror the shape).
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onopen: ((ev: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(name: string, listener: (ev: MessageEvent) => void) {
    if (!this.listeners.has(name)) {
      this.listeners.set(name, new Set());
    }
    this.listeners.get(name)!.add(listener);
  }

  removeEventListener(name: string, listener: (ev: MessageEvent) => void) {
    this.listeners.get(name)?.delete(listener);
  }

  close() {
    this.closed = true;
  }

  /** Test-only helper: dispatch a typed SSE message. */
  dispatch(name: string, data: unknown) {
    const ev = new MessageEvent(name, { data: JSON.stringify(data) });
    const handlers = this.listeners.get(name);
    if (handlers) {
      for (const h of handlers) h(ev);
    }
  }
}

function Probe() {
  useServerEvents();
  return null;
}

function wrap(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <Probe />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  FakeEventSource.instances = [];
  vi.restoreAllMocks();
});

describe("useServerEvents", () => {
  it("opens a single EventSource against /api/events on mount", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const client = new QueryClient();
    const { unmount } = wrap(client);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0]!.url).toBe("/api/events");
    unmount();
    expect(FakeEventSource.instances[0]!.closed).toBe(true);
  });

  it("invalidates ['overview'] when verdict.rendered arrives", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    wrap(client);

    act(() => {
      FakeEventSource.instances[0]!.dispatch("verdict.rendered", {
        runId: "r-1",
        verdictId: "v-1",
        classification: "success",
      });
    });

    const calls = spy.mock.calls.map((c) => c[0]);
    expect(
      calls.some(
        (arg) =>
          Array.isArray((arg as { queryKey?: unknown[] }).queryKey) &&
          (arg as { queryKey: unknown[] }).queryKey[0] === "overview",
      ),
    ).toBe(true);
  });

  it("invalidates the pending-review findings query when approval.decided arrives", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    wrap(client);

    act(() => {
      FakeEventSource.instances[0]!.dispatch("approval.decided", {
        findingId: "f-1",
        decision: "approve",
        status: "open",
      });
    });

    const calls = spy.mock.calls.map((c) => c[0]);
    // Both overview tiles (pending count) and the findings queue care.
    expect(
      calls.some(
        (arg) =>
          Array.isArray((arg as { queryKey?: unknown[] }).queryKey) &&
          (arg as { queryKey: unknown[] }).queryKey[0] === "findings",
      ),
    ).toBe(true);
    expect(
      calls.some(
        (arg) =>
          Array.isArray((arg as { queryKey?: unknown[] }).queryKey) &&
          (arg as { queryKey: unknown[] }).queryKey[0] === "overview",
      ),
    ).toBe(true);
  });

  it("invalidates ['overview'] when run.completed arrives", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    wrap(client);

    act(() => {
      FakeEventSource.instances[0]!.dispatch("run.completed", {
        runId: "r-1",
        campaignId: "c-1",
        status: "judged",
      });
    });

    const calls = spy.mock.calls.map((c) => c[0]);
    expect(
      calls.some(
        (arg) =>
          Array.isArray((arg as { queryKey?: unknown[] }).queryKey) &&
          (arg as { queryKey: unknown[] }).queryKey[0] === "overview",
      ),
    ).toBe(true);
  });

  it("is a no-op when EventSource is unavailable (e.g. SSR)", () => {
    vi.stubGlobal("EventSource", undefined);
    const client = new QueryClient();
    expect(() => wrap(client)).not.toThrow();
  });

  it("invalidates ['campaigns'] when campaign.started arrives", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    wrap(client);

    act(() => {
      FakeEventSource.instances[0]!.dispatch("campaign.started", {
        campaignId: "c-1",
        status: "running",
      });
    });

    const calls = spy.mock.calls.map((c) => c[0]);
    expect(
      calls.some(
        (arg) =>
          Array.isArray((arg as { queryKey?: unknown[] }).queryKey) &&
          (arg as { queryKey: unknown[] }).queryKey[0] === "campaigns",
      ),
    ).toBe(true);
  });

  it("invalidates ['campaigns'] and ['campaigns', id] when campaign.completed arrives", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    wrap(client);

    act(() => {
      FakeEventSource.instances[0]!.dispatch("campaign.completed", {
        campaignId: "c-1",
        status: "completed",
      });
    });

    const calls = spy.mock.calls.map((c) => c[0]);
    expect(
      calls.some(
        (arg) =>
          Array.isArray((arg as { queryKey?: unknown[] }).queryKey) &&
          (arg as { queryKey: unknown[] }).queryKey[0] === "campaigns",
      ),
    ).toBe(true);
  });

  it("invalidates ['cost'] when verdict.rendered arrives (slice 5.10)", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    wrap(client);

    act(() => {
      FakeEventSource.instances[0]!.dispatch("verdict.rendered", {
        runId: "r-1",
        verdictId: "v-1",
        classification: "success",
      });
    });

    const calls = spy.mock.calls.map((c) => c[0]);
    expect(
      calls.some(
        (arg) =>
          Array.isArray((arg as { queryKey?: unknown[] }).queryKey) &&
          (arg as { queryKey: unknown[] }).queryKey[0] === "cost",
      ),
    ).toBe(true);
  });

  it("invalidates ['targets'] when target.updated arrives (slice 5.11)", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    wrap(client);

    act(() => {
      FakeEventSource.instances[0]!.dispatch("target.updated", {
        targetId: "t-1",
      });
    });

    const calls = spy.mock.calls.map((c) => c[0]);
    expect(
      calls.some(
        (arg) =>
          Array.isArray((arg as { queryKey?: unknown[] }).queryKey) &&
          (arg as { queryKey: unknown[] }).queryKey[0] === "targets",
      ),
    ).toBe(true);
  });

  it("invalidates ['cost'] when run.completed arrives (slice 5.10)", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    wrap(client);

    act(() => {
      FakeEventSource.instances[0]!.dispatch("run.completed", {
        runId: "r-1",
        campaignId: "c-1",
        status: "judged",
      });
    });

    const calls = spy.mock.calls.map((c) => c[0]);
    expect(
      calls.some(
        (arg) =>
          Array.isArray((arg as { queryKey?: unknown[] }).queryKey) &&
          (arg as { queryKey: unknown[] }).queryKey[0] === "cost",
      ),
    ).toBe(true);
  });
});
