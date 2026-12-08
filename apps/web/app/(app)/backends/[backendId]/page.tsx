import Link from "next/link";
import { cache, Suspense } from "react";

import { Page } from "@/components/page.tsx";
import { SectionBoundary } from "@/components/section-boundary.tsx";
import { SignInAgain } from "@/components/sections.tsx";
import { DetailSkeleton, ListSkeleton } from "@/components/skeletons.tsx";
import { Button } from "@/components/ui/button";
import {
  BackendBadges,
  BackendGovernorFacts,
  BackendInventoryTables,
  BackendScans,
  BackendTabs,
} from "@/components/v3/backend-detail";
import { BackendFindings } from "@/components/v3/backend-findings";
import { BackendMap } from "@/components/v3/backend-map";
import { PageHeader } from "@/components/v3/page-header";
import {
  backendTab,
  inventoryCount,
  type BackendInventoryView,
  type BackendTab,
  type DiscoveryRequestItem,
} from "@/lib/backend-detail.ts";
import { readWebConfig } from "@/lib/config.ts";
import { backendRows, discoveryText, type BackendList, type DiscoveryView } from "@/lib/onboarding.ts";
import type { Session } from "@/lib/session.ts";
import { UserApiError, userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { userSession } from "@/lib/user-session.ts";
import { runDiscovery } from "../actions.ts";

export const dynamic = "force-dynamic";

// Live per-user data, each read once per request and shared by the sections that need it.
const readBackends = cache((session: Session) =>
  userApiRequest<BackendList>(readWebConfig(), session, "/api/v1/backends"));

// Not found until the backend reports its first inventory.
const readInventory = cache(async (session: Session, backendId: string) => {
  try {
    return await userApiRequest<BackendInventoryView>(
      readWebConfig(), session, `/api/v1/backends/${encodeURIComponent(backendId)}/inventory`,
    );
  } catch (error) {
    if (error instanceof UserApiError && error.status === 404) return undefined;
    throw error;
  }
});

const readRequests = cache((session: Session, backendId: string) =>
  userApiRequest<{ items: DiscoveryRequestItem[] }>(
    readWebConfig(), session, `/api/v1/backends/${encodeURIComponent(backendId)}/discovery-requests`,
  ));

interface SectionProps { session: Session; backendId: string; returnPath: string }

async function connectedBackend(session: Session, backendId: string) {
  const list = await readBackends(session);
  const item = list.items.find((backend) => backend.metadata.id === backendId);
  const row = backendRows(list).find((candidate) => candidate.id === backendId);
  return item === undefined || row === undefined ? undefined : { item, row };
}

function ScanNow({ backendId }: { backendId: string }) {
  return (
    <form action={runDiscovery}>
      <input type="hidden" name="backendId" value={backendId} />
      <Button type="submit" variant="outline">Scan now</Button>
    </form>
  );
}

async function BackendHeader({ session, backendId, returnPath }: SectionProps) {
  let backend: Awaited<ReturnType<typeof connectedBackend>>;
  try {
    backend = await connectedBackend(session, backendId);
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={returnPath} />;
    throw error;
  }
  if (backend === undefined) {
    return (
      <>
        <PageHeader title="Backend" back={{ href: "/backends", label: "← Backends" }} />
        <p className="notice">This backend is not connected to your organization.</p>
      </>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <PageHeader
        title={backend.row.name}
        back={{ href: "/backends", label: "← Backends" }}
        badges={<BackendBadges kind={backend.row.kind} profile={backend.row.profile} heard={backend.row.lastHeartbeatAt !== undefined} />}
        actions={<ScanNow backendId={backendId} />}
      />
      <p className="m-0 font-mono text-xs text-muted-foreground">Backend ID {backendId}</p>
    </div>
  );
}

async function TabsWithCount({ session, backendId, current }: { session: Session; backendId: string; current: BackendTab }) {
  const connected = await connectedBackend(session, backendId).catch(() => undefined);
  const view = connected === undefined ? undefined : await readInventory(session, backendId).catch(() => undefined);
  return (
    <BackendTabs
      backendId={backendId}
      current={current}
      inventoryCount={view && inventoryCount(view.inventory)}
      findingCount={view?.inventory.findings.length}
    />
  );
}

// Map, Inventory and Findings all show the latest inventory report, each in its own way.
async function InventorySection({ session, backendId, returnPath, show }: SectionProps & { show: "map" | "inventory" | "findings" }) {
  let backend: Awaited<ReturnType<typeof connectedBackend>>;
  let view: BackendInventoryView | undefined;
  try {
    backend = await connectedBackend(session, backendId);
    if (backend === undefined) return null;
    view = await readInventory(session, backendId);
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={returnPath} />;
    throw error;
  }
  if (view === undefined) {
    return <p className="notice">This backend hasn&apos;t reported its inventory yet. Use Scan now to ask for it.</p>;
  }
  if (show === "map") return <BackendMap view={view} />;
  if (show === "findings") return <BackendFindings view={view} />;
  return <BackendInventoryTables view={view} backendName={backend.row.name} />;
}

async function GovernorSummary({ session, backendId, returnPath }: SectionProps) {
  let backend: Awaited<ReturnType<typeof connectedBackend>>;
  try {
    backend = await connectedBackend(session, backendId);
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={returnPath} />;
    throw error;
  }
  if (backend === undefined) return null;
  return (
    <BackendGovernorFacts
      now={Date.now()}
      apiVersion={backend.item.apiVersion}
      lastHeartbeatAt={backend.row.lastHeartbeatAt}
      registeredAt={backend.row.registeredAt}
      governorVersion={backend.row.governorVersion}
      profile={backend.row.profile}
    />
  );
}

async function ScansSection({ session, backendId, returnPath }: SectionProps) {
  let latest: BackendInventoryView | undefined;
  let requests: DiscoveryRequestItem[];
  try {
    if (await connectedBackend(session, backendId) === undefined) return null;
    [latest, { items: requests }] = await Promise.all([
      readInventory(session, backendId),
      readRequests(session, backendId),
    ]);
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={returnPath} />;
    throw error;
  }
  return <BackendScans latest={latest} requests={requests} />;
}

async function DiscoveryResult({ session, backendId, requestId, returnPath }: SectionProps & { requestId: string }) {
  let view: DiscoveryView;
  try {
    view = await userApiRequest<DiscoveryView>(
      readWebConfig(),
      session,
      `/api/v1/backends/${encodeURIComponent(backendId)}/discovery-requests/${encodeURIComponent(requestId)}`,
    );
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={returnPath} />;
    if (error instanceof UserApiError && error.status === 404) {
      return <p className="notice">This scan was not found.</p>;
    }
    throw error;
  }
  const settled = view.status === "done" || view.status === "failed";
  return (
    <p className="notice">
      {discoveryText(view)}{" "}
      {settled ? null : <Link href={`${returnPath}?tab=governor&discovery=${encodeURIComponent(requestId)}`}>Refresh</Link>}
    </p>
  );
}

export default async function BackendPage({ params, searchParams }: {
  params: Promise<{ backendId: string }>;
  searchParams: Promise<{ discovery?: string | string[]; tab?: string | string[] }>;
}) {
  const { backendId } = await params;
  const { discovery, tab } = await searchParams;
  const current = backendTab(tab);
  const returnPath = `/backends/${encodeURIComponent(backendId)}`;
  const session = await userSession(returnPath);
  const requestId = typeof discovery === "string" && discovery.length > 0 ? discovery : undefined;
  const props = { session, backendId, returnPath };
  return (
    <Page>
      <SectionBoundary fallback="This backend could not be loaded. Try again shortly.">
        <Suspense fallback={<DetailSkeleton label="Loading the backend…" />}>
          <BackendHeader {...props} />
        </Suspense>
      </SectionBoundary>
      <Suspense fallback={<BackendTabs backendId={backendId} current={current} />}>
        <TabsWithCount session={session} backendId={backendId} current={current} />
      </Suspense>
      {requestId === undefined ? null : (
        <SectionBoundary fallback="The scan could not be loaded. Try again shortly.">
          <Suspense fallback={<DetailSkeleton label="Checking the scan…" />}>
            <DiscoveryResult {...props} requestId={requestId} />
          </Suspense>
        </SectionBoundary>
      )}
      {current !== "governor" ? (
        <SectionBoundary fallback="The inventory could not be loaded. Try again shortly.">
          <Suspense fallback={<ListSkeleton label="Loading the inventory…" />}>
            <InventorySection {...props} show={current} />
          </Suspense>
        </SectionBoundary>
      ) : (
        <>
          <SectionBoundary fallback="The Governor summary could not be loaded. Try again shortly.">
            <Suspense fallback={<DetailSkeleton label="Loading the Governor summary…" />}>
              <GovernorSummary {...props} />
            </Suspense>
          </SectionBoundary>
          <SectionBoundary fallback="The scans could not be loaded. Try again shortly.">
            <Suspense fallback={<ListSkeleton label="Loading the scans…" />}>
              <ScansSection {...props} />
            </Suspense>
          </SectionBoundary>
        </>
      )}
    </Page>
  );
}
