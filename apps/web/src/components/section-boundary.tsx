"use client";

import { unstable_rethrow } from "next/navigation";
import { Component, type ReactNode } from "react";

// Keeps one failing section from taking down the rest of the page.
export class SectionBoundary extends Component<{ fallback: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(error: unknown): { failed: boolean } {
    // A redirect or "not found" travels as an error to the framework's own boundary: a form inside a
    // section whose server action redirects (Scan now) arrives here first. It is not a failure of
    // this section, so it is passed on instead of being shown as one.
    unstable_rethrow(error);
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed
      ? <p className="notice" role="alert">{this.props.fallback}</p>
      : this.props.children;
  }
}
