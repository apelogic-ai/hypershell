import assert from "node:assert/strict";
import { test } from "node:test";

import {
  readEnrollmentConfig,
  readMigrationConfig,
  readServerConfig,
} from "../src/config.ts";

const databaseUrl = "postgres://postgres:postgres@127.0.0.1:5432/hypershell";

const authorityEnvironment = {
  AUTHORITY_SIGNING_PRIVATE_KEY_FILE: "/run/secrets/authority-signing-key.pem",
  AUTHORITY_SIGNING_KEY_ID: "authority-key-1",
  AUTHORITY_FRESHNESS_VALID_FOR_SECONDS: "60",
  AUTHORITY_ADMISSION_BEARER_SHA256:
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};

test("server configuration requires the database URL and lease duration", () => {
  assert.throws(
    () => readServerConfig({ ...authorityEnvironment, GOVERNOR_LEASE_DURATION_SECONDS: "90" }),
    /DATABASE_URL is required/,
  );
  assert.throws(
    () => readServerConfig({ ...authorityEnvironment, DATABASE_URL: databaseUrl }),
    /GOVERNOR_LEASE_DURATION_SECONDS is required/,
  );
});

test("server configuration reads required values and defaults only the port", () => {
  assert.deepEqual(
    readServerConfig({
      DATABASE_URL: databaseUrl,
      GOVERNOR_LEASE_DURATION_SECONDS: "90",
      ...authorityEnvironment,
    }),
    {
      databaseUrl,
      leaseDurationSeconds: 90,
      port: 3000,
      authoritySigningPrivateKeyFile: authorityEnvironment.AUTHORITY_SIGNING_PRIVATE_KEY_FILE,
      authoritySigningKeyId: authorityEnvironment.AUTHORITY_SIGNING_KEY_ID,
      authorityFreshnessValidForSeconds: 60,
      authorityAdmissionBearerDigest: Buffer.from(
        authorityEnvironment.AUTHORITY_ADMISSION_BEARER_SHA256,
        "hex",
      ),
    },
  );
});

for (const name of [
  "AUTHORITY_SIGNING_PRIVATE_KEY_FILE",
  "AUTHORITY_SIGNING_KEY_ID",
  "AUTHORITY_FRESHNESS_VALID_FOR_SECONDS",
  "AUTHORITY_ADMISSION_BEARER_SHA256",
]) {
  test(`server configuration requires ${name}`, () => {
    const environment: Record<string, string> = {
      DATABASE_URL: databaseUrl,
      GOVERNOR_LEASE_DURATION_SECONDS: "90",
      ...authorityEnvironment,
    };
    delete environment[name];
    assert.throws(() => readServerConfig(environment), new RegExp(`${name} is required`));
  });
}

test("server configuration refuses a malformed admission bearer digest", () => {
  assert.throws(
    () => readServerConfig({
      DATABASE_URL: databaseUrl,
      GOVERNOR_LEASE_DURATION_SECONDS: "90",
      ...authorityEnvironment,
      AUTHORITY_ADMISSION_BEARER_SHA256: "not-a-digest",
    }),
    /AUTHORITY_ADMISSION_BEARER_SHA256 must be a 64-character hexadecimal SHA-256 digest/,
  );
});

test("enrollment configuration requires its database URL and TTL", () => {
  assert.throws(
    () => readEnrollmentConfig({ ENROLLMENT_TOKEN_TTL_SECONDS: "600" }),
    /DATABASE_URL is required/,
  );
  assert.throws(
    () => readEnrollmentConfig({ DATABASE_URL: databaseUrl }),
    /ENROLLMENT_TOKEN_TTL_SECONDS is required/,
  );
});

test("migration configuration requires its database URL", () => {
  assert.throws(() => readMigrationConfig({}), /DATABASE_URL is required/);
  assert.deepEqual(readMigrationConfig({ DATABASE_URL: databaseUrl }), { databaseUrl });
});
