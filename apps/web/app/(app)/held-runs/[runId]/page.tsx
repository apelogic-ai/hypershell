import Link from "next/link";
import { notFound } from "next/navigation";
import { Page } from "@/components/page.tsx";

import { readWebConfig } from "@/lib/config.ts";
import { heldRunSession, redirectForExpiredUserToken } from "@/lib/held-run-session.ts";
import { HeldRunApiError, heldRunRequest, type HeldRunValue, type HeldRun } from "@/lib/held-runs.ts";
import { decideHeldRun } from "../actions.ts";

export const dynamic = "force-dynamic";

function valueText(value: HeldRunValue): string {
  return value.kind === "quantity" ? `${value.value} ${value.unit}` : (value.values ?? []).join(", ");
}

export default async function HeldRunPage({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  const returnPath = `/held-runs/${encodeURIComponent(runId)}`;
  const session = await heldRunSession(returnPath);
  let run: HeldRun;
  try {
    run = await heldRunRequest<HeldRun>(
      readWebConfig(), session, `/api/v1/held-runs/${encodeURIComponent(runId)}`,
    );
  } catch (error) {
    if (error instanceof HeldRunApiError && error.status === 404) notFound();
    redirectForExpiredUserToken(error, returnPath);
  }
  return (
    <Page>
      <h1>Held run</h1>
      <dl>
        <dt>Run</dt><dd>{run.runId}</dd>
        <dt>Expires</dt><dd>{new Date(run.holdExpiresAt).toLocaleString()}</dd>
      </dl>
      <h2>Requested exceptions</h2>
      <ul className="differences">
        {run.differences.map((difference, index) => (
          <li key={`${difference.parameter}-${index}`}>
            <strong>{difference.parameter}</strong>
            <span>Requested: {valueText(difference.requested)}</span>
            <span>Allowed: {valueText(difference.allowed)}</span>
            <span>Maximum: {valueText(difference.ceiling)}</span>
            <span>Grant: {valueText(difference.grant)}</span>
          </li>
        ))}
      </ul>
      {run.state === "held" ? (
        <form action={decideHeldRun} className="decisions">
          <input type="hidden" name="runId" value={run.runId} />
          <button type="submit" name="decision" value="approved">Approve</button>
          <button type="submit" name="decision" value="denied">Deny</button>
        </form>
      ) : <p className="notice">This run is {run.state}.</p>}
      <Link href="/held-runs">Back to held runs</Link>
    </Page>
  );
}
