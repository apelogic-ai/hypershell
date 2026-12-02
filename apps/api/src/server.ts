import { createApiApplication, migrateDatabase } from "./api.ts";
import { readServerConfig } from "./config.ts";
import { prepareRuntimeSecrets } from "./runtime-secrets.ts";

await prepareRuntimeSecrets();

const {
  database,
  leaseDurationSeconds,
  port,
  publicOrigin,
  authoritySigningPrivateKeyFile,
  authoritySigningKeyId,
  authorityFreshnessValidForSeconds,
  authorityAdmissionBearerDigest,
  githubOidcIssuer,
  githubOidcAudience,
  runTokenSigningPrivateKeyFile,
  runTokenSigningKeyId,
  runTokenAudience,
  runTokenValidForSeconds,
  portalClients,
  portalTokenAudience,
  portalTokenValidForSeconds,
} = readServerConfig();
await migrateDatabase(database);
const application = createApiApplication({
  database,
  leaseDurationSeconds,
  ...(publicOrigin === undefined ? {} : { publicOrigin }),
  authoritySigningPrivateKeyFile,
  authoritySigningKeyId,
  authorityFreshnessValidForSeconds,
  authorityAdmissionBearerDigest,
  githubOidcIssuer,
  githubOidcAudience,
  runTokenSigningPrivateKeyFile,
  runTokenSigningKeyId,
  runTokenAudience,
  runTokenValidForSeconds,
  portalClients,
  portalTokenAudience,
  portalTokenValidForSeconds,
});
application.server.listen(port, "0.0.0.0", () => {
  const address = application.server.address();
  const listeningPort = typeof address === "object" && address !== null ? address.port : port;
  console.log(`HyperShell API listening on port ${listeningPort}`);
});

async function stop(): Promise<void> {
  await application.close();
}

process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
