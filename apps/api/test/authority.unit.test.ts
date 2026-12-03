import assert from "node:assert/strict";
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  verify,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import canonicalize from "canonicalize";

import {
  authorityDigest,
  createApiApplication,
  signAuthorityPayload,
  verifyAuthorityResource,
} from "../src/api.ts";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const vectorDirectory = new URL(
  "../../../contract/governor/v0/vectors/authority/",
  import.meta.url,
);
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
  const digest = authorityDigest(signed);
  assert.equal(digest, authorityDigest({
    ...signed,
    backendRef: { id: "backend-1" },
  }));
  assert.equal(
    digest,
    "sha256:c8817bff44d6f1b230929be577afacecb50b9ea2f334d179c33f18ac2cd7141d",
  );
});

test("API signing code reproduces committed authority vectors byte for byte", () => {
  const keyId = "authority-vector-test-key";
  const vectorKey = createPrivateKey(readFileSync(new URL(
    "test-only-private-key.pem",
    vectorDirectory,
  )));
  const timestamp = "2026-11-29T00:00:00.000Z";
  const flowGrant = {
    grantId: "vector-flow-grant",
    backendRef: { id: "backend-vector" },
    workflowDigest: `sha256:${"1".repeat(64)}`,
    principal: { subjectRef: "subject-vector" },
    toolsByStep: {},
    loopBounds: {},
    spendCap: { amount: "10.00", currency: "USD" },
    policySequence: 1,
    notAfter: "2099-01-01T00:00:00Z",
  };
  const budgetLease = {
    leaseId: "vector-budget-lease",
    backendRef: { id: "backend-vector" },
    amount: { amount: "8.00", currency: "USD" },
    cap: { amount: "10.00", currency: "USD" },
    notAfter: "2099-01-01T00:00:00Z",
  };
  const approvalRecord = {
    approvalId: "vector-approval-record",
    backendRef: { id: "backend-vector" },
    runRef: { id: "vector-run" },
    decisionRequestId: "vector-decision-request",
    subjectRef: "vector-step",
    decision: "approved",
    notAfter: "2099-01-01T00:00:00Z",
  };
  const heldRunApprovalRecord = {
    approvalId: "vector-held-run-approval-record",
    backendRef: { id: "backend-vector" },
    runRef: { id: "vector-held-run" },
    decisionRequestId: "vector-held-run-decision-request",
    subjectRef: "vector-held-run-hold",
    decision: "approved",
    notAfter: "2099-01-01T00:00:00Z",
    heldRun: {
      requestDigest: `sha256:${"2".repeat(64)}`,
      grantedDifferences: [
        { parameter: "budget", grant: { kind: "quantity", value: "25.00", unit: "USD" } },
        { parameter: "tools", grant: { kind: "set", values: ["deploy"] } },
      ],
      approverRef: "vector-approver",
      useBy: "2099-01-01T00:00:00Z",
      singleUse: true,
    },
  };
  const resource = (kind: string, id: string, value: unknown) => ({
    apiVersion: "v0",
    kind,
    metadata: {
      id,
      generation: 1,
      resourceVersion: `${id}-version-1`,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    spec: {
      signed: value,
      signature: signAuthorityPayload(value, vectorKey, keyId),
    },
    status: { observedGeneration: 0, conditions: [] },
  });
  const vectors = {
    "flow-grant.json": resource("FlowGrant", flowGrant.grantId, flowGrant),
    "budget-lease.json": resource("BudgetLease", budgetLease.leaseId, budgetLease),
    "approval-record.json": resource(
      "ApprovalRecord",
      approvalRecord.approvalId,
      approvalRecord,
    ),
    "held-run-approval-record.json": resource(
      "ApprovalRecord",
      heldRunApprovalRecord.approvalId,
      heldRunApprovalRecord,
    ),
  };
  const digests = {
    "flow-grant.json": authorityDigest(flowGrant),
    "budget-lease.json": authorityDigest(budgetLease),
    "approval-record.json": authorityDigest(approvalRecord),
    "held-run-approval-record.json": authorityDigest(heldRunApprovalRecord),
  };
  const unsignedFreshness = {
    backendId: "backend-vector",
    validForSeconds: 300,
    flowGrants: [],
    budgetLease: {
      id: budgetLease.leaseId,
      digest: digests["budget-lease.json"],
    },
    keyId,
  };
  const vectorPublicKey = createPublicKey(vectorKey).export({ format: "jwk" });
  const files: Record<string, unknown> = {
    ...vectors,
    "renewal-freshness.json": {
      freshness: {
        ...unsignedFreshness,
        signature: signAuthorityPayload(unsignedFreshness, vectorKey, keyId).value,
      },
    },
    "digests.json": digests,
    "public-keys.json": {
      [keyId]: {
        crv: vectorPublicKey.crv,
        x: vectorPublicKey.x,
        kty: vectorPublicKey.kty,
      },
    },
  };

  for (const [name, expected] of Object.entries(files)) {
    assert.equal(
      readFileSync(new URL(name, vectorDirectory), "utf8"),
      `${JSON.stringify(expected, null, 2)}\n`,
      name,
    );
  }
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
      database: {
        driver: "node-postgres",
        url: "postgres://postgres:postgres@127.0.0.1:5432/postgres",
      },
      leaseDurationSeconds: 90,
      authoritySigningPrivateKeyFile: "/path/that/does/not/exist.pem",
      authoritySigningKeyId: "authority-key-1",
      authorityFreshnessValidForSeconds: 60,
      authorityAdmissionBearerDigest: Buffer.alloc(32),
      ciIdentityVerifier: { async verify() { throw new Error("not used"); } },
      runTokenSigningPrivateKeyFile: "/path/that/does/not/exist.pem",
      runTokenSigningKeyId: "run-token-key-1",
      runTokenAudience: "test-gateway",
      runTokenValidForSeconds: 300,
    }),
    /AUTHORITY_SIGNING_PRIVATE_KEY_FILE must contain a readable private key/,
  );
});
