import { Suspense } from "react";
import { Page } from "@/components/page.tsx";
import { DetailSkeleton } from "@/components/skeletons.tsx";

import { readWebConfig } from "@/lib/config.ts";
import { agentRows, type AgentReadItem, type AgentRuntime } from "@/lib/onboarding.ts";
import type { Session } from "@/lib/session.ts";
import { UserApiError, userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { userSession } from "@/lib/user-session.ts";
import { SectionBoundary } from "@/components/section-boundary.tsx";
import { SignInAgain } from "@/components/sections.tsx";

export const dynamic = "force-dynamic";

interface AgentDetail {
  agent: AgentReadItem;
  runtimes: AgentRuntime[];
  gateways?: Array<{ gatewayId: string; name?: string }>;
}

async function AgentSummary({ session, agentId, returnPath }: {
  session: Session;
  agentId: string;
  returnPath: string;
}) {
  let detail: AgentDetail;
  try {
    detail = await userApiRequest<AgentDetail>(
      readWebConfig(), session, `/api/v1/agents/${encodeURIComponent(agentId)}`,
    );
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={returnPath} />;
    if (error instanceof UserApiError && error.status === 404) return <p className="notice">This agent was not found.</p>;
    throw error;
  }
  const runtime = detail.runtimes[0];
  const [row] = agentRows([detail.agent]);
  const gaps = (runtime?.governanceGaps ?? []).flatMap((gap) => gap.summary ? [gap.summary] : []);
  const gateways = detail.gateways ?? [];
  return (
    <>
      <dl>
        <dt>Name</dt><dd>{row!.name}</dd>
        <dt>Assurance</dt><dd>{row!.assurance}</dd>
        <dt>Agent ID</dt><dd className="break-all font-mono text-sm">{row!.id}</dd>
        {row!.status === undefined ? null : <><dt>Status</dt><dd>{row!.status.toLowerCase()}</dd></>}
        {runtime === undefined ? null : <><dt>Governance</dt><dd>{row!.governance}</dd></>}
        {detail.agent.launcherArn === undefined ? null : <><dt>Launcher</dt><dd className="break-all font-mono text-sm">{detail.agent.launcherArn}</dd></>}
        {detail.agent.owner === undefined ? null : <><dt>Owner</dt><dd>{detail.agent.owner}</dd></>}
        {detail.agent.definitionHash === undefined ? null : <><dt>Definition hash</dt><dd className="break-all font-mono text-sm">{detail.agent.definitionHash}</dd></>}
      </dl>
      {gaps.length === 0 ? null : (
        <>
          <h2>What keeps it from being governed</h2>
          <ul className="rows">{gaps.map((gap) => <li key={gap}>{gap}</li>)}</ul>
        </>
      )}
      {gateways.length === 0 ? null : (
        <>
          <h2>Reached through</h2>
          <ul className="rows">{gateways.map((gateway) => <li key={gateway.gatewayId}>{gateway.name ?? gateway.gatewayId}</li>)}</ul>
        </>
      )}
    </>
  );
}

export default async function AgentPage({ params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  const returnPath = `/agents/${encodeURIComponent(agentId)}`;
  const session = await userSession(returnPath);
  return (
    <Page>
      <h1>Agent</h1>
      <SectionBoundary fallback="This agent could not be loaded. Try again shortly.">
        <Suspense fallback={<DetailSkeleton label="Loading the agent…" />}>
          <AgentSummary session={session} agentId={agentId} returnPath={returnPath} />
        </Suspense>
      </SectionBoundary>
    </Page>
  );
}
