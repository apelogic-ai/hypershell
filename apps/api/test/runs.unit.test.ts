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
const publicJwk = { ...await exportJWK(signing.publicKey), alg: "RS256", kid: "key-1", use: "sig" };
const server = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ keys: [publicJwk] }));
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
} = {}): Promise<string> {
  return new SignJWT({ repository_id: repositoryId, job_workflow_ref: workflowRef, ...options.claims })
    .setProtectedHeader({ alg: "RS256", kid: "key-1" })
    .setIssuer(options.issuer ?? issuer)
    .setAudience(options.audience ?? audience)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(options.privateKey ?? signing.privateKey);
}

test("verifies immutable repository and workflow claims through remote JWKS", async () => {
  const verifier = createGithubCiIdentityVerifier(issuer, audience);
  assert.deepEqual(await verifier.verify(await token()), { repositoryId, workflowRef });
});

test("refuses the wrong issuer, audience, signature, or missing identity claims", async () => {
  const verifier = createGithubCiIdentityVerifier(issuer, audience);
  await assert.rejects(verifier.verify(await token({ issuer: `${issuer}/other` })));
  await assert.rejects(verifier.verify(await token({ audience: "other-api" })));
  await assert.rejects(verifier.verify(await token({ privateKey: other.privateKey })));
  await assert.rejects(verifier.verify(await token({ claims: { repository_id: undefined } })));
});
