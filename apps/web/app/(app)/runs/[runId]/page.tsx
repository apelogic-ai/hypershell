import { notFound } from "next/navigation";

import { Page } from "@/components/page.tsx";
import { PendingTestRunView, RunDetailView } from "@/components/v3/runs.tsx";
import { readWebConfig } from "@/lib/config.ts";
import type { RunDetail, RunEvent, TestRunRequest } from "@/lib/runs.ts";
import { UserApiError, userApiRequest } from "@/lib/user-api.ts";
import { redirectForExpiredUserToken, userSession } from "@/lib/user-session.ts";
import { stopRun } from "../actions.ts";

export const dynamic = "force-dynamic";

export default async function RunPage({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  const encodedRunId = encodeURIComponent(runId);
  const returnPath = `/runs/${encodedRunId}`;
  const session = await userSession(returnPath);
  try {
    const [detail, { items: events }] = await Promise.all([
      userApiRequest<RunDetail>(readWebConfig(), session, `/api/v1/runs/${encodedRunId}`),
      userApiRequest<{ items: RunEvent[] }>(readWebConfig(), session, `/api/v1/runs/${encodedRunId}/events`),
    ]);
    return <Page><RunDetailView detail={detail} events={events} requestStop={stopRun} /></Page>;
  } catch (error) {
    if (error instanceof UserApiError && error.status === 404) {
      try {
        const request = await userApiRequest<TestRunRequest>(
          readWebConfig(),
          session,
          `/api/v1/test-runs/${encodedRunId}`,
        );
        return <Page><PendingTestRunView request={request} /></Page>;
      } catch (requestError) {
        if (requestError instanceof UserApiError && requestError.status === 404) notFound();
        redirectForExpiredUserToken(requestError, returnPath);
      }
    }
    redirectForExpiredUserToken(error, returnPath);
  }
}
