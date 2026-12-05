import type { ReactNode } from "react";

import type { AppState } from "@/lib/app-context.tsx";
import { SidebarNav } from "./sidebar-nav";
import { TenantCard } from "./tenant-card";
import { UserFooter } from "./user-footer";

// The prototype's frame: a 236 px custard sidebar that wraps above the content on narrow screens.
export function AppShell({ app, children }: { app: AppState; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-wrap">
      <aside className="flex max-w-full flex-[1_1_236px] flex-col gap-1 border-r border-sidebar-line bg-sidebar px-3 pt-5 pb-4">
        <div className="flex h-9 items-center px-2 pb-4 box-content">
          <span className="text-[22px] leading-none font-extrabold tracking-[-0.02em] text-foreground">HyperShell</span>
        </div>
        <div className="relative pb-2.5">
          <TenantCard tenantId={app.tenant.id} />
        </div>
        <SidebarNav />
        <UserFooter name={app.user.name} email={app.user.email} providerLabel={app.user.providerLabel} />
      </aside>
      <main className="min-w-0 flex-[999_1_560px]">{children}</main>
    </div>
  );
}
