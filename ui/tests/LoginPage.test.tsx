import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// next/navigation is replaced so the LoginPage can router.push("/") on success.
const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, back: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
  usePathname: () => "/login",
}));

// We mock the better-auth client wrapper rather than the underlying
// global fetch — better-auth uses @better-fetch/fetch internally which
// constructs Request objects that JSDOM rejects, and the test boundary
// we actually care about is "the login form calls signIn.email() with
// the typed credentials and routes the result correctly".
vi.mock("@/lib/auth-client", () => ({
  signIn: { email: vi.fn() },
  signOut: vi.fn(),
  useSession: () => ({ data: null }),
  authClient: {},
}));

import LoginPage from "@/app/login/page";
import { signIn } from "@/lib/auth-client";
const signInEmailMock = signIn.email as ReturnType<typeof vi.fn>;

describe("LoginPage", () => {
  beforeEach(() => {
    pushMock.mockClear();
    signInEmailMock.mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("calls signIn.email with typed credentials and redirects on success", async () => {
    signInEmailMock.mockResolvedValue({
      data: { user: { id: "u1", email: "admin@local" } },
      error: null,
    });

    render(<LoginPage />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText(/username/i), "admin@local");
    await user.type(screen.getByLabelText(/password/i), "pass");
    await user.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => {
      expect(signInEmailMock).toHaveBeenCalledTimes(1);
    });

    const arg = signInEmailMock.mock.calls[0]![0]!;
    expect(arg.email).toBe("admin@local");
    expect(arg.password).toBe("pass");

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith("/");
    });
  });

  it("treats a bare username as ${username}@local.host so 'admin' works", async () => {
    signInEmailMock.mockResolvedValue({
      data: { user: { id: "u1", email: "admin@local.host" } },
      error: null,
    });

    render(<LoginPage />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText(/username/i), "admin");
    await user.type(screen.getByLabelText(/password/i), "pass");
    await user.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => {
      expect(signInEmailMock).toHaveBeenCalledWith(
        expect.objectContaining({ email: "admin@local.host", password: "pass" }),
      );
    });
  });

  it("surfaces an error message when sign-in fails", async () => {
    signInEmailMock.mockResolvedValue({
      data: null,
      error: { message: "Invalid email or password." },
    });

    render(<LoginPage />);
    const user = userEvent.setup();

    await user.type(screen.getByLabelText(/username/i), "admin@local");
    await user.type(screen.getByLabelText(/password/i), "wrong");
    await user.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/invalid/i);
    expect(pushMock).not.toHaveBeenCalled();
  });
});
