import { Suspense } from "react";

import { readWebConfig } from "../../../src/lib/config.ts";
import { agentRows, type AgentRuntime } from "../../../src/lib/onboarding.ts";
import type { Session } from "../../../src/lib/session.ts";
import { UserApiError, userApiRequest, UserSignInRequired } from "../../../src/lib/user-api.ts";
import { userSession } from "../../../src/lib/user-session.ts";
import { SectionBoundary } from "../../section-boundary.tsx";
import { Nav, SignInAgain } from "../../sections.tsx";

export const dynamic = "force-dynamic";

interface AgentDetail {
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
  if (runtime === undefined) return <p className="notice">This agent was not found.</p>;
  const [row] = agentRows([runtime]);
  const gaps = (runtime.governanceGaps ?? []).flatMap((gap) => gap.summary ? [gap.summary] : []);
  const gateways = detail.gateways ?? [];
  return (
    <>
      <dl>
        <dt>Name</dt><dd>{row!.name}</dd>
        <dt>Status</dt><dd>{row!.status?.toLowerCase() ?? "Unknown"}</dd>
        <dt>Governance</dt><dd>{row!.governance}</dd>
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
    <main className="wide">
      <Nav />
      <h1>Agent</h1>
      <SectionBoundary fallback="This agent could not be loaded. Try again shortly.">
        <Suspense fallback={<p className="notice">Loading the agent…</p>}>
          <AgentSummary session={session} agentId={agentId} returnPath={returnPath} />
        </Suspense>
      </SectionBoundary>
    </main>
  );
}
