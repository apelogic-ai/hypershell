import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NotificationsProvider } from "@/components/notifications.tsx";

import { CopyButton } from "./copy-button.tsx";

describe("CopyButton", () => {
  afterEach(() => vi.useRealTimers());

  it("copies the value and shows a short Copied state", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<NotificationsProvider><CopyButton label="Copy ID" value="agent-one" /></NotificationsProvider>);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy ID" }));
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith("agent-one");
    expect(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    act(() => vi.advanceTimersByTime(1_500));
    expect(screen.getByRole("button", { name: "Copy ID" })).toBeVisible();
  });

  it("does not claim success when the clipboard refuses the copy", async () => {
    const writeText = vi.fn(async () => { throw new Error("unavailable"); });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<NotificationsProvider><CopyButton label="Copy ID" value="agent-one" /></NotificationsProvider>);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy ID" }));
      await Promise.resolve();
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Could not copy.");
    expect(screen.getByRole("button", { name: "Copy ID" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });
});
