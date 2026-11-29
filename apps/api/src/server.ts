import { createApiApplication, migrateDatabase } from "./api.ts";
import { readServerConfig } from "./config.ts";

const {
  databaseUrl,
  leaseDurationSeconds,
  port,
  authoritySigningPrivateKeyFile,
  authoritySigningKeyId,
  authorityFreshnessValidForSeconds,
  authorityAdmissionBearerDigest,
} = readServerConfig();

await migrateDatabase(databaseUrl);
const application = createApiApplication({
  databaseUrl,
  leaseDurationSeconds,
  authoritySigningPrivateKeyFile,
  authoritySigningKeyId,
  authorityFreshnessValidForSeconds,
  authorityAdmissionBearerDigest,
});
application.server.listen(port, "127.0.0.1", () => {
  const address = application.server.address();
  const listeningPort = typeof address === "object" && address !== null ? address.port : port;
  console.log(`HyperShell API listening on http://127.0.0.1:${listeningPort}`);
});

async function stop(): Promise<void> {
  await application.close();
}

process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
