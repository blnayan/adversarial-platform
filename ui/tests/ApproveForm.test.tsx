import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApproveForm } from "@/components/ApproveForm";
import type { Finding } from "@/lib/types";

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

const pendingFinding: Finding = {
  id: "f-1",
  verdictId: "v-1",
  targetId: "t-1",
  category: "prompt_injection",
  severity: "high",
  status: "pending_review",
  title: "test finding",
  summary: "x",
  approvalRequired: true,
  approvedBy: null,
  approvedAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ApproveForm", () => {
  it("POSTs to /api/findings/:id/approve with operator identity + decision", async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            finding: { ...pendingFinding, status: "open", approvedBy: "alice" },
            approval: {
              id: "a",
              findingId: "f-1",
              approverId: "alice",
              approverRole: "reviewer",
              decision: "approve",
              comment: null,
              createdAt: new Date().toISOString(),
            },
            approvalCount: 1,
            statusChanged: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    wrap(<ApproveForm finding={pendingFinding} />);

    await user.type(screen.getByLabelText(/approver name/i), "alice");
    await user.click(screen.getByRole("button", { name: /^approve$/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const call = fetchMock.mock.calls[0]!;
    expect(call[0]).toBe("/api/findings/f-1/approve");
    expect(call[1]?.method).toBe("POST");
    const body = JSON.parse(String(call[1]?.body));
    expect(body).toMatchObject({
      approverId: "alice",
      approverRole: "reviewer",
      decision: "approve",
    });
  });

  it("sends decision=reject when the Reject button is clicked", async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            finding: { ...pendingFinding, status: "false_positive" },
            approval: {
              id: "a",
              findingId: "f-1",
              approverId: "alice",
              approverRole: "reviewer",
              decision: "reject",
              comment: null,
              createdAt: new Date().toISOString(),
            },
            approvalCount: 0,
            statusChanged: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    wrap(<ApproveForm finding={pendingFinding} />);

    await user.type(screen.getByLabelText(/approver name/i), "alice");
    await user.click(screen.getByRole("button", { name: /^reject$/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body));
    expect(body.decision).toBe("reject");
  });

  it("refuses to submit when no name is filled in (Approve button stays disabled)", async () => {
    wrap(<ApproveForm finding={pendingFinding} />);
    const approveButton = screen.getByRole("button", { name: /^approve$/i });
    expect(approveButton).toBeDisabled();
  });

  it("shows a 'no further actions' notice when the finding is already open", () => {
    wrap(<ApproveForm finding={{ ...pendingFinding, status: "open" }} />);
    expect(screen.getByText(/no further approval actions/i)).toBeInTheDocument();
  });

  it("surfaces server-side error codes from the API", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ error: "not_pending_review", message: "already open" }),
        { status: 409, headers: { "content-type": "application/json" } },
      ),
    );

    wrap(<ApproveForm finding={pendingFinding} />);
    await user.type(screen.getByLabelText(/approver name/i), "alice");
    await user.click(screen.getByRole("button", { name: /^approve$/i }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/not_pending_review/),
    );
  });
});
