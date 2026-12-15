import Link from "@/components/link.tsx";
import { Page } from "@/components/page.tsx";

import { readWebConfig } from "@/lib/config.ts";
import { heldRunSession, redirectForExpiredUserToken } from "@/lib/held-run-session.ts";
import { heldRunRequest, type HeldRun } from "@/lib/held-runs.ts";

export const dynamic = "force-dynamic";

export default async function HeldRunsPage() {
  const returnPath = "/held-runs";
  const session = await heldRunSession(returnPath);
  let items: HeldRun[];
  try {
    ({ items } = await heldRunRequest<{ items: HeldRun[] }>(
      readWebConfig(), session, "/api/v1/held-runs",
    ));
  } catch (error) {
    redirectForExpiredUserToken(error, returnPath);
  }
  return (
    <Page>
      <h1>Held runs</h1>
      {items.length === 0 ? <p className="notice">No runs are waiting for your decision.</p> : (
        <ul className="held-runs">
          {items.map((run) => (
            <li key={run.runId}>
              <Link href={`/held-runs/${encodeURIComponent(run.runId)}`}>{run.runId}</Link>
              <span>Expires {new Date(run.holdExpiresAt).toLocaleString()}</span>
            </li>
          ))}
        </ul>
      )}
      <Link href="/">Home</Link>
    </Page>
  );
}
