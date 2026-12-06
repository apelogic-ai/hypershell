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
    <>
      <div className="relative pb-2.5">
        <TenantCard tenantId={app.tenant.id} />
      </div>
      <SidebarNav />
      <UserFooter name={app.user.name} email={app.user.email} providerLabel={app.user.providerLabel} />
    </>
  );
}
