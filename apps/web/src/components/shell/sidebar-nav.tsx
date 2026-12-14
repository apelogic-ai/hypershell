"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { cn } from "cn";

// Only screens that exist are listed; the rest of the prototype's nav arrives with their pages.
const GROUPS = [
  { label: "Overview", items: [{ label: "Home", href: "/" }] },
  {
    label: "Govern",
    items: [
      { label: "Agents", href: "/agents" },
      { label: "Runs", href: "/runs" },
      { label: "Approvals", href: "/held-runs" },
    ],
  },
  {
    label: "Tenant",
    items: [
      { label: "Connections", href: "/connections" },
      { label: "Backends", href: "/backends" },
    ],
  },
] as const;

function isCurrent(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

export function SidebarNav() {
  const pathname = usePathname();
  return (
    <>
      {GROUPS.map((group) => (
        <div key={group.label}>
          <div className="px-2.5 pt-3 pb-1 text-[11px] font-bold tracking-[.06em] text-sidebar-heading uppercase">
            {group.label}
          </div>
          <nav aria-label={group.label} className="flex flex-col gap-0.5">
            {group.items.map((item) => {
              const current = isCurrent(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  // A page loads only its own data; the sidebar never fetches every destination ahead.
                  prefetch={false}
                  aria-current={current ? "page" : undefined}
                  className={cn(
                    "flex h-9 w-full items-center gap-2.5 rounded-nav px-2.5 text-sm text-nav-text no-underline",
                    "hover:bg-custard hover:text-nav-text",
                    current && "bg-hunter font-semibold text-white hover:bg-hunter hover:text-white",
                  )}
                >
                  <span className="flex-1">{item.label}</span>
                </Link>
              );
            })}
          </nav>
        </div>
      ))}
    </>
  );
}
