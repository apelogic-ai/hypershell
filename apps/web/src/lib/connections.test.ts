import assert from "node:assert/strict";
import test from "node:test";

import {
  connectionName,
  jiraConnectionRequestBody,
  jiraProviders,
  type ConnectionsBackendList,
  type CreateJiraConnectionInput,
} from "./connections.ts";

const key = {
  keyId: "connection-key-v1",
  algorithm: "RSA-OAEP-256",
  suites: ["RSA-OAEP-256+A256GCM"],
  publicKeyJwk: { kty: "RSA", n: "public-modulus", e: "AQAB" },
};

test("Jira cards come only from a backend's complete supported declaration", () => {
  const list: ConnectionsBackendList = {
    items: [
      {
        metadata: { id: "ready" },
        spec: {
          displayName: "ready",
          encryptionKeys: [key],
          capabilities: { connectionKinds: [{
            kind: "jira",
            modes: ["service"],
            secretFields: ["clientId", "clientSecret"],
            parameters: [{ name: "cloudId", format: "uuid" }],
          }] },
        },
      },
      {
        metadata: { id: "missing-key" },
        spec: { displayName: "missing-key", capabilities: { connectionKinds: [{ kind: "jira", modes: ["service"] }] } },
      },
      {
        metadata: { id: "future-shape" },
        spec: {
          displayName: "future-shape",
          encryptionKeys: [{ ...key, algorithm: "future" }],
          capabilities: { connectionKinds: ["jira"] },
        },
      },
    ],
    identities: [{ backendId: "ready", backendIdentity: "Production" }],
  };
  assert.deepEqual(jiraProviders(list), [{ backendId: "ready", backendName: "Production", encryptionKeys: [key] }]);
});

test("connection names are stable contract slugs", () => {
  assert.equal(connectionName(" Work Items – Europe "), "work-items-europe");
  assert.equal(connectionName("A".repeat(40)), "a".repeat(32));
  assert.throws(() => connectionName("!!!"), /name/i);
});

test("the server request is reconstructed without unknown or plaintext fields", () => {
  const input = {
    backendId: "backend-1",
    name: "work-items",
    displayName: " Work items ",
    cloudId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b",
    encryptedValue: {
      format: "encrypted",
      version: 2,
      issuedAt: 1_796_817_600,
      suite: "RSA-OAEP-256+A256GCM",
      recipients: [{ keyId: "connection-key-v1", algorithm: "RSA-OAEP-256", encapsulation: "wrapped" }],
      nonce: "nonce",
      ciphertext: "ciphertext",
      plaintext: { clientId: "must-not-pass", clientSecret: "must-not-pass" },
    },
    clientSecret: "must-not-pass",
  } as unknown as CreateJiraConnectionInput;
  const body = jiraConnectionRequestBody(input);
  assert.deepEqual(body, {
    backendId: "backend-1",
    connectionKind: "jira",
    name: "work-items",
    displayName: "Work items",
    parameters: { cloudId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" },
    encryptedValue: {
      format: "encrypted",
      version: 2,
      issuedAt: 1_796_817_600,
      suite: "RSA-OAEP-256+A256GCM",
      recipients: [{ keyId: "connection-key-v1", algorithm: "RSA-OAEP-256", encapsulation: "wrapped" }],
      nonce: "nonce",
      ciphertext: "ciphertext",
    },
    authorization: { mode: "service" },
  });
  assert.doesNotMatch(JSON.stringify(body), /must-not-pass/u);
  assert.equal(jiraConnectionRequestBody({
    ...input,
    encryptedValue: { ...input.encryptedValue, recipients: undefined },
  } as unknown as CreateJiraConnectionInput), undefined);
});
