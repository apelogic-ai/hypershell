import { notFound } from "next/navigation";

import { Page } from "@/components/page.tsx";
import type { AgentDetail } from "@/components/v3/agent-detail.tsx";
import { PendingTestRunView, RunDetailView, type RunContext } from "@/components/v3/runs.tsx";
import { readWebConfig } from "@/lib/config.ts";
import { agentEntries, type RunDetail, type RunEvent, type TestRunRequest } from "@/lib/runs.ts";
import type { Session } from "@/lib/session.ts";
import { UserApiError, userApiRequest } from "@/lib/user-api.ts";
import { redirectForExpiredUserToken, userSession } from "@/lib/user-session.ts";
import { stopRun } from "../actions.ts";

export const dynamic = "force-dynamic";

// A run is a test run when its test-run request has the run's ID. Then the page names the agent and its entries,
// as far as they can be read; anything unreadable is simply left out.
async function testRunContext(session: Session, detail: RunDetail): Promise<RunContext["testRun"]> {
  const config = readWebConfig();
  const request = await userApiRequest<TestRunRequest>(config, session, `/api/v1/test-runs/${encodeURIComponent(detail.runId)}`)
    .catch(() => undefined);
  if (request === undefined) return undefined;
  const agent = await userApiRequest<AgentDetail>(config, session, `/api/v1/agents/${encodeURIComponent(detail.agentId)}`)
    .catch(() => undefined);
  return {
    agentName: agent?.agent.displayName ?? detail.agentId,
    entries: agentEntries(agent?.graphStatus?.status === "reported" ? agent.graph : undefined, detail.agentId),
  };
}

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
    const context: RunContext = {
      viewer: { id: session.userId, ...(session.name === undefined ? {} : { name: session.name }) },
      testRun: await testRunContext(session, detail),
    };
    return <Page><RunDetailView detail={detail} events={events} requestStop={stopRun} context={context} /></Page>;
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
