import Link from "next/link";

import { initials } from "./initials";

export function UserFooter({ name, email, role }: {
  name?: string;
  email?: string;
  role: "admin" | "member";
}) {
  const display = name || email || "Signed in";
  return (
    <div className="mt-auto border-t border-sidebar-line px-1 pt-3">
      <Link
        href="/settings"
        prefetch={false}
        className="flex items-center gap-2.5 rounded-nav px-1 py-1 text-foreground no-underline hover:bg-custard hover:text-foreground"
      >
        <span className="inline-grid size-8 shrink-0 place-items-center rounded-full bg-custard text-xs font-semibold text-info-foreground">
          {initials(display)}
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate text-[13px] font-semibold">{display}</span>
          {role === "admin" ? (
            <span className="rounded-badge bg-hu px-1.5 py-0.5 text-[10px] font-semibold text-hu-foreground">Admin</span>
          ) : null}
        </span>
      </Link>
    </div>
  );
}
