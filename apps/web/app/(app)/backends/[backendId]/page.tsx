import { cache, Suspense } from "react";
import Link from "next/link";

import { Page } from "@/components/page.tsx";
import { SectionBoundary } from "@/components/section-boundary.tsx";
import { SignInAgain } from "@/components/sections.tsx";
import { DetailSkeleton, ListSkeleton } from "@/components/skeletons.tsx";
import {
  BackendGovernorFacts,
  BackendInventoryTables,
  BackendMetadata,
  BackendScans,
  BackendTabs,
} from "@/components/v3/backend-detail";
import { BackendFindings } from "@/components/v3/backend-findings";
import { BackendMap } from "@/components/v3/backend-map";
import { PageHeader } from "@/components/v3/page-header";
import { Button } from "@/components/ui/button";
import { ScanNow } from "@/components/v3/scan-now";
import {
  activeScan,
  backendTab,
  graphNotReportedText,
  inventoryCount,
  type BackendInventoryView,
  type BackendTab,
  type DiscoveryRequestItem,
} from "@/lib/backend-detail.ts";
import { readWebConfig } from "@/lib/config.ts";
import { relativeAge, shortDateTime } from "@/lib/format.ts";
import { backendRows, type BackendList } from "@/lib/onboarding.ts";
import type { Session } from "@/lib/session.ts";
import { UserApiError, userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { userSession } from "@/lib/user-session.ts";
import { scanProgress, startScan } from "../actions.ts";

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

// A requested scan that is still queued or running when the page is rendered, so the button shows it at once.
// The button works without this, so a failed read is not a reason to fail the header.
async function scanInProgress(session: Session, backendId: string): Promise<string | undefined> {
  try {
    return activeScan((await readRequests(session, backendId)).items, Date.now());
  } catch {
    return undefined;
  }
}

// When the backend last completed a scan: the time of its latest inventory report, however it was started.
// "never" when it has not reported; nothing when the report could not be read, which is not the same thing.
async function lastScanned(session: Session, backendId: string) {
  let at: string | undefined;
  try {
    at = (await readInventory(session, backendId))?.reportedAt;
  } catch {
    return undefined;
  }
  if (at === undefined) return "never" as const;
  return { at, ago: relativeAge(at, Date.now()), exact: `${shortDateTime(at)} UTC` };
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
        actions={<Button asChild variant="outline"><Link href={`/connections?backend=${encodeURIComponent(backendId)}`}>Connections</Link></Button>}
      />
      <BackendMetadata
        backendId={backendId}
        kind={backend.row.kind}
        profile={backend.row.profile}
        heard={backend.row.lastHeartbeatAt !== undefined}
      />
    </div>
  );
}

async function TabsWithCount({ session, backendId, current }: { session: Session; backendId: string; current: BackendTab }) {
  const connected = await connectedBackend(session, backendId).catch(() => undefined);
  const [view, activeRequestId, scanned] = connected === undefined
    ? [undefined, undefined, undefined] as const
    : await Promise.all([
      readInventory(session, backendId).catch(() => undefined),
      scanInProgress(session, backendId),
      lastScanned(session, backendId),
    ]);
  return (
    <BackendTabs
      backendId={backendId}
      current={current}
      inventoryCount={view === undefined ? undefined : inventoryCount(view.inventory)}
      findingCount={view?.inventory.graphStatus?.status === "reported" ? view.inventory.graph?.findings.length : undefined}
      controls={connected === undefined ? undefined : (
        <ScanNow
          backendId={backendId}
          activeRequestId={activeRequestId}
          lastScanned={scanned}
          start={startScan}
          progress={scanProgress}
        />
      )}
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
  if (view.inventory.graphStatus?.status !== "reported" || view.inventory.graph === undefined) {
    return <p className="notice">{graphNotReportedText(view.inventory)}</p>;
  }
  if (show === "map") return <BackendMap view={view} />;
  if (show === "findings") return <BackendFindings view={view} profile={backend.row.profile} />;
  return <BackendInventoryTables view={view} />;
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

export default async function BackendPage({ params, searchParams }: {
  params: Promise<{ backendId: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const { backendId } = await params;
  const { tab } = await searchParams;
  const current = backendTab(tab);
  const returnPath = `/backends/${encodeURIComponent(backendId)}`;
  const session = await userSession(returnPath);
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
