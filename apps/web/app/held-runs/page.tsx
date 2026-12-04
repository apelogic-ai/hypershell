import Link from "next/link";

import { readWebConfig } from "../../src/lib/config.ts";
import { heldRunSession, redirectForExpiredUserToken } from "../../src/lib/held-run-session.ts";
import { heldRunRequest, type HeldRun } from "../../src/lib/held-runs.ts";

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
    <main>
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
    </main>
  );
}
