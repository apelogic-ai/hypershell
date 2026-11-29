import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";

import canonicalize from "canonicalize";

import {
  authorityDigest,
  createApiApplication,
  signAuthorityPayload,
  verifyAuthorityResource,
} from "../src/api.ts";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const signed = {
  grantId: "grant-1",
  backendRef: { id: "backend-1" },
  workflowDigest: "sha256:workflow",
  principal: {},
  toolsByStep: {},
  loopBounds: {},
  spendCap: { amount: "10.00", currency: "USD" },
  policySequence: 1,
  notAfter: "2026-12-01T00:00:00Z",
};

test("signAuthorityPayload signs RFC 8785 bytes with canonical unpadded Ed25519", () => {
  const signature = signAuthorityPayload(signed, privateKey, "authority-key-1");
  assert.deepEqual(
    { algorithm: signature.algorithm, keyId: signature.keyId },
    { algorithm: "Ed25519", keyId: "authority-key-1" },
  );
  assert.match(signature.value, /^[A-Za-z0-9_-]{85}[AQgw]$/);
  assert.equal(
    verify(
      null,
      Buffer.from(canonicalize(signed)!, "utf8"),
      publicKey,
      Buffer.from(signature.value, "base64url"),
    ),
    true,
  );
});

test("authorityDigest is stable across object key order", () => {
  assert.equal(authorityDigest(signed), authorityDigest({
    ...signed,
    backendRef: { id: "backend-1" },
  }));
  assert.match(authorityDigest(signed), /^sha256:[A-Za-z0-9_-]{43}$/);
});

test("verifyAuthorityResource refuses an unsigned grant", () => {
  assert.throws(
    () => verifyAuthorityResource({ spec: { signed } }, publicKey, "authority-key-1"),
    /signature/,
  );
});

test("verifyAuthorityResource refuses a tampered grant", () => {
  const signature = signAuthorityPayload(signed, privateKey, "authority-key-1");
  assert.throws(
    () => verifyAuthorityResource(
      { spec: { signed: { ...signed, workflowDigest: "sha256:changed" }, signature } },
      publicKey,
      "authority-key-1",
    ),
    /signature/,
  );
});

test("API startup refuses a missing authority signing key file", () => {
  assert.throws(
    () => createApiApplication({
      databaseUrl: "postgres://postgres:postgres@127.0.0.1:5432/postgres",
      leaseDurationSeconds: 90,
      authoritySigningPrivateKeyFile: "/path/that/does/not/exist.pem",
      authoritySigningKeyId: "authority-key-1",
      authorityFreshnessValidForSeconds: 60,
      authorityAdmissionBearerDigest: Buffer.alloc(32),
    }),
    /AUTHORITY_SIGNING_PRIVATE_KEY_FILE must contain a readable private key/,
  );
});
