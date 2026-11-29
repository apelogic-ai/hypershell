import assert from "node:assert/strict";
import { test } from "node:test";

import {
  readEnrollmentConfig,
  readMigrationConfig,
  readServerConfig,
} from "../src/config.ts";

const databaseUrl = "postgres://postgres:postgres@127.0.0.1:5432/hypershell";

test("server configuration requires the database URL and lease duration", () => {
  assert.throws(
    () => readServerConfig({ GOVERNOR_LEASE_DURATION_SECONDS: "90" }),
    /DATABASE_URL is required/,
  );
  assert.throws(
    () => readServerConfig({ DATABASE_URL: databaseUrl }),
    /GOVERNOR_LEASE_DURATION_SECONDS is required/,
  );
});

test("server configuration reads required values and defaults only the port", () => {
  assert.deepEqual(
    readServerConfig({
      DATABASE_URL: databaseUrl,
      GOVERNOR_LEASE_DURATION_SECONDS: "90",
    }),
    { databaseUrl, leaseDurationSeconds: 90, port: 3000 },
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
