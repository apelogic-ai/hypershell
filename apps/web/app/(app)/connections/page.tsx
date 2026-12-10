import { Suspense } from "react";

import { Page } from "@/components/page.tsx";
import { SectionBoundary } from "@/components/section-boundary.tsx";
import { SignInAgain } from "@/components/sections.tsx";
import { ListSkeleton } from "@/components/skeletons.tsx";
import { Connections } from "@/components/v3/connections";
import { PageHeader } from "@/components/v3/page-header";
import { readWebConfig } from "@/lib/config.ts";
import {
  jiraProviders,
  type ConnectionList,
  type ConnectionsBackendList,
} from "@/lib/connections.ts";
import type { Session } from "@/lib/session.ts";
import { userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { userSession } from "@/lib/user-session.ts";

import { createJiraConnection, deleteConnection, resolveJiraSiteAddress } from "./actions";

export const dynamic = "force-dynamic";
const RETURN_PATH = "/connections";

async function ConnectionsSection({ session }: { session: Session }) {
  let backends: ConnectionsBackendList;
  let connections: ConnectionList;
  try {
    [backends, connections] = await Promise.all([
      userApiRequest<ConnectionsBackendList>(readWebConfig(), session, "/api/v1/backends"),
      userApiRequest<ConnectionList>(readWebConfig(), session, "/api/v1/connections"),
    ]);
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={RETURN_PATH} />;
    throw error;
  }
  return <Connections
    providers={jiraProviders(backends)}
    connections={connections}
    resolveSite={resolveJiraSiteAddress}
    createConnection={createJiraConnection}
    deleteConnection={deleteConnection}
  />;
}

export default async function ConnectionsPage() {
  const session = await userSession(RETURN_PATH);
  return (
    <Page>
      <PageHeader title="Connections" />
      <SectionBoundary fallback="Connections could not be loaded. Try again shortly.">
        <Suspense fallback={<ListSkeleton label="Loading connections…" />}>
          <ConnectionsSection session={session} />
        </Suspense>
      </SectionBoundary>
    </Page>
  );
}
