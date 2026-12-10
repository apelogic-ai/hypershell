import { Suspense } from "react";

import { Page } from "@/components/page.tsx";
import { SectionBoundary } from "@/components/section-boundary.tsx";
import { SignInAgain } from "@/components/sections.tsx";
import { ListSkeleton } from "@/components/skeletons.tsx";
import { Connections } from "@/components/v3/connections";
import { PageHeader } from "@/components/v3/page-header";
import { readWebConfig } from "@/lib/config.ts";
import { jiraProviders, type ConnectionsBackendList } from "@/lib/connections.ts";
import type { Session } from "@/lib/session.ts";
import { userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { userSession } from "@/lib/user-session.ts";

import { createJiraConnection, resolveJiraSiteAddress } from "./actions";

export const dynamic = "force-dynamic";
const RETURN_PATH = "/connections";

async function ConnectionsSection({ session }: { session: Session }) {
  let list: ConnectionsBackendList;
  try {
    list = await userApiRequest<ConnectionsBackendList>(readWebConfig(), session, "/api/v1/backends");
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={RETURN_PATH} />;
    throw error;
  }
  return <Connections
    providers={jiraProviders(list)}
    resolveSite={resolveJiraSiteAddress}
    createConnection={createJiraConnection}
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
