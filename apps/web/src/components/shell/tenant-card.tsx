import { initials } from "./initials";

// The signed-in tenant. A session is bound to one tenant, so there is nothing to switch to yet.
export function TenantCard({ tenantId }: { tenantId: string }) {
  return (
    <div className="flex w-full items-center gap-2.5 rounded-[9px] border border-tenant-line bg-background px-2.5 py-2 text-foreground">
      <span className="inline-grid size-[30px] shrink-0 place-items-center rounded-nav bg-black text-xs font-semibold text-white">
        {initials(tenantId)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="truncate text-[13px] font-bold">{tenantId}</span>
        <span className="truncate text-xs text-muted-foreground">Tenant</span>
      </span>
    </div>
  );
}
