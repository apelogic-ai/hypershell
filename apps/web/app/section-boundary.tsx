"use client";

import { Component, type ReactNode } from "react";

// Keeps one failing section from taking down the rest of the page.
export class SectionBoundary extends Component<{ fallback: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed
      ? <p className="notice" role="alert">{this.props.fallback}</p>
      : this.props.children;
  }
}
