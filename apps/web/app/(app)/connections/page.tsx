import { Suspense } from "react";

import { Page } from "@/components/page.tsx";
import { SectionBoundary } from "@/components/section-boundary.tsx";
import { SignInAgain } from "@/components/sections.tsx";
import { ListSkeleton } from "@/components/skeletons.tsx";
import { Connections } from "@/components/v3/connections";
import { PageHeader } from "@/components/v3/page-header";
import { delegatedConnectionsEnabled, readWebConfig } from "@/lib/config.ts";
import {
  connectionBackends,
  visibleConnections,
  type ConnectionList,
  type ConnectionsBackendList,
} from "@/lib/connections.ts";
import type { Session } from "@/lib/session.ts";
import { userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { userSession } from "@/lib/user-session.ts";

import { createConnection, deleteConnection, startAuthorization } from "./actions";

export const dynamic = "force-dynamic";
const RETURN_PATH = "/connections";

async function ConnectionsSection({ session, selectedBackendId }: { session: Session; selectedBackendId?: string }) {
  const config = readWebConfig();
  let backends: ConnectionsBackendList;
  let connections: ConnectionList;
  try {
    [backends, connections] = await Promise.all([
      userApiRequest<ConnectionsBackendList>(config, session, "/api/v1/backends"),
      userApiRequest<ConnectionList>(config, session, "/api/v1/connections"),
    ]);
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={RETURN_PATH} />;
    throw error;
  }
  return <Connections
    backends={connectionBackends(backends, Date.now())}
    selectedBackendId={selectedBackendId}
    connections={visibleConnections(connections)}
    createConnection={createConnection}
    deleteConnection={deleteConnection}
    startAuthorization={startAuthorization}
    delegatedConnectionsEnabled={delegatedConnectionsEnabled(config, session.tenantId)}
    canManageConnections={session.role === "admin"}
    currentUserId={session.userId}
    currentUserLabel={session.name?.trim() || session.email?.trim() || undefined}
  />;
}

export default async function ConnectionsPage({ searchParams }: { searchParams: Promise<{ backend?: string | string[] }> }) {
  const session = await userSession(RETURN_PATH);
  const { backend } = await searchParams;
  const selectedBackendId = typeof backend === "string" ? backend : undefined;
  return (
    <Page>
      <PageHeader title="Connections" />
      <SectionBoundary fallback="Connections could not be loaded. Try again shortly.">
        <Suspense fallback={<ListSkeleton label="Loading connections…" />}>
          <ConnectionsSection session={session} selectedBackendId={selectedBackendId} />
        </Suspense>
      </SectionBoundary>
    </Page>
  );
}
