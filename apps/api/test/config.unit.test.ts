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
  GITHUB_OIDC_ISSUER: "https://token.example.test",
  GITHUB_OIDC_AUDIENCE: "hypershell-api",
  RUN_TOKEN_SIGNING_PRIVATE_KEY_FILE: "/run/secrets/run-token-signing-key.pem",
  RUN_TOKEN_SIGNING_KEY_ID: "run-token-key-1",
  RUN_TOKEN_AUDIENCE: "hypershell-gateway",
  RUN_TOKEN_VALID_FOR_SECONDS: "300",
  PORTAL_SERVICE_CLIENTS_JSON: JSON.stringify([
    {
      tenantId: "tenant-one",
      clientId: "portal-client-one",
      secretSha256: "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
    },
  ]),
  PORTAL_TOKEN_AUDIENCE: "hypershell-portal",
  PORTAL_TOKEN_VALID_FOR_SECONDS: "300",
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

test("server configuration reads required values and defaults only optional settings", () => {
  assert.deepEqual(
    readServerConfig({
      DATABASE_URL: databaseUrl,
      GOVERNOR_LEASE_DURATION_SECONDS: "90",
      ...authorityEnvironment,
    }),
    {
      database: { driver: "node-postgres", url: databaseUrl, maxConnections: 10 },
      leaseDurationSeconds: 90,
      port: 3000,
      authoritySigningPrivateKeyFile: authorityEnvironment.AUTHORITY_SIGNING_PRIVATE_KEY_FILE,
      authoritySigningKeyId: authorityEnvironment.AUTHORITY_SIGNING_KEY_ID,
      authorityFreshnessValidForSeconds: 60,
      authorityAdmissionBearerDigest: Buffer.from(
        authorityEnvironment.AUTHORITY_ADMISSION_BEARER_SHA256,
        "hex",
      ),
      githubOidcIssuer: authorityEnvironment.GITHUB_OIDC_ISSUER,
      githubOidcAudience: authorityEnvironment.GITHUB_OIDC_AUDIENCE,
      runTokenSigningPrivateKeyFile: authorityEnvironment.RUN_TOKEN_SIGNING_PRIVATE_KEY_FILE,
      runTokenSigningKeyId: authorityEnvironment.RUN_TOKEN_SIGNING_KEY_ID,
      runTokenAudience: authorityEnvironment.RUN_TOKEN_AUDIENCE,
      runTokenValidForSeconds: 300,
      portalClients: [{
        tenantId: "tenant-one",
        clientId: "portal-client-one",
        secretDigest: Buffer.from(
          "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
          "hex",
        ),
      }],
      portalTokenAudience: "hypershell-portal",
      portalTokenValidForSeconds: 300,
      trustedIdentityProviders: [],
      userTokenValidForSeconds: 300,
      enrollmentTokenValidForSeconds: 3600,
      modelGateways: [],
    },
  );
});

test("server configuration accepts user tokens through 24 hours and refuses anything longer", () => {
  const environment = {
    DATABASE_URL: databaseUrl,
    GOVERNOR_LEASE_DURATION_SECONDS: "90",
    ...authorityEnvironment,
  };
  assert.equal(
    readServerConfig({ ...environment, USER_TOKEN_VALID_FOR_SECONDS: "86400" }).userTokenValidForSeconds,
    86400,
  );
  assert.throws(
    () => readServerConfig({ ...environment, USER_TOKEN_VALID_FOR_SECONDS: "86401" }),
    /USER_TOKEN_VALID_FOR_SECONDS must be an integer from 1 through 86400/u,
  );
});

test("server configuration reads an optional enrollment code lifetime", () => {
  assert.equal(
    readServerConfig({
      DATABASE_URL: databaseUrl,
      GOVERNOR_LEASE_DURATION_SECONDS: "90",
      ENROLLMENT_TOKEN_TTL_SECONDS: "900",
      ...authorityEnvironment,
    }).enrollmentTokenValidForSeconds,
    900,
  );
  assert.throws(
    () => readServerConfig({
      DATABASE_URL: databaseUrl,
      GOVERNOR_LEASE_DURATION_SECONDS: "90",
      ENROLLMENT_TOKEN_TTL_SECONDS: "0",
      ...authorityEnvironment,
    }),
    /ENROLLMENT_TOKEN_TTL_SECONDS must be an integer of at least 1/,
  );
});

