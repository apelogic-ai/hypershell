import { render, screen } from "@testing-library/react";
import { redirect } from "next/navigation";
import { Component, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SectionBoundary } from "./section-boundary";

function Throws({ error }: { error: () => never }): ReactNode {
  return error();
}

/** Stands in for the framework's own boundary above the page, which performs redirects. */
class Outer extends Component<{ children: ReactNode; caught: (error: unknown) => void }, { caught: boolean }> {
  override state = { caught: false };
  static getDerivedStateFromError(): { caught: boolean } {
    return { caught: true };
  }
  override componentDidCatch(error: unknown): void {
    this.props.caught(error);
  }
  override render(): ReactNode {
    return this.state.caught ? <p>navigating</p> : this.props.children;
  }
}

describe("SectionBoundary", () => {
  beforeEach(() => {
    // React logs every error a boundary catches.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows its message when its section fails, and leaves the rest of the page alone", () => {
    render(
      <>
        <SectionBoundary fallback="This section could not be loaded.">
          <Throws error={() => { throw new Error("upstream failed"); }} />
        </SectionBoundary>
        <p>another section</p>
      </>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("This section could not be loaded.");
    expect(screen.getByText("another section")).toBeInTheDocument();
  });

  // A form's server action that redirects reaches the nearest boundary as an error; that is how the
  // framework navigates. The section has not failed, so it must not show its message.
  it("passes a redirect on instead of showing its message", () => {
    const caught = vi.fn();
    render(
      <Outer caught={caught}>
        <SectionBoundary fallback="This section could not be loaded.">
          <Throws error={() => redirect("/backends/b-1?tab=governor&discovery=d-1")} />
        </SectionBoundary>
      </Outer>,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("This section could not be loaded.")).not.toBeInTheDocument();
    expect(screen.getByText("navigating")).toBeInTheDocument();
    expect(caught).toHaveBeenCalledOnce();
    expect(String((caught.mock.calls[0]?.[0] as { digest?: string }).digest)).toContain("NEXT_REDIRECT");
  });
});
