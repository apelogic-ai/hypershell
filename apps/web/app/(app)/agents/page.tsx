import Link from "next/link";
import { Suspense } from "react";
import { Page } from "@/components/page.tsx";
import { ListSkeleton } from "@/components/skeletons.tsx";

import { readWebConfig } from "@/lib/config.ts";
import { agentRows, type AgentReadItem } from "@/lib/onboarding.ts";
import type { Session } from "@/lib/session.ts";
import { userApiRequest, UserSignInRequired } from "@/lib/user-api.ts";
import { userSession } from "@/lib/user-session.ts";
import { SectionBoundary } from "@/components/section-boundary.tsx";
import { SignInAgain } from "@/components/sections.tsx";
import { Button } from "@/components/ui/button.tsx";
import { PageHeader } from "@/components/v3/page-header.tsx";

export const dynamic = "force-dynamic";

const RETURN_PATH = "/agents";

async function AgentList({ session }: { session: Session }) {
  let items: AgentReadItem[];
  try {
    ({ agentItems: items } = await userApiRequest<{ agentItems: AgentReadItem[] }>(readWebConfig(), session, "/api/v1/agents"));
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={RETURN_PATH} />;
    throw error;
  }
  const rows = agentRows(items);
  if (rows.length === 0) {
    return <p className="notice">No agents found yet. Connect an account and run discovery to list its agents.</p>;
  }
  return (
    <ul className="rows">
      {rows.map((row) => (
        <li key={row.id}>
          <Link href={`/agents/${encodeURIComponent(row.id)}`}>{row.name}</Link>
          <span>
            {row.assurance}
            {row.status ? ` · ${row.status.toLowerCase()}` : ""}
            {` · ${row.findingCount} ${row.findingCount === 1 ? "finding" : "findings"}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

export default async function AgentsPage() {
  const session = await userSession(RETURN_PATH);
  return (
    <Page>
      <PageHeader
        title="Agents"
        actions={session.role === "admin" ? <Button asChild><Link href="/agents/register">Register agent</Link></Button> : undefined}
      />
      <SectionBoundary fallback="Agents could not be loaded. Try again shortly.">
        <Suspense fallback={<ListSkeleton label="Loading agents…" />}>
          <AgentList session={session} />
        </Suspense>
      </SectionBoundary>
    </Page>
  );
}
