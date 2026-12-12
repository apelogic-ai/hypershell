import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { describe, expect, it, vi } from "vitest";

const pathname = vi.hoisted(() => ({ value: "/backends" }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname.value }));
// A plain anchor; the test is about the menu, not Next's router.
vi.mock("next/link", () => ({
  default: ({ href, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props} onClick={(event) => { event.preventDefault(); props.onClick?.(event); }} />
  ),
}));

import type { AppState } from "@/lib/app-context.tsx";
import { AppShell } from "./app-shell";
import { MobileMenu } from "./mobile-menu";

const app: AppState = {
  tenant: { id: "example-tenant" },
  user: { id: "u1", name: "Alex Example", email: "alex@example.test", providerLabel: "Example sign-in", role: "admin" },
};

// While the dialog is open, Radix hides the rest of the page from assistive technology.
const openButton = () => screen.getByRole("button", { name: "Open menu", hidden: true });

describe("MobileMenu", () => {
  it("starts closed, with a menu button that names what it controls", () => {
    render(<MobileMenu app={app} />);
    expect(openButton()).toHaveAttribute("aria-expanded", "false");
    expect(openButton()).toHaveAttribute("aria-haspopup", "dialog");
    expect(screen.getByText("HyperShell")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens a full-screen dialog with the sidebar's content and locks the page behind it", () => {
    render(<MobileMenu app={app} />);
    fireEvent.click(openButton());
    const dialog = screen.getByRole("dialog", { name: "Menu" });
    expect(openButton()).toHaveAttribute("aria-expanded", "true");
    expect(openButton()).toHaveAttribute("aria-controls", dialog.id);
    const groups = within(dialog).getAllByRole("navigation").map((nav) => nav.getAttribute("aria-label"));
    expect(groups).toEqual(["Overview", "Govern", "Tenant"]);
    expect(within(dialog).getByText("example-tenant")).toBeInTheDocument();
    expect(within(dialog).getByText("Alex Example")).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: /Alex Example/u })).toHaveAttribute("href", "/settings");
    expect(within(dialog).getByText("Admin")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Sign out" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Close menu" })).toBeInTheDocument();
    expect(document.body).toHaveAttribute("data-scroll-locked");
  });

  it("closes on Escape and returns focus to the menu button", async () => {
    render(<MobileMenu app={app} />);
    fireEvent.click(openButton());
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(openButton()).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(openButton()).toHaveFocus());
    expect(document.body).not.toHaveAttribute("data-scroll-locked");
  });

  it("closes with the close button", () => {
    render(<MobileMenu app={app} />);
    fireEvent.click(openButton());
    fireEvent.click(screen.getByRole("button", { name: "Close menu" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes when a nav item is chosen, even the current page", () => {
    render(<MobileMenu app={app} />);
    fireEvent.click(openButton());
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("link", { name: "Backends" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes when the route changes", () => {
    const { rerender } = render(<MobileMenu app={app} />);
    fireEvent.click(openButton());
    pathname.value = "/agents";
    rerender(<MobileMenu app={app} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    pathname.value = "/backends";
  });
});

describe("AppShell", () => {
  it("shows the sidebar from 800 px and the menu bar below it", () => {
    const { container } = render(<AppShell app={app}><p>Page</p></AppShell>);
    const aside = container.querySelector("aside")!;
    expect(aside.className.split(" ")).toEqual(expect.arrayContaining(["hidden", "min-[800px]:flex"]));
    const bar = openButton().closest("header")!;
    expect(bar.className.split(" ")).toContain("min-[800px]:hidden");
  });

  it("keeps desktop navigation at viewport height while only the main pane scrolls", () => {
    const { container } = render(<AppShell app={app}><div style={{ height: 4000 }}>Long page</div></AppShell>);
    const shell = container.firstElementChild!;
    const aside = container.querySelector("aside")!;
    const main = container.querySelector("main")!;
    expect(shell.className.split(" ")).toEqual(expect.arrayContaining(["min-[800px]:h-dvh", "min-[800px]:overflow-hidden"]));
    expect(aside.className.split(" ")).toEqual(expect.arrayContaining(["min-[800px]:sticky", "min-[800px]:top-0", "min-[800px]:h-dvh"]));
    expect(main.className.split(" ")).toEqual(expect.arrayContaining(["min-[800px]:h-dvh", "min-[800px]:overflow-y-auto"]));
    expect(within(aside).getByRole("link", { name: /Alex Example/u })).toBeVisible();
  });
});
