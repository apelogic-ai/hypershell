import Link from "@/components/link.tsx";
import { Plus } from "lucide-react";
import { Suspense } from "react";

import { Page } from "@/components/page.tsx";
import { SectionBoundary } from "@/components/section-boundary.tsx";
import { SignInAgain } from "@/components/sections.tsx";
import { ListSkeleton } from "@/components/skeletons.tsx";
import { Button } from "@/components/ui/button";
import { BackendsTable } from "@/components/v3/backends-table";
import { PageHeader } from "@/components/v3/page-header";
import { readWebConfig } from "@/lib/config.ts";
import { backendRows, type BackendList } from "@/lib/onboarding.ts";
import type { Session } from "@/lib/session.ts";
import { userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { userSession } from "@/lib/user-session.ts";

export const dynamic = "force-dynamic";

const RETURN_PATH = "/backends";

// Live per-user data: read on every request, never cached across requests.
async function BackendsSection({ session }: { session: Session }) {
  let list: BackendList;
  try {
    list = await userApiRequest<BackendList>(readWebConfig(), session, "/api/v1/backends");
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={RETURN_PATH} />;
    throw error;
  }
  return <BackendsTable rows={backendRows(list)} now={Date.now()} />;
}

export default async function BackendsPage() {
  const session = await userSession(RETURN_PATH);
  return (
    <Page>
      <PageHeader
        title="Backends"
        actions={
          <Button asChild>
            <Link href="/backends/connect"><Plus aria-hidden="true" />Register backend</Link>
          </Button>
        }
      />
      <SectionBoundary fallback="Backends could not be loaded. Try again shortly.">
        <Suspense fallback={<ListSkeleton label="Loading backends…" />}>
          <BackendsSection session={session} />
        </Suspense>
      </SectionBoundary>
    </Page>
  );
}