test("server configuration reads an optional canonical public origin", () => {
  assert.equal(
    readServerConfig({
      DATABASE_URL: databaseUrl,
      GOVERNOR_LEASE_DURATION_SECONDS: "90",
      PUBLIC_ORIGIN: "https://api.example.test",
      ...authorityEnvironment,
    }).publicOrigin,
    "https://api.example.test",
  );
});

test("server configuration reads only a named delegated authorization HMAC key file", () => {
  const environment = {
    DATABASE_URL: databaseUrl,
    GOVERNOR_LEASE_DURATION_SECONDS: "90",
    ...authorityEnvironment,
  };
  assert.equal(
    readServerConfig({
      ...environment,
      DELEGATED_AUTHORIZATION_HMAC_KEY_FILE: "/run/secrets/delegated-authorization.key",
    }).delegatedAuthorizationHmacKeyFile,
    "/run/secrets/delegated-authorization.key",
  );
  assert.throws(
    () => readServerConfig({ ...environment, DELEGATED_AUTHORIZATION_HMAC_KEY_FILE: "" }),
    /must name a file/u,
  );
});

test("server configuration refuses a public origin with non-origin URL parts", () => {
  for (const publicOrigin of [
    "not-a-url",
    "http://api.example.test",
    "https://api.example.test/path",
    "https://user@api.example.test",
  ]) {
    assert.throws(
      () => readServerConfig({
        DATABASE_URL: databaseUrl,
        GOVERNOR_LEASE_DURATION_SECONDS: "90",
        PUBLIC_ORIGIN: publicOrigin,
        ...authorityEnvironment,
      }),
      /PUBLIC_ORIGIN must be an HTTPS origin without credentials, path, query, or fragment/,
    );
  }
});

