import Link from "next/link";
import { Suspense } from "react";

import { readWebConfig } from "../../src/lib/config.ts";
import { agentRows, type AgentRuntime } from "../../src/lib/onboarding.ts";
import type { Session } from "../../src/lib/session.ts";
import { userApiRequest, UserSignInRequired } from "../../src/lib/user-api.ts";
import { userSession } from "../../src/lib/user-session.ts";
import { SectionBoundary } from "../section-boundary.tsx";
import { Nav, SignInAgain } from "../sections.tsx";

export const dynamic = "force-dynamic";

const RETURN_PATH = "/agents";

async function AgentList({ session }: { session: Session }) {
  let items: AgentRuntime[];
  try {
    ({ items } = await userApiRequest<{ items: AgentRuntime[] }>(readWebConfig(), session, "/api/v1/agents"));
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
          <span>{row.governance}{row.status ? ` · ${row.status.toLowerCase()}` : ""}</span>
        </li>
      ))}
    </ul>
  );
}

export default async function AgentsPage() {
  const session = await userSession(RETURN_PATH);
  return (
    <main className="wide">
      <Nav />
      <h1>Agents</h1>
      <SectionBoundary fallback="Agents could not be loaded. Try again shortly.">
        <Suspense fallback={<p className="notice">Loading agents…</p>}>
          <AgentList session={session} />
        </Suspense>
      </SectionBoundary>
    </main>
  );
}
