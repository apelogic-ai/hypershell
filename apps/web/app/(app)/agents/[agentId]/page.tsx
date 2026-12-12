import { Suspense } from "react";
import { Page } from "@/components/page.tsx";
import { DetailSkeleton } from "@/components/skeletons.tsx";

import { readWebConfig } from "@/lib/config.ts";
import { agentInstances, inventoryText, type GovernanceGraph } from "@/lib/backend-detail.ts";
import { agentRows, type AgentReadItem } from "@/lib/onboarding.ts";
import type { Session } from "@/lib/session.ts";
import { UserApiError, userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { userSession } from "@/lib/user-session.ts";
import { SectionBoundary } from "@/components/section-boundary.tsx";
import { SignInAgain } from "@/components/sections.tsx";
import { AgentManagement } from "@/components/v3/agent-management.tsx";
import { AgentTestRun } from "@/components/v3/agent-test-run.tsx";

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

interface AgentDetail {
  agent: AgentReadItem;
  graph?: GovernanceGraph;
  graphStatus?: { status: string };
  findings?: Array<{ code?: string; evidence?: unknown }>;
}

function sharedRuntimeTools(detail: AgentDetail): Array<{ name: string; action: string }> {
  const finding = detail.findings?.find(({ code }) => code === "agent.shared-runtime.high-privilege");
  if (finding === undefined || typeof finding.evidence !== "object" || finding.evidence === null) return [];
  const tools = (finding.evidence as { tools?: unknown }).tools;
  if (!Array.isArray(tools)) return [];
  return tools.flatMap((tool) => {
    if (typeof tool !== "object" || tool === null) return [];
    const { name, action } = tool as { name?: unknown; action?: unknown };
    return typeof name === "string" && typeof action === "string" ? [{ name, action }] : [];
  });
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
  const [row] = agentRows([detail.agent]);
  const graph = detail.graphStatus?.status === "reported" ? detail.graph : undefined;
  const graphAgentId = graph?.nodes.find((node) => node.role === "agent" && (
    node.id === detail.agent.agentId || node.nativeRef === detail.agent.agentId
  ))?.id;
  const gaps = graph?.findings.map((finding) => finding.summary) ?? [];
  const reachedThrough = graph?.edges
    .filter((edge) => edge.relation === "starts" && edge.targetNodeId === graphAgentId)
    .flatMap((edge) => graph.nodes.find((node) => node.id === edge.sourceNodeId)?.displayName ?? []) ?? [];
  const instances = graph === undefined || graphAgentId === undefined ? undefined : agentInstances(graph, graphAgentId);
  const highPrivilegeTools = sharedRuntimeTools(detail);
  const envelopeTools = detail.agent.tools ?? [];
  const launcher = session.role === "admin" && detail.agent.launcherArn !== undefined
    ? (await readAgentLaunchers(session)).find((item) => item.launcherArn === detail.agent.launcherArn)
    : undefined;
  return (
    <>
      <dl>
        <dt>Name</dt><dd>{row!.name}</dd>
        <dt>Assurance</dt><dd>{row!.assurance}</dd>
        <dt>Agent ID</dt><dd className="break-all font-mono text-sm">{row!.id}</dd>
        {row!.status === undefined ? null : <><dt>Status</dt><dd>{inventoryText(row!.status)}</dd></>}
        {detail.agent.governanceState === undefined ? null : <><dt>Governance</dt><dd>{row!.governance}</dd></>}
        {detail.agent.launcherArn === undefined ? null : <><dt>Launcher</dt><dd className="break-all font-mono text-sm">{detail.agent.launcherArn}</dd></>}
        {detail.agent.owner === undefined ? null : <><dt>Owner</dt><dd>{detail.agent.owner}</dd></>}
        {detail.agent.tools === undefined ? null : <><dt>Envelope tools</dt><dd>{envelopeTools.length === 0 ? "No tools set" : envelopeTools.join(", ")}</dd></>}
        {detail.agent.definitionHash === undefined ? null : <><dt>Definition hash</dt><dd className="break-all font-mono text-sm">{detail.agent.definitionHash}</dd></>}
      </dl>
      {gaps.length === 0 ? null : (
        <>
          <h2>What keeps it from being governed</h2>
          <ul className="rows">{gaps.map((gap) => <li key={gap}>{gap}</li>)}</ul>
        </>
      )}
      {reachedThrough.length === 0 ? null : (
        <>
          <h2>Reached through</h2>
          <ul className="rows">{reachedThrough.map((name) => <li key={name}>{name}</li>)}</ul>
        </>
      )}
      {instances === undefined ? null : (
        <>
          <h2>Instances</h2>
          {instances.status === "supported" ? (
            <>
              <p>{instances.items.length} reported</p>
              {instances.items.length === 0 ? null : (
                <ul className="rows">
                  {instances.items.map((instance) => (
                    <li key={instance.id}>
                      {instance.displayName}
                      {instance.status === undefined ? null : ` · ${inventoryText(instance.status)}`}
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <p>{inventoryText(instances.status)}{instances.note === undefined ? "" : `. ${instances.note}`}</p>
          )}
        </>
      )}
      {highPrivilegeTools.length === 0 ? null : (
        <>
          <h2>High-privilege tools on a shared runtime</h2>
          <p>This vouched agent can use high-privilege tools while sharing its launcher runtime.</p>
          <ul className="rows">
            {highPrivilegeTools.map(({ name, action }) => (
              <li key={name}><span className="font-mono">{name}</span> · {action}</li>
            ))}
          </ul>
          <h3>What to do</h3>
          <p>Move this agent to its own runtime so its high-privilege tools are isolated.</p>
        </>
      )}
      {session.role !== "admin" || detail.agent.launcherArn === undefined ? null : (
        <AgentTestRun
          agentId={detail.agent.agentId}
          envelopeTools={envelopeTools}
          start={startAgentTestRun}
        />
      )}
      {session.role !== "admin" || detail.agent.launcherArn === undefined ? null : (
        <AgentManagement
          agentId={detail.agent.agentId}
          availableTools={launcher?.tools ?? envelopeTools.map((name) => ({ name }))}
          selectedTools={envelopeTools}
          edit={editAgentEnvelope}
          remove={unregisterAgent}
        />
      )}
    </>
  );
}

export default async function AgentPage({ params }: { params: Promise<{ agentId: string }> }) {
  const route = await params;
  const agentId = decodedAgentId(route.agentId);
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
