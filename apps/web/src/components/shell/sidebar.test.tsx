import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const pathname = vi.hoisted(() => ({ value: "/backends" }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname.value }));

import { SidebarNav } from "./sidebar-nav";
import { TenantCard } from "./tenant-card";
import { UserFooter } from "./user-footer";

describe("SidebarNav", () => {
  it("groups the screens that exist, in the prototype's order and labels", () => {
    render(<SidebarNav />);
    const groups = screen.getAllByRole("navigation").map((nav) => nav.getAttribute("aria-label"));
    expect(groups).toEqual(["Overview", "Govern", "Tenant"]);
    const links = screen.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]);
    expect(links).toEqual([
      ["Home", "/"],
      ["Agents", "/agents"],
      ["Approvals", "/held-runs"],
      ["Connections", "/connections"],
      ["Backends", "/backends"],
    ]);
  });

  it("shows no entry for screens that are not built yet", () => {
    render(<SidebarNav />);
    for (const label of ["Envelopes", "Runs", "Audit log", "Settings"]) {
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
  it("names the person and how they signed in, and signs out with a POST", () => {
    render(<UserFooter name="Dana Kim" email="dana@example.test" providerLabel="Okta" />);
    expect(screen.getByText("Dana Kim")).toBeInTheDocument();
    expect(screen.getByText("Signed in with Okta")).toBeInTheDocument();
    expect(screen.getByText("DK")).toBeInTheDocument();
    const form = screen.getByRole("button", { name: "Sign out" }).closest("form");
    expect(form).toHaveAttribute("method", "post");
    expect(form).toHaveAttribute("action", "/sign-out");
  });

  it("falls back to the email when there is no name", () => {
    render(<UserFooter email="dana@example.test" providerLabel="Okta" />);
    const footer = screen.getByText("dana@example.test").closest("div");
    expect(within(footer as HTMLElement).getByText("DE")).toBeInTheDocument();
  });
});
