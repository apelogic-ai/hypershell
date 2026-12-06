import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveDatabaseUrl, resolveRuntimeSecrets } from "../src/runtime-secrets.ts";

test("resolves the database without reading signing secrets", async () => {
  const reads: string[] = [];
  const databaseUrl = await resolveDatabaseUrl({
    DATABASE_SECRET_ARN: "database-secret",
    DATABASE_NAME: "hypershell",
    DATABASE_HOST: "database.example.test",
    DATABASE_PORT: "5432",
  }, async (secretArn) => {
    reads.push(secretArn);
    return JSON.stringify({
      username: "api user",
      password: "secret/value",
    });
  });

  assert.equal(
    databaseUrl,
    "postgres://api%20user:secret%2Fvalue@database.example.test:5432/hypershell?sslmode=verify-full",
  );
  assert.deepEqual(reads, ["database-secret"]);
});

test("resolves the database and signing keys from secret coordinates", async () => {
  const values = new Map([
    ["database-secret", JSON.stringify({
      username: "api user",
      password: "secret/value",
    })],
    ["authority-secret", "authority-private-key"],
    ["run-token-secret", "run-token-private-key"],
  ]);
  const resolved = await resolveRuntimeSecrets({
    DATABASE_SECRET_ARN: "database-secret",
    DATABASE_NAME: "hypershell",
    DATABASE_HOST: "database.example.test",
    DATABASE_PORT: "5432",
    AUTHORITY_SIGNING_PRIVATE_KEY_SECRET_ARN: "authority-secret",
    RUN_TOKEN_SIGNING_PRIVATE_KEY_SECRET_ARN: "run-token-secret",
  }, async (secretArn) => values.get(secretArn));

  assert.equal(
    resolved.databaseUrl,
    "postgres://api%20user:secret%2Fvalue@database.example.test:5432/hypershell?sslmode=verify-full",
  );
  assert.equal(resolved.authoritySigningPrivateKey, "authority-private-key");
  assert.equal(resolved.runTokenSigningPrivateKey, "run-token-private-key");
});

test("the Data API leaves its database credential in Secrets Manager", async () => {
  const reads: string[] = [];
  const resolved = await resolveRuntimeSecrets({
    DATABASE_DRIVER: "aws-data-api",
    DATABASE_SECRET_ARN: "database-secret",
    DATABASE_NAME: "hypershell",
    DATABASE_RESOURCE_ARN: "cluster-arn",
    AUTHORITY_SIGNING_PRIVATE_KEY_SECRET_ARN: "authority-secret",
    RUN_TOKEN_SIGNING_PRIVATE_KEY_SECRET_ARN: "run-token-secret",
  }, async (secretArn) => {
    reads.push(secretArn);
    return `${secretArn}-value`;
  });

  assert.equal(resolved.databaseUrl, undefined);
  assert.equal(resolved.authoritySigningPrivateKey, "authority-secret-value");
  assert.equal(resolved.runTokenSigningPrivateKey, "run-token-secret-value");
  assert.deepEqual(reads, ["authority-secret", "run-token-secret"]);
});

test("refuses a missing or malformed runtime secret", async () => {
  const environment = {
    DATABASE_SECRET_ARN: "database-secret",
    DATABASE_NAME: "hypershell",
    DATABASE_HOST: "database.example.test",
    DATABASE_PORT: "5432",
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

test("refuses a missing database host or invalid database port", async () => {
  const secret = async () => JSON.stringify({
    username: "api user",
    password: "secret/value",
  });
  const environment = {
    DATABASE_SECRET_ARN: "database-secret",
    DATABASE_NAME: "hypershell",
    DATABASE_HOST: "database.example.test",
    DATABASE_PORT: "5432",
  };

  await assert.rejects(
    resolveDatabaseUrl({ ...environment, DATABASE_HOST: undefined }, secret),
    /DATABASE_HOST is required/,
  );
  await assert.rejects(
    resolveDatabaseUrl({ ...environment, DATABASE_HOST: "" }, secret),
    /DATABASE_HOST is required/,
  );
  await assert.rejects(
    resolveDatabaseUrl({ ...environment, DATABASE_PORT: undefined }, secret),
    /DATABASE_PORT is required/,
  );
  for (const port of ["0", "65536", "5432.5", "not-a-port"]) {
    await assert.rejects(
      resolveDatabaseUrl({ ...environment, DATABASE_PORT: port }, secret),
      /DATABASE_PORT must be an integer from 1 through 65535/,
    );
  }
});
