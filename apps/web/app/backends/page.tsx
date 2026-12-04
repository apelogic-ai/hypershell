import Link from "next/link";
import { Suspense } from "react";

import { readWebConfig } from "../../src/lib/config.ts";
import { backendRows, type BackendList } from "../../src/lib/onboarding.ts";
import type { Session } from "../../src/lib/session.ts";
import { userApiRequest, UserSignInRequired } from "../../src/lib/user-api.ts";
import { userSession } from "../../src/lib/user-session.ts";
import { SectionBoundary } from "../section-boundary.tsx";
import { formatTime, Nav, SignInAgain } from "../sections.tsx";

export const dynamic = "force-dynamic";

const RETURN_PATH = "/backends";

async function ConnectedAccounts({ session }: { session: Session }) {
  let list: BackendList;
  try {
    list = await userApiRequest<BackendList>(readWebConfig(), session, "/api/v1/backends");
  } catch (error) {
    if (error instanceof UserSignInRequired) return <SignInAgain returnPath={RETURN_PATH} />;
    throw error;
  }
  const rows = backendRows(list);
  if (rows.length === 0) return <p className="notice">No accounts are connected yet.</p>;
  return (
    <ul className="rows">
      {rows.map((row) => (
        <li key={row.id}>
          <Link href={`/backends/${encodeURIComponent(row.id)}`}>{row.name}</Link>
          <span>{row.lastDiscoveryAt ? `Last discovery ${formatTime(row.lastDiscoveryAt)}` : "Not discovered yet"}</span>
        </li>
      ))}
    </ul>
  );
}

export default async function BackendsPage() {
  const session = await userSession(RETURN_PATH);
  return (
    <main className="wide">
      <Nav />
      <h1>Connected accounts</h1>
      <Link className="button" href="/backends/connect">Connect an AWS account</Link>
      <SectionBoundary fallback="Connected accounts could not be loaded. Try again shortly.">
        <Suspense fallback={<p className="notice">Loading connected accounts…</p>}>
          <ConnectedAccounts session={session} />
        </Suspense>
      </SectionBoundary>
    </main>
  );
}
