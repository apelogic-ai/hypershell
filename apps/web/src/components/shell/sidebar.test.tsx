import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const pathname = vi.hoisted(() => ({ value: "/backends" }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname.value }));
// Each sidebar link's prefetch setting, by its href: a page loads only its own data, never every destination's.
const prefetches = vi.hoisted(() => new Map<string, unknown>());
vi.mock("next/link", () => ({
  default: ({ prefetch, href, ...props }: { prefetch?: unknown; href: string } & Record<string, unknown>) => {
    prefetches.set(href, prefetch);
    return <a href={href} {...props} />;
  },
}));

import { SidebarNav } from "./sidebar-nav";
import { TenantCard } from "./tenant-card";
import { UserFooter } from "./user-footer";

describe("SidebarNav", () => {
  it("prefetches no destination, so a page loads only its own data", () => {
    prefetches.clear();
    render(<><SidebarNav /><UserFooter name="Example Person" role="member" /></>);
    expect(prefetches.size).toBeGreaterThan(5);
    expect([...prefetches].filter(([, prefetch]) => prefetch !== false).map(([href]) => href)).toEqual([]);
  });

  it("groups the screens that exist, in the prototype's order and labels", () => {
    render(<SidebarNav />);
    const groups = screen.getAllByRole("navigation").map((nav) => nav.getAttribute("aria-label"));
    expect(groups).toEqual(["Overview", "Govern", "Tenant"]);
    const links = screen.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]);
    expect(links).toEqual([
      ["Home", "/"],
      ["Agents", "/agents"],
      ["Runs", "/runs"],
      ["Approvals", "/held-runs"],
      ["Connections", "/connections"],
      ["Backends", "/backends"],
    ]);
  });

  it("shows no entry for screens that are not built yet", () => {
    render(<SidebarNav />);
    for (const label of ["Envelopes", "Audit log", "Settings"]) {
      expect(screen.queryByRole("link", { name: label })).toBeNull();
    }
  });

  it("marks the current section, including its sub-pages", () => {
    pathname.value = "/backends/abc";
    render(<SidebarNav />);
    expect(screen.getByRole("link", { name: "Backends" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Home" })).not.toHaveAttribute("aria-current");
    pathname.value = "/";
  });
});

describe("TenantCard", () => {
  it("shows the signed-in tenant with its initials and offers no switch control", () => {
    render(<TenantCard tenantId="meridian-freight" />);
    expect(screen.getByText("meridian-freight")).toBeInTheDocument();
    expect(screen.getByText("MF")).toBeInTheDocument();
    expect(screen.getByText("Tenant")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("UserFooter", () => {
  it("links the person's avatar and name to settings without sign-in details or sign out", () => {
    render(<UserFooter name="Dana Kim" email="dana@example.test" role="member" />);
    expect(screen.getByRole("link", { name: /Dana Kim/u })).toHaveAttribute("href", "/settings");
    expect(screen.getByText("DK")).toBeInTheDocument();
    expect(screen.queryByText(/Signed in with/u)).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
    expect(screen.queryByText("Admin")).toBeNull();
  });

  it("shows the admin label only for an admin", () => {
    const { rerender } = render(<UserFooter name="Dana Kim" role="admin" />);
    expect(screen.getByText("Admin")).toBeInTheDocument();
    rerender(<UserFooter name="Dana Kim" role="member" />);
    expect(screen.queryByText("Admin")).toBeNull();
  });

  it("falls back to the email when there is no name", () => {
    render(<UserFooter email="dana@example.test" role="member" />);
    const footer = screen.getByText("dana@example.test").closest("a");
    expect(within(footer as HTMLElement).getByText("DE")).toBeInTheDocument();
  });
});
