import { Page } from "@/components/page.tsx";
import { PageHeader } from "@/components/v3/page-header";
import { readWebConfig } from "@/lib/config.ts";
import { userSession } from "@/lib/user-session.ts";

import { ConnectFlow } from "./connect-flow.tsx";

export const dynamic = "force-dynamic";

export default async function ConnectPage() {
  await userSession("/backends/connect");
  return (
    <Page>
      <PageHeader title="Register backend" back={{ href: "/backends", label: "← Backends" }} />
      <ConnectFlow apiUrl={readWebConfig().apiBaseUrl} />
    </Page>
  );
}