for (const name of [
  "AUTHORITY_SIGNING_PRIVATE_KEY_FILE",
  "AUTHORITY_SIGNING_KEY_ID",
  "AUTHORITY_FRESHNESS_VALID_FOR_SECONDS",
  "AUTHORITY_ADMISSION_BEARER_SHA256",
  "GITHUB_OIDC_ISSUER",
  "GITHUB_OIDC_AUDIENCE",
  "RUN_TOKEN_SIGNING_PRIVATE_KEY_FILE",
  "RUN_TOKEN_SIGNING_KEY_ID",
  "RUN_TOKEN_AUDIENCE",
  "RUN_TOKEN_VALID_FOR_SECONDS",
  "PORTAL_SERVICE_CLIENTS_JSON",
  "PORTAL_TOKEN_AUDIENCE",
  "PORTAL_TOKEN_VALID_FOR_SECONDS",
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

test("server configuration refuses malformed or duplicate portal clients", () => {
  const environment = {
    DATABASE_URL: databaseUrl,
    GOVERNOR_LEASE_DURATION_SECONDS: "90",
    ...authorityEnvironment,
  };
  assert.throws(
    () => readServerConfig({ ...environment, PORTAL_SERVICE_CLIENTS_JSON: "not-json" }),
    /PORTAL_SERVICE_CLIENTS_JSON must be a JSON array/,
  );
  assert.throws(
    () => readServerConfig({
      ...environment,
      PORTAL_SERVICE_CLIENTS_JSON: JSON.stringify([
        { tenantId: "tenant-one", clientId: "same", secretSha256: "0".repeat(64) },
        { tenantId: "tenant-two", clientId: "same", secretSha256: "1".repeat(64) },
      ]),
    }),
    /clientId values must be unique/,
  );
});

test("server configuration refuses a portal client whose secret digest is of an empty secret", () => {
  assert.throws(
    () => readServerConfig({
      DATABASE_URL: databaseUrl,
      GOVERNOR_LEASE_DURATION_SECONDS: "90",
      ...authorityEnvironment,
      PORTAL_SERVICE_CLIENTS_JSON: JSON.stringify([{
        tenantId: "tenant-one",
        clientId: "portal-client-one",
        secretSha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      }]),
    }),
    /must not be the digest of an empty secret/,
  );
});

test("server configuration refuses one audience for run and portal tokens", () => {
  assert.throws(
    () => readServerConfig({
      DATABASE_URL: databaseUrl,
      GOVERNOR_LEASE_DURATION_SECONDS: "90",
      ...authorityEnvironment,
      PORTAL_TOKEN_AUDIENCE: authorityEnvironment.RUN_TOKEN_AUDIENCE,
    }),
    /PORTAL_TOKEN_AUDIENCE must differ from RUN_TOKEN_AUDIENCE/,
  );
});

test("enrollment configuration requires its database URL and TTL", () => {
  assert.throws(
    () => readEnrollmentConfig({
      ENROLLMENT_TENANT_ID: "tenant-one",
      ENROLLMENT_TOKEN_TTL_SECONDS: "600",
    }),
    /DATABASE_URL is required/,
  );
  assert.throws(
    () => readEnrollmentConfig({ DATABASE_URL: databaseUrl, ENROLLMENT_TENANT_ID: "tenant-one" }),
    /ENROLLMENT_TOKEN_TTL_SECONDS is required/,
  );
  assert.throws(
    () => readEnrollmentConfig({ DATABASE_URL: databaseUrl, ENROLLMENT_TOKEN_TTL_SECONDS: "600" }),
    /ENROLLMENT_TENANT_ID is required/,
  );
});

test("migration configuration requires its database URL", () => {
  assert.throws(() => readMigrationConfig({}), /DATABASE_URL is required/);
  assert.deepEqual(readMigrationConfig({ DATABASE_URL: databaseUrl }), {
    database: { driver: "node-postgres", url: databaseUrl, maxConnections: 1 },
  });
});

test("server, enrollment, and migration configuration share the Data API coordinates", () => {
  const databaseEnvironment = {
    DATABASE_DRIVER: "aws-data-api",
    DATABASE_RESOURCE_ARN: "cluster-arn",
    DATABASE_SECRET_ARN: "secret-arn",
    DATABASE_NAME: "example_api",
  };
  const database = {
    driver: "aws-data-api",
    resourceArn: "cluster-arn",
    secretArn: "secret-arn",
    database: "example_api",
  };
  assert.deepEqual(readServerConfig({
    ...databaseEnvironment,
    GOVERNOR_LEASE_DURATION_SECONDS: "90",
    ...authorityEnvironment,
  }).database, database);
  assert.deepEqual(readEnrollmentConfig({
    ...databaseEnvironment,
    ENROLLMENT_TENANT_ID: "tenant-one",
    ENROLLMENT_TOKEN_TTL_SECONDS: "600",
  }).database, database);
  assert.deepEqual(readMigrationConfig(databaseEnvironment), { database });
});

test("server configuration reads optional model gateways and refuses a malformed list", () => {
  const base = { DATABASE_URL: databaseUrl, GOVERNOR_LEASE_DURATION_SECONDS: "90", ...authorityEnvironment };
  assert.deepEqual(readServerConfig(base).modelGateways, []);
  assert.deepEqual(
    readServerConfig({
      ...base,
      MODEL_GATEWAYS_JSON: '[{"host":"litellm.example.test","label":"HyperShell LiteLLM"}]',
    }).modelGateways,
    [{ host: "litellm.example.test", label: "HyperShell LiteLLM" }],
  );
  assert.throws(
    () => readServerConfig({ ...base, MODEL_GATEWAYS_JSON: '[{"host":"https://litellm.example.test","label":"x"}]' }),
    /MODEL_GATEWAYS_JSON/,
  );
});

test("server configuration reads optional authority overlap keys and refuses a non-object", () => {
  const environment = {
    ...authorityEnvironment,
    DATABASE_URL: databaseUrl,
    GOVERNOR_LEASE_DURATION_SECONDS: "90",
  };
  assert.equal(readServerConfig(environment).authorityOverlapKeys, undefined);
  const keys = { "authority-key-0": { kty: "OKP", crv: "Ed25519", x: "example" } };
  assert.deepEqual(
    readServerConfig({ ...environment, AUTHORITY_OVERLAP_KEYS_JSON: JSON.stringify(keys) })
      .authorityOverlapKeys,
    keys,
  );
  for (const value of ["{", "[]", "null", '"keys"']) {
    assert.throws(
      () => readServerConfig({ ...environment, AUTHORITY_OVERLAP_KEYS_JSON: value }),
      /AUTHORITY_OVERLAP_KEYS_JSON must be a JSON object/,
    );
  }
});
