import Link from "next/link";
import { Suspense } from "react";

import { Page } from "@/components/page.tsx";
import { SectionBoundary } from "@/components/section-boundary.tsx";
import { SignInAgain } from "@/components/sections.tsx";
import { DetailSkeleton } from "@/components/skeletons.tsx";
import { BackendFindingDetail } from "@/components/v3/backend-finding-detail.tsx";
import { PageHeader } from "@/components/v3/page-header.tsx";
import type { BackendInventoryView } from "@/lib/backend-detail.ts";
import { readWebConfig } from "@/lib/config.ts";
import type { Session } from "@/lib/session.ts";
import { UserApiError, userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { userSession } from "@/lib/user-session.ts";

export const dynamic = "force-dynamic";

function findingsHref(backendId: string): string {
  return `/backends/${encodeURIComponent(backendId)}?tab=findings`;
}

function unavailable(backendId: string, message: string) {
  return (
    <>
      <PageHeader title="Finding" back={{ href: findingsHref(backendId), label: "← Findings" }} />
      <p className="notice">{message}</p>
      <Link href={findingsHref(backendId)}>Back to current findings</Link>
    </>
  );
}

async function FindingSection({ session, backendId, findingIndex, report, returnPath }: {
  session: Session;
  backendId: string;
  findingIndex: number;
  report: string;
  returnPath: string;
}) {
  let view: BackendInventoryView;
  try {
    view = await userApiRequest<BackendInventoryView>(
      readWebConfig(),
      session,
      `/api/v1/backends/${encodeURIComponent(backendId)}/inventory`,
    );
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={returnPath} />;
    if (error instanceof UserApiError && error.status === 404) {
      return unavailable(backendId, "This backend or inventory report was not found.");
    }
    throw error;
  }
  if (view.inventory.graphStatus?.status !== "reported" || view.inventory.graph === undefined) {
    return unavailable(backendId, "This backend has not reported a neutral governance graph for the finding.");
  }
  return (
    <BackendFindingDetail
      view={view}
      findingIndex={findingIndex}
      expectedReportedAt={report}
    />
  );
}

export default async function BackendFindingPage({ params, searchParams }: {
  params: Promise<{ backendId: string; findingIndex: string }>;
  searchParams: Promise<{ report?: string | string[] }>;
}) {
  const { backendId, findingIndex: findingIndexValue } = await params;
  const { report: reportValue } = await searchParams;
  const report = typeof reportValue === "string" ? reportValue : "";
  const findingIndex = /^\d+$/u.test(findingIndexValue) ? Number(findingIndexValue) : -1;
  const path = `/backends/${encodeURIComponent(backendId)}/findings/${encodeURIComponent(findingIndexValue)}`;
  const returnPath = report === "" ? path : `${path}?report=${encodeURIComponent(report)}`;
  const session = await userSession(returnPath);
  return (
    <Page>
      <SectionBoundary fallback="This finding could not be loaded. Try again shortly.">
        <Suspense fallback={<DetailSkeleton label="Loading the finding…" />}>
          <FindingSection
            session={session}
            backendId={backendId}
            findingIndex={findingIndex}
            report={report}
            returnPath={returnPath}
          />
        </Suspense>
      </SectionBoundary>
    </Page>
  );
}
