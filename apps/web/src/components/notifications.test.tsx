import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NOTIFICATIONS_READ_KEY,
  NotificationsProvider,
  useNotifications,
  type NotificationInput,
} from "./notifications";

let raise: (input: NotificationInput) => string = () => "";
let clear: () => void = () => undefined;

function Raiser() {
  const notifications = useNotifications();
  raise = notifications.notify;
  clear = notifications.clearAll;
  return null;
}

function renderProvider() {
  return render(<NotificationsProvider><Raiser /></NotificationsProvider>);
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}

const notify = (input: NotificationInput) => act(() => { raise(input); });
const advance = (milliseconds: number) => act(() => { vi.advanceTimersByTime(milliseconds); });
const region = () => screen.getByRole("region", { name: "Notifications" });

describe("notifications", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("localStorage", memoryStorage());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows title, detail and an action, then closes after the action", () => {
    renderProvider();
    const undo = vi.fn();
    notify({
      tone: "info",
      title: "Connection is deleting.",
      detail: "It disappears when the backend finishes.",
      action: { label: "Undo", onClick: undo },
    });
    expect(screen.getByText("Connection is deleting.")).toBeInTheDocument();
    expect(screen.getByText("It disappears when the backend finishes.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Connection is deleting.")).not.toBeInTheDocument();
  });

  it("uses polite live regions except for assertive error alerts", () => {
    renderProvider();
    notify({ tone: "success", title: "Saved." });
    notify({ tone: "error", title: "Could not save." });
    expect(screen.getByText("Saved.").closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
    const error = screen.getByText("Could not save.").closest("[aria-live]");
    expect(error).toHaveAttribute("aria-live", "assertive");
    expect(error).toHaveAttribute("data-tone", "error");
  });

  it("closes success and info after 6 seconds and warnings after 10, while errors stay", () => {
    renderProvider();
    notify({ tone: "success", title: "Saved" });
    notify({ tone: "info", title: "Scanning" });
    notify({ tone: "warning", title: "Still waiting" });
    advance(5_999);
    expect(screen.getByText("Saved")).toBeInTheDocument();
    advance(1);
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
    expect(screen.queryByText("Scanning")).not.toBeInTheDocument();
    expect(screen.getByText("Still waiting")).toBeInTheDocument();
    notify({ tone: "error", title: "Could not scan" });
    advance(4_000);
    expect(screen.queryByText("Still waiting")).not.toBeInTheDocument();
    advance(600_000);
    expect(screen.getByText("Could not scan")).toBeInTheDocument();
  });

  it("keeps a toast with an action for at least 10 seconds", () => {
    renderProvider();
    notify({ tone: "success", title: "Backend registered", action: { label: "Open", onClick: () => undefined } });
    advance(9_999);
    expect(screen.getByText("Backend registered")).toBeInTheDocument();
    advance(1);
    expect(screen.queryByText("Backend registered")).not.toBeInTheDocument();
  });

  it("pauses countdowns while the stack is hovered, focused or the tab is hidden", () => {
    renderProvider();
    notify({ tone: "success", title: "Saved" });
    advance(5_000);
    fireEvent.mouseEnter(region());
    advance(60_000);
    expect(screen.getByText("Saved")).toBeInTheDocument();
    fireEvent.mouseLeave(region());
    advance(1_000);
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();

    notify({ tone: "success", title: "Saved again" });
    fireEvent.focus(screen.getByRole("button", { name: "Close notification" }));
    advance(60_000);
    expect(screen.getByText("Saved again")).toBeInTheDocument();
    fireEvent.blur(screen.getByRole("button", { name: "Close notification" }));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    fireEvent(document, new Event("visibilitychange"));
    advance(60_000);
    expect(screen.getByText("Saved again")).toBeInTheDocument();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    fireEvent(document, new Event("visibilitychange"));
    advance(6_000);
    expect(screen.queryByText("Saved again")).not.toBeInTheDocument();
  });

  it("closes with the close button and Escape", () => {
    renderProvider();
    notify({ tone: "error", title: "First failure" });
    notify({ tone: "error", title: "Second failure" });
    fireEvent.click(screen.getAllByRole("button", { name: "Close notification" })[0]!);
    expect(screen.queryByText("First failure")).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByText("Second failure"), { key: "Escape" });
    expect(screen.queryByText("Second failure")).not.toBeInTheDocument();
  });

  it("remembers stable notifications after close or expiry so reload does not repeat them", () => {
    const first = renderProvider();
    notify({ id: "connection:one:Failed", tone: "error", title: "Setup failed" });
    fireEvent.click(screen.getByRole("button", { name: "Close notification" }));
    notify({ id: "connection:two:Active", tone: "success", title: "Ready" });
    advance(6_000);
    first.unmount();

    renderProvider();
    notify({ id: "connection:one:Failed", tone: "error", title: "Setup failed" });
    notify({ id: "connection:two:Active", tone: "success", title: "Ready" });
    notify({ id: "connection:three:Failed", tone: "error", title: "Another failure" });
    expect(screen.queryByText("Setup failed")).not.toBeInTheDocument();
    expect(screen.queryByText("Ready")).not.toBeInTheDocument();
    expect(screen.getByText("Another failure")).toBeInTheDocument();
  });

  it("does not show the same stable id twice at once", () => {
    renderProvider();
    notify({ id: "same", tone: "info", title: "Only once" });
    notify({ id: "same", tone: "info", title: "Only once" });
    expect(screen.getAllByText("Only once")).toHaveLength(1);
  });

  it("bounds remembered ids to 200 and 14 days", () => {
    const old = Date.now() - 15 * 24 * 3_600_000;
    localStorage.setItem(NOTIFICATIONS_READ_KEY, JSON.stringify({
      stale: old,
      ...Object.fromEntries(Array.from({ length: 250 }, (_, index) => [`id-${index}`, Date.now() - index])),
    }));
    renderProvider();
    notify({ id: "fresh", tone: "success", title: "Fresh" });
    fireEvent.click(screen.getByRole("button", { name: "Close notification" }));
    const stored = JSON.parse(localStorage.getItem(NOTIFICATIONS_READ_KEY)!) as Record<string, number>;
    expect(Object.keys(stored)).toHaveLength(200);
    expect(stored).toHaveProperty("fresh");
    expect(stored).not.toHaveProperty("stale");
  });

  it("shows a stable notification again after its remembered id is 14 days old", () => {
    localStorage.setItem(NOTIFICATIONS_READ_KEY, JSON.stringify({
      stale: Date.now() - 15 * 24 * 3_600_000,
    }));
    renderProvider();
    notify({ id: "stale", tone: "success", title: "Fresh again" });
    expect(screen.getByText("Fresh again")).toBeInTheDocument();
  });

  it("still works when browser storage is unavailable", () => {
    vi.stubGlobal("localStorage", {
      ...memoryStorage(),
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    });
    renderProvider();
    notify({ id: "x", tone: "success", title: "Saved" });
    expect(screen.getByText("Saved")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close notification" }));
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
  });

  it("shows newest three, expands older items and clears all", () => {
    renderProvider();
    for (const title of ["One", "Two", "Three", "Four", "Five"]) {
      notify({ id: title, tone: "error", title });
    }
    expect(screen.queryByText("One")).not.toBeInTheDocument();
    expect(screen.queryByText("Two")).not.toBeInTheDocument();
    for (const title of ["Three", "Four", "Five"]) expect(screen.getByText(title)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "+2 more" }));
    for (const title of ["One", "Two", "Three", "Four", "Five"]) expect(screen.getByText(title)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(screen.queryByText("Five")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clear all" })).not.toBeInTheDocument();
  });

  it("clears all from the service", () => {
    renderProvider();
    notify({ tone: "error", title: "Stays" });
    act(() => clear());
    expect(screen.queryByText("Stays")).not.toBeInTheDocument();
  });

  it("refuses use outside the provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(<Raiser />)).toThrow("Notifications are unavailable.");
  });
});
