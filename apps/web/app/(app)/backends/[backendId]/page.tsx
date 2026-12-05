import Link from "next/link";
import { Suspense } from "react";
import { Page } from "@/components/page.tsx";
import { DetailSkeleton } from "@/components/skeletons.tsx";

import { readWebConfig } from "@/lib/config.ts";
import { backendRows, discoveryText, type BackendList, type DiscoveryView } from "@/lib/onboarding.ts";
import type { Session } from "@/lib/session.ts";
import { UserApiError, userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { userSession } from "@/lib/user-session.ts";
import { SectionBoundary } from "@/components/section-boundary.tsx";
import { formatTime, SignInAgain } from "@/components/sections.tsx";
import { runDiscovery } from "../actions.ts";

export const dynamic = "force-dynamic";

async function AccountSummary({ session, backendId, returnPath }: {
  session: Session;
  backendId: string;
  returnPath: string;
}) {
  let list: BackendList;
  try {
    list = await userApiRequest<BackendList>(readWebConfig(), session, "/api/v1/backends");
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={returnPath} />;
    throw error;
  }
  const row = backendRows(list).find((candidate) => candidate.id === backendId);
  if (row === undefined) return <p className="notice">This account is not connected to your organization.</p>;
  return (
    <dl>
      <dt>Name</dt><dd>{row.name}</dd>
      <dt>Account ID</dt><dd>{row.id}</dd>
      <dt>Registered</dt><dd>{row.registeredAt ? formatTime(row.registeredAt) : "Unknown"}</dd>
      <dt>Last heard from</dt><dd>{row.lastHeartbeatAt ? formatTime(row.lastHeartbeatAt) : "Not heard from yet"}</dd>
      <dt>Last discovery</dt><dd>{row.lastDiscoveryAt ? formatTime(row.lastDiscoveryAt) : "Not discovered yet"}</dd>
    </dl>
  );
}

async function DiscoveryResult({ session, backendId, requestId, returnPath }: {
  session: Session;
  backendId: string;
  requestId: string;
  returnPath: string;
}) {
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
      return <p className="notice">This discovery was not found.</p>;
    }
    throw error;
  }
  const settled = view.status === "done" || view.status === "failed";
  return (
    <>
      <p className="notice">{discoveryText(view)}</p>
      {view.status === "done" ? <Link href="/agents">See the agents</Link> : null}
      {settled ? null : <Link href={`${returnPath}?discovery=${encodeURIComponent(requestId)}`}>Refresh</Link>}
    </>
  );
}

export default async function BackendPage({ params, searchParams }: {
  params: Promise<{ backendId: string }>;
  searchParams: Promise<{ discovery?: string | string[] }>;
}) {
  const { backendId } = await params;
  const { discovery } = await searchParams;
  const returnPath = `/backends/${encodeURIComponent(backendId)}`;
  const session = await userSession(returnPath);
  const requestId = typeof discovery === "string" && discovery.length > 0 ? discovery : undefined;
  return (
    <Page>
      <h1>Connected account</h1>
      <SectionBoundary fallback="This account could not be loaded. Try again shortly.">
        <Suspense fallback={<DetailSkeleton label="Loading the account…" />}>
          <AccountSummary session={session} backendId={backendId} returnPath={returnPath} />
        </Suspense>
      </SectionBoundary>
      <h2>Discovery</h2>
      <p className="notice">Discovery asks the account to report the agents and gateways it runs.</p>
      <form action={runDiscovery}>
        <input type="hidden" name="backendId" value={backendId} />
        <button type="submit">Run discovery</button>
      </form>
      {requestId === undefined ? null : (
        <SectionBoundary fallback="The discovery result could not be loaded. Try again shortly.">
          <Suspense fallback={<DetailSkeleton label="Checking the discovery…" />}>
            <DiscoveryResult session={session} backendId={backendId} requestId={requestId} returnPath={returnPath} />
          </Suspense>
        </SectionBoundary>
      )}
    </Page>
  );
}
