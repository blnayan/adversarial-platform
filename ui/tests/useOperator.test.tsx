import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { useOperator } from "@/lib/operator";

function Probe() {
  const { identity, setIdentity, isReady } = useOperator();
  if (!isReady) return <div data-testid="probe">loading</div>;
  return (
    <div data-testid="probe">
      <div data-testid="name">{identity.name || "(empty)"}</div>
      <div data-testid="role">{identity.role}</div>
      <button
        onClick={() => setIdentity({ name: "reviewer-alice", role: "admin" })}
      >
        set alice
      </button>
    </div>
  );
}

describe("useOperator", () => {
  it("defaults to empty name + reviewer role when nothing is stored", () => {
    render(<Probe />);
    expect(screen.getByTestId("name")).toHaveTextContent("(empty)");
    expect(screen.getByTestId("role")).toHaveTextContent("reviewer");
  });

  it("persists identity to localStorage", async () => {
    const user = userEvent.setup();
    render(<Probe />);
    await user.click(screen.getByText("set alice"));
    expect(screen.getByTestId("name")).toHaveTextContent("reviewer-alice");
    expect(screen.getByTestId("role")).toHaveTextContent("admin");
    expect(window.localStorage.getItem("agentforge.operator.name")).toBe(
      "reviewer-alice",
    );
    expect(window.localStorage.getItem("agentforge.operator.role")).toBe(
      "admin",
    );
  });

  it("rehydrates from localStorage on a fresh mount", () => {
    act(() => {
      window.localStorage.setItem("agentforge.operator.name", "reviewer-bob");
      window.localStorage.setItem("agentforge.operator.role", "reviewer");
    });
    render(<Probe />);
    expect(screen.getByTestId("name")).toHaveTextContent("reviewer-bob");
    expect(screen.getByTestId("role")).toHaveTextContent("reviewer");
  });

  it("falls back to 'reviewer' when an unknown role is stored", () => {
    act(() => {
      window.localStorage.setItem("agentforge.operator.name", "x");
      window.localStorage.setItem("agentforge.operator.role", "superuser");
    });
    render(<Probe />);
    expect(screen.getByTestId("role")).toHaveTextContent("reviewer");
  });
});
