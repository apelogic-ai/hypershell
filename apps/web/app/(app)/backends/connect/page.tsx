import { readWebConfig } from "@/lib/config.ts";
import { userSession } from "@/lib/user-session.ts";
import { ConnectFlow } from "./connect-flow.tsx";
import { Page } from "@/components/page.tsx";

export const dynamic = "force-dynamic";

export default async function ConnectPage() {
  await userSession("/backends/connect");
  return (
    <Page>
      <h1>Connect an AWS account</h1>
      <p className="notice">
        HyperShell gives you a one-time code. You store it in your own AWS account and install the
        HyperShell components there. They connect back to HyperShell on their own; nothing here
        connects into your account.
      </p>
      <ConnectFlow apiUrl={readWebConfig().apiBaseUrl} />
    </Page>
  );
}
