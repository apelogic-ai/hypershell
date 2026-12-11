import type { AppState } from "@/lib/app-context.tsx";
import { Button } from "@/components/ui/button";
import { PageHeader } from "./page-header";

const fields = (app: AppState) => [
  ["Name", app.user.name ?? "Not provided"],
  ["Email", app.user.email ?? "Not provided"],
  ["User ID", app.user.id],
  ["Tenant", app.tenant.id],
  ["Sign-in provider", app.user.providerLabel],
] as const;

export function AccountSettings({ app }: { app: AppState }) {
  return (
    <>
      <PageHeader title="Account" />
      <section aria-labelledby="account-details" className="overflow-hidden rounded-card border bg-card">
        <div className="border-b bg-table-head px-5 py-4">
          <h2 id="account-details" className="m-0 text-sm font-bold text-hunter">Account details</h2>
        </div>
        <dl className="m-0 divide-y divide-row-line">
          {fields(app).map(([label, value]) => (
            <div key={label} className="grid gap-1 px-5 py-3.5 sm:grid-cols-[180px_1fr] sm:gap-5">
              <dt className="text-xs font-semibold text-muted-foreground">{label}</dt>
              <dd className="m-0 break-words text-sm">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="border-t px-5 py-4">
          <form method="post" action="/sign-out">
            <button type="submit">Sign out</button>
          </form>
        </div>
      </section>

      <section aria-labelledby="danger-zone" className="overflow-hidden rounded-card border border-red-700 bg-card">
        <div className="border-b border-red-700 bg-red-50 px-5 py-4">
          <h2 id="danger-zone" className="m-0 text-sm font-bold text-red-700">Danger zone</h2>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div>
            <h3 className="m-0 text-sm font-semibold">Delete account</h3>
            <p className="mt-1 mb-0 text-xs text-muted-foreground">Permanently remove this account from HyperShell.</p>
          </div>
          <Button
            type="button"
            variant="destructiveOutline"
            disabled
            aria-label="Delete account — Not available yet"
          >
            Delete account · Not available yet
          </Button>
        </div>
      </section>
    </>
  );
}
