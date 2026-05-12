import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DemoBanner } from "@/components/Banner";

describe("DemoBanner", () => {
  it("makes the no-auth caveat explicit so reviewers don't misread the build", () => {
    render(<DemoBanner />);
    expect(screen.getByRole("note")).toBeInTheDocument();
    expect(screen.getByText(/Demo build:/i)).toBeInTheDocument();
    expect(screen.getByText(/no authentication layer/i)).toBeInTheDocument();
    expect(screen.getByText(/BUILDPLAN\.md/)).toBeInTheDocument();
  });
});
