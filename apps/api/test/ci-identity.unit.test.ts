import assert from "node:assert/strict";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";

import { exportJWK, SignJWT } from "jose";

import { createApiApplication } from "../src/api.ts";
import { type CiIdentityProfile, createCiIdentityVerifier } from "../src/ci-identity.ts";
import { defaultCiIdentityProfile } from "../src/systems/registry.ts";

// The identity provider is served through a stubbed fetch, so the verifier sees real HTTPS URLs.
const issuer = "https://ci.example.test";
const discoveredJwks = "https://keys.example.test/discovered";
const configuredJwks = "https://keys.example.test/configured";
const audience = "example-api";
const repositoryId = "12345";
const workflowRef = "example/repository/workflows/run.yml@refs/heads/main";
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherRsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const rsaJwk = { ...await exportJWK(rsa.publicKey), alg: "RS256", kid: "rsa", use: "sig" };
const psJwk = { ...await exportJWK(rsa.publicKey), alg: "PS256", kid: "ps", use: "sig" };
const ecJwk = { ...await exportJWK(ec.publicKey), alg: "ES256", kid: "ec", use: "sig" };
let requested: string[] = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  requested = [];
  mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    requested.push(url);
    if (url === `${issuer}/.well-known/openid-configuration`) return json({ issuer, jwks_uri: discoveredJwks });
    if (url === discoveredJwks || url === configuredJwks) return json({ keys: [rsaJwk, psJwk, ecJwk] });
    return json({}, 404);
  });
});

afterEach(() => mock.restoreAll());

function profile(overrides: Partial<CiIdentityProfile> = {}): CiIdentityProfile {
  return { issuer, audience, ...defaultCiIdentityProfile, ...overrides };
}

async function token(options: {
  issuer?: string;
  audience?: string;
  claims?: Record<string, unknown>;
  algorithm?: "RS256" | "PS256" | "ES256";
  privateKey?: KeyObject;
  expirationTime?: string;
  notBefore?: string;
} = {}): Promise<string> {
  const algorithm = options.algorithm ?? "RS256";
  const jwt = new SignJWT({ repository_id: repositoryId, workflow_ref: workflowRef, ...options.claims })
    .setProtectedHeader({ alg: algorithm, kid: { RS256: "rsa", PS256: "ps", ES256: "ec" }[algorithm] })
    .setIssuer(options.issuer ?? issuer)
    .setAudience(options.audience ?? audience)
    .setIssuedAt()
    .setExpirationTime(options.expirationTime ?? "5m");
  if (options.notBefore !== undefined) jwt.setNotBefore(options.notBefore);
  return jwt.sign(options.privateKey ?? (algorithm === "ES256" ? ec.privateKey : rsa.privateKey));
}

test("the default profile verifies an RS256 token with its keys found through the issuer's discovery", async () => {
  const verifier = createCiIdentityVerifier(profile());

  assert.deepEqual(await verifier.verify(await token()), { repositoryId, workflowRef });
  assert.deepEqual(requested, [`${issuer}/.well-known/openid-configuration`, discoveredJwks]);
});

test("an admin-set profile uses its own keys, algorithm and identity claims", async () => {
  const verifier = createCiIdentityVerifier(profile({
    jwksUri: configuredJwks,
    algorithms: ["ES256"],
    repositoryClaim: "project_id",
    workflowClaim: "ci_config_ref_uri",
  }));

  assert.deepEqual(
    await verifier.verify(await token({
      algorithm: "ES256",
      claims: { project_id: "42", ci_config_ref_uri: "example/project//pipeline.yml@refs/heads/main" },
    })),
    { repositoryId: "42", workflowRef: "example/project//pipeline.yml@refs/heads/main" },
  );
  assert.deepEqual(requested, [configuredJwks]);
  // The profile's algorithm list is the only one accepted.
  await assert.rejects(verifier.verify(await token({
    claims: { project_id: "42", ci_config_ref_uri: "example" },
  })));
});

test("refuses the wrong issuer, audience, signature, time, algorithm, or a missing identity claim", async () => {
  const verifier = createCiIdentityVerifier(profile());

  await assert.rejects(verifier.verify(await token({ issuer: `${issuer}/other` })));
  await assert.rejects(verifier.verify(await token({ audience: "other-api" })));
  await assert.rejects(verifier.verify(await token({ privateKey: otherRsa.privateKey })));
  await assert.rejects(verifier.verify(await token({ expirationTime: "-1s" })));
  await assert.rejects(verifier.verify(await token({ notBefore: "5m" })));
  await assert.rejects(verifier.verify(await token({ algorithm: "PS256" })));
  await assert.rejects(verifier.verify(await token({ algorithm: "ES256" })));
  await assert.rejects(verifier.verify(await token({ claims: { repository_id: undefined } })));
  await assert.rejects(verifier.verify(await token({
    claims: { workflow_ref: undefined, job_workflow_ref: workflowRef },
  })));
  // A configured claim name is the only one read.
  const custom = createCiIdentityVerifier(profile({ repositoryClaim: "project_id" }));
  await assert.rejects(custom.verify(await token()));
});

test("refuses every token when discovery names no HTTPS key set, and tries discovery again later", async () => {
  mock.restoreAll();
  let discoveries = 0;
  mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === `${issuer}/.well-known/openid-configuration`) {
      discoveries += 1;
      return json({ issuer, jwks_uri: discoveries === 1 ? "http://keys.example.test/plain" : discoveredJwks });
    }
    if (url === discoveredJwks) return json({ keys: [rsaJwk] });
    return json({}, 404);
  });
  const verifier = createCiIdentityVerifier(profile());

  await assert.rejects(verifier.verify(await token()));
  assert.deepEqual(await verifier.verify(await token()), { repositoryId, workflowRef });
  assert.equal(discoveries, 2);
});

test("without a CI identity profile the API starts and refuses every run admission", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hypershell-ci-identity-"));
  const authorityKey = join(directory, "authority.pem");
  const runTokenKey = join(directory, "run-token.pem");
  await writeFile(authorityKey, generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }));
  await writeFile(
    runTokenKey,
    generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  mock.restoreAll();
  const application = createApiApplication({
    database: { driver: "aws-data-api", resourceArn: "cluster-arn", secretArn: "secret-arn", database: "hypershell" },
    leaseDurationSeconds: 90,
    authoritySigningPrivateKeyFile: authorityKey,
    authoritySigningKeyId: "authority-key-1",
    authorityFreshnessValidForSeconds: 60,
    authorityAdmissionBearerDigest: Buffer.alloc(32),
    runTokenSigningPrivateKeyFile: runTokenKey,
    runTokenSigningKeyId: "run-token-key-1",
    runTokenAudience: "test-gateway",
    runTokenValidForSeconds: 300,
    portalClients: [],
  });
  await new Promise<void>((resolve) => application.server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = application.server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/runs`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await token()}`,
        "content-type": "application/json",
        "idempotency-key": "request-1",
      },
      body: "{}",
    });
    assert.equal(response.status, 401);
    assert.deepEqual(
      { ...await response.json() as Record<string, unknown> },
      { code: "AUTHENTICATION_FAILED", reason: "The request could not be authenticated.", retryable: false },
    );
  } finally {
    await application.close();
    await rm(directory, { recursive: true, force: true });
  }
});
