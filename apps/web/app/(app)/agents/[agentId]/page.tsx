import { Suspense } from "react";

import { Page } from "@/components/page.tsx";
import { SectionBoundary } from "@/components/section-boundary.tsx";
import { SignInAgain } from "@/components/sections.tsx";
import { DetailSkeleton } from "@/components/skeletons.tsx";
import {
  AgentDetailView,
  type AgentDetail,
  type AgentTab,
} from "@/components/v3/agent-detail.tsx";
import { readWebConfig } from "@/lib/config.ts";
import type { AgentReadItem } from "@/lib/onboarding.ts";
import type { RunDetail, RunSummary } from "@/lib/runs.ts";
import type { Session } from "@/lib/session.ts";
import { UserApiError, userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { userSession } from "@/lib/user-session.ts";

import { scanProgress, startScan } from "../../backends/actions.ts";
import { stopRun } from "../../runs/actions.ts";
import { editAgentEnvelope, startAgentTestRun, unregisterAgent } from "../actions.ts";
import { readAgentLaunchers } from "../launchers.ts";

export const dynamic = "force-dynamic";

function decodedAgentId(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function selectedTab(value: string | string[] | undefined): AgentTab {
  const tab = Array.isArray(value) ? value[0] : value;
  return tab === "instances" || tab === "findings" || tab === "runs"
    ? tab
    : "overview";
}

async function recentRuns(session: Session, agentId: string): Promise<RunDetail[]> {
  const config = readWebConfig();
  const query = new URLSearchParams({ agent: agentId, limit: "10" });
  const result = await userApiRequest<{ items: RunSummary[] }>(
    config,
    session,
    `/api/v1/runs?${query.toString()}`,
  );
  return Promise.all(result.items.map((run) =>
    userApiRequest<RunDetail>(config, session, `/api/v1/runs/${encodeURIComponent(run.runId)}`)
  ));
}

async function AgentSummary({ session, agentId, returnPath, tab }: {
  session: Session;
  agentId: string;
  returnPath: string;
  tab: AgentTab;
}) {
  let detail: AgentDetail;
  try {
    detail = await userApiRequest<AgentDetail>(
      readWebConfig(),
      session,
      `/api/v1/agents/${encodeURIComponent(agentId)}`,
    );
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={returnPath} />;
    if (error instanceof UserApiError && error.status === 404) return <p className="notice">This agent was not found.</p>;
    throw error;
  }

  const canManage = session.role === "admin";
  const shouldReadLaunchers = detail.agent.launcherArn !== undefined || canManage;
  let launchers = [];
  let agentItems: AgentReadItem[] = [];
  let launcher;
  let runtime;
  let runs: RunDetail[] = [];
  try {
    [launchers, runs, agentItems] = await Promise.all([
      shouldReadLaunchers ? readAgentLaunchers(session) : Promise.resolve([]),
      tab === "overview" || tab === "runs" ? recentRuns(session, detail.agent.agentId) : Promise.resolve([]),
      canManage
        ? userApiRequest<{ agentItems: AgentReadItem[] }>(readWebConfig(), session, "/api/v1/agents").then((result) => result.agentItems)
        : Promise.resolve([]),
    ]);
    launcher = launchers.find((item) => item.launcherArn === detail.agent.launcherArn);
    runtime = launchers.find((item) => item.launcherArn === detail.agent.agentId);
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={returnPath} />;
    throw error;
  }

  return (
    <AgentDetailView
      detail={detail}
      launcher={launcher}
      runtime={runtime}
      runs={runs}
      tab={tab}
      canManage={canManage}
      isLauncher={agentItems.some((item) => item.launcherArn === detail.agent.agentId)}
      now={Date.now()}
      viewer={{ id: session.userId, ...(session.name === undefined ? {} : { name: session.name }) }}
      actions={{
        edit: editAgentEnvelope,
        remove: unregisterAgent,
        start: startAgentTestRun,
        stop: stopRun,
        scan: { start: startScan, progress: scanProgress },
      }}
    />
  );
}

export default async function AgentPage({ params, searchParams }: {
  params: Promise<{ agentId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [route, query] = await Promise.all([params, searchParams]);
  const agentId = decodedAgentId(route.agentId);
  const tab = selectedTab(query.tab);
  const returnPath = `/agents/${encodeURIComponent(agentId)}${tab === "overview" ? "" : `?tab=${tab}`}`;
  const session = await userSession(returnPath);
  return (
    <Page>
      <SectionBoundary fallback="This agent could not be loaded. Try again shortly.">
        <Suspense fallback={<DetailSkeleton label="Loading the agent…" />}>
          <AgentSummary session={session} agentId={agentId} returnPath={returnPath} tab={tab} />
        </Suspense>
      </SectionBoundary>
    </Page>
  );
}
