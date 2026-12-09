import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { type RDSDataClient } from "@aws-sdk/client-rds-data";

import { createApiApplication, createDatabaseGate, type ApiConfig } from "../src/api.ts";

function databaseResuming(): Error {
  const error = new Error("The Aurora DB instance is resuming after being auto-paused.");
  error.name = "DatabaseResumingException";
  return error;
}

async function withApplication(
  overrides: Partial<ApiConfig>,
  exercise: (origin: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "hypershell-database-resume-"));
  const authorityKey = join(directory, "authority.pem");
  const runTokenKey = join(directory, "run-token.pem");
  await writeFile(
    authorityKey,
    generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  await writeFile(
    runTokenKey,
    generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({
      type: "pkcs8",
      format: "pem",
    }),
  );
  const application = createApiApplication({
    database: {
      driver: "aws-data-api",
      resourceArn: "cluster-arn",
      secretArn: "secret-arn",
      database: "hypershell",
    },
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
    portalClients: [],
    ...overrides,
  });
  await new Promise<void>((resolve) => application.server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = application.server.address() as AddressInfo;
    await exercise(`http://127.0.0.1:${port}`);
  } finally {
    await application.close();
    await rm(directory, { recursive: true, force: true });
  }
}

// Registration opens a database transaction before anything else, so it exercises the Data API path.
function databaseRequest(origin: string): Promise<Response> {
  return fetch(`${origin}/api/v1/governor/registration`, {
    method: "PUT",
    headers: {
      authorization: "Bearer enr_example.secret",
      "content-type": "application/json",
      "x-request-id": "request-1",
    },
    body: "{}",
  });
}

test("a database still resuming after the retry bound returns a retryable 503", async () => {
  let attempts = 0;
  const client = {
    async send() {
      attempts += 1;
      throw databaseResuming();
    },
  } as unknown as RDSDataClient;

  await withApplication(
    { dataApiClient: client, databaseResumeRetryDelaysMs: [0, 0] },
    async (origin) => {
      const response = await databaseRequest(origin);

      assert.equal(response.status, 503);
      assert.ok(Number(response.headers.get("retry-after")) > 0);
      assert.deepEqual(await response.json(), {
        code: "SERVICE_UNAVAILABLE",
        reason: "The database is resuming. Retry shortly.",
        retryable: true,
        requestId: "request-1",
      });
      assert.equal(attempts, 3);
    },
  );
});

test("requests wait for startup migration, get a retryable 503 while it fails, and retry it later", async () => {
  let migrations = 0;
  const databaseReady = createDatabaseGate(async () => {
    migrations += 1;
    if (migrations === 1) throw databaseResuming();
  });
  let queries = 0;
  const client = {
    async send() {
      queries += 1;
      return { records: [] };
    },
  } as unknown as RDSDataClient;

  await withApplication({ dataApiClient: client, databaseReady }, async (origin) => {
    const readiness = await fetch(`${origin}/.well-known/openid-configuration`);
    assert.equal(readiness.status, 200);

    const first = await databaseRequest(origin);
    assert.equal(first.status, 503);
    assert.equal((await first.json()).code, "SERVICE_UNAVAILABLE");
    assert.equal(queries, 0);

    const second = await databaseRequest(origin);
    assert.notEqual(second.status, 503);
    await second.body?.cancel();
    assert.equal(migrations, 2);
    assert.ok(queries > 0);
  });
});

function overlapKey(): { kty: "OKP"; crv: "Ed25519"; x: string } {
  const jwk = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
  return { kty: "OKP", crv: "Ed25519", x: jwk.x as string };
}

test("authority public keys, current and overlap, are served from memory while the database is unavailable", async () => {
  const databaseReady = async () => {
    throw databaseResuming();
  };
  const client = {
    async send() {
      throw new Error("the key document must not read the database");
    },
  } as unknown as RDSDataClient;
  const previous = overlapKey();

  await withApplication(
    { dataApiClient: client, databaseReady, authorityOverlapKeys: { "authority-key-0": previous } },
    async (origin) => {
      const response = await fetch(`${origin}/.well-known/hypershell-authority-keys.json`);

      assert.equal(response.status, 200);
      const keys = await response.json();
      assert.deepEqual(Object.keys(keys).sort(), ["authority-key-0", "authority-key-1"]);
      assert.deepEqual(keys["authority-key-0"], previous);
      assert.deepEqual(Object.keys(keys["authority-key-1"]).sort(), ["crv", "kty", "x"]);
      assert.equal(Buffer.from(keys["authority-key-1"].x, "base64url").length, 32);
    },
  );
});

test("startup refuses overlap keys that are not distinct Ed25519 public keys", async () => {
  const valid = overlapKey();
  const privateJwk = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  const ecJwk = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({
    format: "jwk",
  });
  for (const authorityOverlapKeys of [
    { "authority-key-1": valid },
    { "": valid },
    { "authority-key-0": privateJwk },
    { "authority-key-0": ecJwk },
    { "authority-key-0": { ...valid, crv: "X25519" } },
    { "authority-key-0": { ...valid, alg: "ES256" } },
    { "authority-key-0": { ...valid, x: "c2hvcnQ" } },
    { "authority-key-0": { ...valid, x: `${valid.x}=` } },
    { "authority-key-0": null },
    { "authority-key-0": [valid] },
  ]) {
    await assert.rejects(
      withApplication({ authorityOverlapKeys }, async () => {}),
      /AUTHORITY_OVERLAP_KEYS_JSON must contain distinct Ed25519 public keys/,
    );
  }
});
