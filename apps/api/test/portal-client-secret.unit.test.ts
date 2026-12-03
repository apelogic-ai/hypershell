import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createApiApplication, hashSecret } from "../src/api.ts";

async function tokenStatus(clientId: string, secret: string, configuredSecret: string): Promise<number> {
  const directory = await mkdtemp(join(tmpdir(), "hypershell-portal-secret-"));
  const authorityKey = join(directory, "authority.pem");
  const runTokenKey = join(directory, "run-token.pem");
  await writeFile(authorityKey, generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }));
  await writeFile(
    runTokenKey,
    generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  const application = createApiApplication({
    database: { driver: "aws-data-api", resourceArn: "cluster-arn", secretArn: "secret-arn", database: "hypershell" },
    leaseDurationSeconds: 90,
    authoritySigningPrivateKeyFile: authorityKey,
    authoritySigningKeyId: "authority-key-1",
    authorityFreshnessValidForSeconds: 60,
    authorityAdmissionBearerDigest: Buffer.alloc(32),
    ciIdentityVerifier: { async verify() { throw new Error("not used"); } },
    runTokenSigningPrivateKeyFile: runTokenKey,
    runTokenSigningKeyId: "run-token-key-1",
    runTokenAudience: "test-gateway",
    runTokenValidForSeconds: 300,
    portalClients: [{ tenantId: "tenant-one", clientId: "portal-client", secretDigest: hashSecret(configuredSecret) }],
    portalTokenAudience: "portal-audience",
  });
  await new Promise<void>((resolve) => application.server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = application.server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/auth/token`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    await response.body?.cancel();
    return response.status;
  } finally {
    await application.close();
    await rm(directory, { recursive: true, force: true });
  }
}

test("a portal client with the right secret receives a token", async () => {
  assert.equal(await tokenStatus("portal-client", "client-secret", "client-secret"), 200);
});

test("an empty portal client secret is refused even if the configured digest matches it", async () => {
  assert.equal(await tokenStatus("portal-client", "", ""), 401);
  assert.equal(await tokenStatus("portal-client", "", "client-secret"), 401);
});
