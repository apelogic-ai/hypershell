import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DetailSkeleton, ListSkeleton } from "./skeletons";

describe("skeletons", () => {
  it("announce what is loading to screen readers while showing placeholder rows", () => {
    const { container } = render(<ListSkeleton label="Loading backends…" rows={3} />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-busy", "true");
    expect(status).toHaveTextContent("Loading backends…");
    expect(container.querySelectorAll("[data-slot='skeleton']").length).toBeGreaterThanOrEqual(3);
  });

  it("render a detail placeholder with its own label", () => {
    render(<DetailSkeleton label="Loading the agent…" />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading the agent…");
  });
});
