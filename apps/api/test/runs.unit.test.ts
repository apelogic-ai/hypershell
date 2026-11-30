import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

import { exportJWK, SignJWT } from "jose";

import { createGithubCiIdentityVerifier } from "../src/api.ts";

const audience = "example-api";
const repositoryId = "12345";
const workflowRef = "example/repository/.github/workflows/run.yml@refs/heads/main";
const signing = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const psSigning = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicJwk = { ...await exportJWK(signing.publicKey), alg: "RS256", kid: "key-1", use: "sig" };
const psPublicJwk = { ...await exportJWK(psSigning.publicKey), alg: "PS256", kid: "key-ps", use: "sig" };
const server = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ keys: [publicJwk, psPublicJwk] }));
});
let issuer: string;

before(async () => {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error === undefined ? resolve() : reject(error));
  });
});

async function token(options: {
  issuer?: string;
  audience?: string;
  privateKey?: typeof signing.privateKey;
  claims?: Record<string, unknown>;
  algorithm?: "RS256" | "PS256";
  keyId?: string;
  expirationTime?: string | number;
  notBefore?: string | number;
} = {}): Promise<string> {
  const jwt = new SignJWT({ repository_id: repositoryId, workflow_ref: workflowRef, ...options.claims })
    .setProtectedHeader({ alg: options.algorithm ?? "RS256", kid: options.keyId ?? "key-1" })
    .setIssuer(options.issuer ?? issuer)
    .setAudience(options.audience ?? audience)
    .setIssuedAt()
    .setExpirationTime(options.expirationTime ?? "5m");
  if (options.notBefore !== undefined) {
    jwt.setNotBefore(options.notBefore);
  }
  return jwt.sign(options.privateKey ?? signing.privateKey);
}

test("verifies immutable repository and direct workflow claims through remote JWKS", async () => {
  const verifier = createGithubCiIdentityVerifier(issuer, audience);
  assert.deepEqual(await verifier.verify(await token()), { repositoryId, workflowRef });
});

test("refuses the wrong issuer, audience, signature, or missing identity claims", async () => {
  const verifier = createGithubCiIdentityVerifier(issuer, audience);
  await assert.rejects(verifier.verify(await token({ issuer: `${issuer}/other` })));
  await assert.rejects(verifier.verify(await token({ audience: "other-api" })));
  await assert.rejects(verifier.verify(await token({ privateKey: other.privateKey })));
  await assert.rejects(verifier.verify(await token({ claims: { repository_id: undefined } })));
  await assert.rejects(verifier.verify(await token({
    claims: { workflow_ref: undefined, job_workflow_ref: workflowRef },
  })));
});

test("refuses expired, not-yet-valid, and non-RS256 identity tokens", async () => {
  const verifier = createGithubCiIdentityVerifier(issuer, audience);
  await assert.rejects(verifier.verify(await token({ expirationTime: "-1s" })));
  await assert.rejects(verifier.verify(await token({ notBefore: "5m" })));
  await assert.rejects(verifier.verify(await token({
    algorithm: "PS256",
    keyId: "key-ps",
    privateKey: psSigning.privateKey,
  })));
});
