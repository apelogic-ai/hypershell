import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveDatabaseUrl, resolveRuntimeSecrets } from "../src/runtime-secrets.ts";

test("resolves the database without reading signing secrets", async () => {
  const reads: string[] = [];
  const databaseUrl = await resolveDatabaseUrl({
    DATABASE_SECRET_ARN: "database-secret",
    DATABASE_NAME: "hypershell",
  }, async (secretArn) => {
    reads.push(secretArn);
    return JSON.stringify({
      host: "database.example.test",
      port: 5432,
      username: "api user",
      password: "secret/value",
    });
  });

  assert.equal(
    databaseUrl,
    "postgres://api%20user:secret%2Fvalue@database.example.test:5432/hypershell?sslmode=require",
  );
  assert.deepEqual(reads, ["database-secret"]);
});

test("resolves the database and signing keys from secret coordinates", async () => {
  const values = new Map([
    ["database-secret", JSON.stringify({
      host: "database.example.test",
      port: 5432,
      username: "api user",
      password: "secret/value",
    })],
    ["authority-secret", "authority-private-key"],
    ["run-token-secret", "run-token-private-key"],
  ]);
  const resolved = await resolveRuntimeSecrets({
    DATABASE_SECRET_ARN: "database-secret",
    DATABASE_NAME: "hypershell",
    AUTHORITY_SIGNING_PRIVATE_KEY_SECRET_ARN: "authority-secret",
    RUN_TOKEN_SIGNING_PRIVATE_KEY_SECRET_ARN: "run-token-secret",
  }, async (secretArn) => values.get(secretArn));

  assert.equal(
    resolved.databaseUrl,
    "postgres://api%20user:secret%2Fvalue@database.example.test:5432/hypershell?sslmode=require",
  );
  assert.equal(resolved.authoritySigningPrivateKey, "authority-private-key");
  assert.equal(resolved.runTokenSigningPrivateKey, "run-token-private-key");
});

test("refuses a missing or malformed runtime secret", async () => {
  const environment = {
    DATABASE_SECRET_ARN: "database-secret",
    DATABASE_NAME: "hypershell",
    AUTHORITY_SIGNING_PRIVATE_KEY_SECRET_ARN: "authority-secret",
    RUN_TOKEN_SIGNING_PRIVATE_KEY_SECRET_ARN: "run-token-secret",
  };
  await assert.rejects(
    resolveRuntimeSecrets(environment, async () => undefined),
    /did not contain a string value/,
  );
  await assert.rejects(
    resolveRuntimeSecrets(environment, async (secretArn) => secretArn === "database-secret"
      ? "not-json"
      : "private-key"),
    /database secret is not valid JSON/,
  );
});
