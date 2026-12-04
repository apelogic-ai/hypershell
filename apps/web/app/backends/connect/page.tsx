import { readWebConfig } from "../../../src/lib/config.ts";
import { userSession } from "../../../src/lib/user-session.ts";
import { Nav } from "../../sections.tsx";
import { ConnectFlow } from "./connect-flow.tsx";

export const dynamic = "force-dynamic";

export default async function ConnectPage() {
  await userSession("/backends/connect");
  return (
    <main className="wide">
      <Nav />
      <h1>Connect an AWS account</h1>
      <p className="notice">
        HyperShell gives you a one-time code. You store it in your own AWS account and install the
        HyperShell components there. They connect back to HyperShell on their own; nothing here
        connects into your account.
      </p>
      <ConnectFlow apiUrl={readWebConfig().apiBaseUrl} />
    </main>
  );
}
