import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NotificationsProvider } from "@/components/notifications.tsx";

import { CopyButton } from "./copy-button.tsx";

function useClipboard(writeText: (value: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
}

function WithText({ value }: { value: string }) {
  return (
    <p>
      <span id="shown-id">{value}</span>
      <CopyButton label="Copy ID" value={value} selectTargetId="shown-id" />
    </p>
  );
}

describe("CopyButton", () => {
  afterEach(() => {
    vi.useRealTimers();
    window.getSelection()?.removeAllRanges();
  });

  it("is an icon button named for what it copies, with the tooltip Copy", () => {
    render(<NotificationsProvider><CopyButton label="Copy ID" value="agent-one" /></NotificationsProvider>);

    const button = screen.getByRole("button", { name: "Copy ID" });
    expect(button).toHaveAttribute("title", "Copy");
    expect(button).toHaveTextContent("");
    expect(button.querySelector("svg")).not.toBeNull();
  });

  it("copies the value and shows Copied for about 1.5 s", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn(async () => undefined);
    useClipboard(writeText);
    render(<NotificationsProvider><CopyButton label="Copy ID" value="agent-one" /></NotificationsProvider>);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy ID" }));
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith("agent-one");
    const copied = screen.getByRole("button", { name: "Copied" });
    expect(copied).toHaveAttribute("title", "Copied");
    act(() => vi.advanceTimersByTime(1_499));
    expect(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole("button", { name: "Copy ID" })).toHaveAttribute("title", "Copy");
  });

  it("copies from the keyboard with Enter and Space", async () => {
    const writeText = vi.fn(async () => undefined);
    const user = userEvent.setup();
    useClipboard(writeText);
    render(<NotificationsProvider><CopyButton label="Copy ID" value="agent-one" /></NotificationsProvider>);

    await user.tab();
    expect(screen.getByRole("button", { name: "Copy ID" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(writeText).toHaveBeenCalledTimes(1);
    await user.keyboard(" ");
    expect(writeText).toHaveBeenCalledTimes(2);
  });

  it("selects the text instead, and never claims Copied, when the clipboard refuses", async () => {
    useClipboard(vi.fn(async () => { throw new Error("refused"); }));
    render(<NotificationsProvider><WithText value="agent-one" /></NotificationsProvider>);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy ID" }));
      await Promise.resolve();
    });
    expect(window.getSelection()?.toString()).toBe("agent-one");
    expect(screen.getByRole("alert")).toHaveTextContent("Press Ctrl+C or ⌘C to copy.");
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy ID" })).toHaveAttribute("title", "Copy");
  });

  it("drops Copied at once when a later copy within the 1.5 s is refused", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn(async () => undefined);
    useClipboard(writeText);
    render(<NotificationsProvider><WithText value="agent-one" /></NotificationsProvider>);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy ID" }));
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "Copied" })).toBeVisible();

    writeText.mockRejectedValueOnce(new Error("refused"));
    act(() => vi.advanceTimersByTime(500));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copied" }));
      await Promise.resolve();
    });
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy ID" })).toHaveAttribute("title", "Copy");
    expect(screen.getByRole("alert")).toHaveTextContent("Press Ctrl+C or ⌘C to copy.");
    // The earlier copy's timer can't bring Copied back.
    act(() => vi.advanceTimersByTime(2_000));
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });

  it("ignores an earlier copy that finishes after a later refused one", async () => {
    let finishFirst: () => void = () => undefined;
    const writeText = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finishFirst = resolve; }))
      .mockRejectedValueOnce(new Error("refused"));
    useClipboard(writeText);
    render(<NotificationsProvider><WithText value="agent-one" /></NotificationsProvider>);

    const button = screen.getByRole("button", { name: "Copy ID" });
    fireEvent.click(button);
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    await act(async () => {
      finishFirst();
      await Promise.resolve();
    });
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Press Ctrl+C or ⌘C to copy.");
  });

  it("says to copy by hand when there is no text to select", async () => {
    useClipboard(vi.fn(async () => { throw new Error("refused"); }));
    render(<NotificationsProvider><CopyButton label="Copy ID" value="agent-one" /></NotificationsProvider>);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy ID" }));
      await Promise.resolve();
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Could not copy. Select the text and copy it.");
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });
});
