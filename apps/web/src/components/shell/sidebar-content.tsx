import type { AppState } from "@/lib/app-context.tsx";
import { SidebarNav } from "./sidebar-nav";
import { TenantCard } from "./tenant-card";
import { UserFooter } from "./user-footer";

// Text wordmark until a vector logo arrives.
export function Wordmark() {
  return <span className="text-[22px] leading-none font-extrabold tracking-[-0.02em] text-foreground">HyperShell</span>;
}

// What the sidebar holds, shared by the wide-screen sidebar and the narrow-screen menu.
export function SidebarContent({ app }: { app: AppState }) {
  return (
    <div className="contents min-[800px]:flex min-[800px]:min-h-0 min-[800px]:flex-1 min-[800px]:flex-col">
      <div className="min-[800px]:min-h-0 min-[800px]:flex-1 min-[800px]:overflow-y-auto">
        <div className="relative pb-2.5">
          <TenantCard tenantId={app.tenant.id} />
        </div>
        <SidebarNav />
      </div>
      <UserFooter name={app.user.name} email={app.user.email} role={app.user.role} />
    </div>
  );
}
