import { Page } from "@/components/page.tsx";
import { AuthorizationWaiting } from "@/components/v3/delegated-authorization";
import { PageHeader } from "@/components/v3/page-header";
import { delegatedConnectionsEnabled, readWebConfig } from "@/lib/config.ts";
import { userSession } from "@/lib/user-session.ts";

import { readAuthorization } from "../actions";

export const dynamic = "force-dynamic";

export default async function AuthorizationWaitingPage() {
  const session = await userSession("/connections/authorize");
  const enabled = delegatedConnectionsEnabled(readWebConfig(), session.tenantId);
  return (
    <Page>
      <PageHeader title="Connect account" />
      {enabled
        ? <AuthorizationWaiting readAuthorization={readAuthorization} />
        : <p className="m-0 text-sm text-muted-foreground">Connect is not enabled for this organization.</p>}
    </Page>
  );
}
