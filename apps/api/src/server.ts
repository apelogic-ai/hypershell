import { readFileSync } from "node:fs";

import { createApiApplication, createDatabaseGate, migrateDatabase } from "./api.ts";
import { readServerConfig } from "./config.ts";
import { prepareRuntimeSecrets } from "./runtime-secrets.ts";

await prepareRuntimeSecrets();

const {
  database,
  leaseDurationSeconds,
  port,
  publicOrigin,
  delegatedAuthorizationHmacKeyFile,
  authoritySigningPrivateKeyFile,
  authoritySigningKeyId,
  authorityOverlapKeys,
  authorityFreshnessValidForSeconds,
  testRunValidForSeconds,
  authorityAdmissionBearerDigest,
  ciIdentity,
  runTokenSigningPrivateKeyFile,
  runTokenSigningKeyId,
  runTokenAudience,
  runTokenValidForSeconds,
  portalClients,
  portalTokenAudience,
  portalTokenValidForSeconds,
  trustedIdentityProviders,
  userTokenValidForSeconds,
  enrollmentTokenValidForSeconds,
  modelGateways,
} = readServerConfig();
const delegatedAuthorizationHmacKey = delegatedAuthorizationHmacKeyFile === undefined
  ? undefined
  : (() => {
    const encoded = readFileSync(delegatedAuthorizationHmacKeyFile, "utf8").trim();
    if (!/^[A-Za-z0-9_-]{43}$/u.test(encoded)) {
      throw new Error("DELEGATED_AUTHORIZATION_HMAC_KEY_FILE must contain one 32-byte base64url key.");
    }
    return Buffer.from(encoded, "base64url");
  })();
// Serve immediately and migrate behind a gate: a paused or unavailable database must not stop startup.
// Requests that use the database wait for the migration and get a retryable 503 while it fails.
const databaseReady = createDatabaseGate(() => migrateDatabase(database));
const application = createApiApplication({
  database,
  databaseReady,
  leaseDurationSeconds,
  ...(publicOrigin === undefined ? {} : { publicOrigin }),
  ...(delegatedAuthorizationHmacKey === undefined ? {} : { delegatedAuthorizationHmacKey }),
  authoritySigningPrivateKeyFile,
  authoritySigningKeyId,
  ...(authorityOverlapKeys === undefined ? {} : { authorityOverlapKeys }),
  authorityFreshnessValidForSeconds,
  testRunValidForSeconds,
  authorityAdmissionBearerDigest,
  ...(ciIdentity === undefined ? {} : { ciIdentity }),
  runTokenSigningPrivateKeyFile,
  runTokenSigningKeyId,
  runTokenAudience,
  runTokenValidForSeconds,
  portalClients,
  portalTokenAudience,
  portalTokenValidForSeconds,
  trustedIdentityProviders,
  userTokenValidForSeconds,
  enrollmentTokenValidForSeconds,
  modelGateways,
});
application.server.listen(port, "0.0.0.0", () => {
  const address = application.server.address();
  const listeningPort = typeof address === "object" && address !== null ? address.port : port;
  console.log(`HyperShell API listening on port ${listeningPort}`);
});
databaseReady().catch((error: unknown) => {
  const name = error instanceof Error ? error.name : "Error";
  console.error(`Database migration did not complete (${name}); it runs again on the next database request.`);
});

async function stop(): Promise<void> {
  await application.close();
}

process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
