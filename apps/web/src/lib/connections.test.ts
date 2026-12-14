import assert from "node:assert/strict";
import test from "node:test";

import { connectionBackends, connectionName, connectionRequestBody, parseScopes, suggestedScopes, systemName, visibleConnections, type ConnectionList, type ConnectionsBackendList, type CreateConnectionInput } from "./connections.ts";

const key = {
  keyId: "connection-key-v1",
  algorithm: "RSA-OAEP-256",
  suites: ["RSA-OAEP-256+A256GCM"],
  publicKeyJwk: { kty: "RSA", n: "public-modulus", e: "AQAB" },
};
const list: ConnectionsBackendList = {
  items: [
    {
      metadata: { id: "ready" },
      spec: {
        displayName: "fallback",
        encryptionKeys: [key],
        capabilities: {
          connectionKinds: [
            {
              kind: "work-tracker",
              modes: ["service"],
              secretFields: ["clientId", "clientSecret"],
              parameters: [{ name: "siteId", format: "uuid" }],
              defaultScopes: { service: ["items:read", "items:write"] },
            },
            {
              kind: "source-code",
              modes: ["delegated"],
              secretFields: ["clientId", "clientSecret"],
              parameters: [],
              defaultScopes: { delegated: ["repo:read", "user:read"], service: ["bad scope"] },
              delegatedAuthorization: { owner: "backend", scopes: ["repo:read", "user:read"] },
            },
            "future-system",
          ],
        },
      },
    },
    {
      metadata: { id: "empty" },
      spec: { displayName: "Empty", capabilities: { connectionKinds: [] } },
    },
  ],
  identities: [{ backendId: "ready", backendIdentity: "Production" }],
  heartbeats: [{ backendId: "ready", lastHeartbeatAt: "2026-12-10T11:57:00Z" }],
};

test("backends and systems come only from each backend declaration", () => {
  const backends = connectionBackends(list, Date.parse("2026-12-10T12:00:00Z"));
  assert.equal(backends[0]?.name, "Production");
  assert.deepEqual(backends[0]?.lastHeartbeat, {
    at: "2026-12-10T11:57:00Z",
    ago: "3 min ago",
  });
  assert.deepEqual(
    backends[0]?.kinds.map(({ kind }) => kind),
    ["work-tracker", "source-code", "future-system"],
  );
  assert.deepEqual(backends[0]?.encryptionKeys, [key]);
  assert.deepEqual(backends[0]?.kinds[1]?.delegatedAuthorization, {
    owner: "backend",
    scopes: ["repo:read", "user:read"],
  });
  // Each mode's suggestion only prefills the form; a suggestion that isn't scope text is dropped.
  assert.deepEqual(suggestedScopes(backends[0]!.kinds[0]!, "service"), ["items:read", "items:write"]);
  assert.deepEqual(suggestedScopes(backends[0]!.kinds[1]!, "delegated"), ["repo:read", "user:read"]);
  assert.deepEqual(suggestedScopes(backends[0]!.kinds[1]!, "service"), []);
  assert.deepEqual(suggestedScopes(backends[0]!.kinds[2]!, "service"), []);
  assert.deepEqual(backends[1]?.kinds, []);
  assert.equal(backends[1]?.lastHeartbeat, undefined);
  assert.equal(systemName("work-tracker"), "Work tracker");
});

test("the page query removes Deleted connections but keeps Deleting service and people rows", () => {
  const connection = (id: string, mode: string, phase: string) => ({
    metadata: { id },
    spec: {
      displayName: id,
      connectionKind: "work-tracker",
      backendRef: { id: "ready" },
      authorization: { mode, ...(mode === "delegated" ? { subjectRef: "person-one" } : {}) },
    },
    status: { phase },
  });
  const connections = {
    items: [
      connection("service-deleted", "service", "Revoked"),
      connection("service-deleting", "service", "Revoking"),
      connection("person-deleted", "delegated", "Revoked"),
      connection("person-deleting", "delegated", "Revoking"),
    ],
  } as ConnectionList;
  assert.deepEqual(
    visibleConnections(connections).items.map(({ metadata }) => metadata.id),
    ["service-deleting", "person-deleting"],
  );
});

test("the admin's scopes are parsed from the form as scope text, each listed once", () => {
  assert.deepEqual(parseScopes("  repo:read\n user:read  offline_access "), ["repo:read", "user:read", "offline_access"]);
  assert.deepEqual(parseScopes("   "), []);
  assert.equal(parseScopes("repo:read repo:read"), undefined);
  assert.equal(parseScopes("répo:read"), undefined);
});

test("the server derives the delegated subject and keeps the admin's scopes as given", () => {
  const input = {
    backendId: "ready",
    connectionKind: "source-code",
    mode: "delegated",
    name: "source-code-oauth",
    displayName: " Source code OAuth ",
    parameters: {},
    encryptedValue: {
      format: "encrypted",
      version: 2,
      issuedAt: 1_796_817_600,
      suite: "RSA-OAEP-256+A256GCM",
      recipients: [{
        keyId: "connection-key-v1",
        algorithm: "RSA-OAEP-256",
        encapsulation: "wrapped",
      }],
      nonce: "nonce",
      ciphertext: "ciphertext",
    },
    subjectRef: "attacker-selected-subject",
    scopes: ["repo:read", "admin:org", "offline_access"],
  } as unknown as CreateConnectionInput;
  const subjectRef = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
  const body = connectionRequestBody(input, list, subjectRef);
  assert.deepEqual(body?.authorization, {
    mode: "delegated",
    subjectRef,
    requestedScopes: ["repo:read", "admin:org", "offline_access"],
  });
  assert.doesNotMatch(JSON.stringify(body), /attacker-selected-subject/u);
  assert.equal(connectionRequestBody(input, list), undefined);
  assert.equal(connectionRequestBody(input, list, "not-a-uuid"), undefined);
  // Refused: scopes that aren't a list of scope text, each listed once.
  for (const scopes of [undefined, "repo:read", ["repo read"], [""], ["repo:read", "repo:read"]]) {
    assert.equal(connectionRequestBody({ ...input, scopes } as unknown as CreateConnectionInput, list, subjectRef), undefined,
      JSON.stringify(scopes));
  }
});

test("a delegated connection carries only the identity checks the admin turned off", () => {
  const input = {
    backendId: "ready",
    connectionKind: "source-code",
    mode: "delegated",
    name: "source-code-oauth",
    displayName: "Source code OAuth",
    parameters: {},
    scopes: ["repo:read"],
    encryptedValue: {
      format: "encrypted", version: 2, issuedAt: 1_796_817_600, suite: "RSA-OAEP-256+A256GCM",
      recipients: [{ keyId: "connection-key-v1", algorithm: "RSA-OAEP-256", encapsulation: "wrapped" }],
      nonce: "nonce", ciphertext: "ciphertext",
    },
  } as unknown as CreateConnectionInput;
  const subjectRef = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
  const checks = (identityChecks: unknown) =>
    connectionRequestBody({ ...input, identityChecks } as unknown as CreateConnectionInput, list, subjectRef)?.authorization;

  assert.equal((checks(undefined) as { identityChecks?: unknown }).identityChecks, undefined);
  assert.deepEqual((checks({ accountEmail: true, sameAsSignIn: false, verifiedSignInEmail: true }) as { identityChecks?: unknown }).identityChecks,
    { sameAsSignIn: false });
  // Refused: a check that isn't true or false, an unknown check, and comparing emails without what it needs.
  for (const bad of [{ sameAsSignIn: "no" }, { skip: true }, { accountEmail: false, sameAsSignIn: true, verifiedSignInEmail: true }]) {
    assert.equal(checks(bad), undefined, JSON.stringify(bad));
  }
});

test("connection names are stable contract slugs", () => {
  assert.equal(connectionName(" Work Items – Europe "), "work-items-europe");
  assert.equal(connectionName("A".repeat(40)), "a".repeat(32));
  assert.throws(() => connectionName("!!!"), /name/i);
});

test("the server rebuilds only a declared service request and strips plaintext extras", () => {
  const input = {
    backendId: "ready",
    connectionKind: "work-tracker",
    mode: "service",
    name: "work-items",
    displayName: " Work items ",
    parameters: { siteId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" },
    encryptedValue: {
      format: "encrypted",
      version: 2,
      issuedAt: 1_796_817_600,
      suite: "RSA-OAEP-256+A256GCM",
      recipients: [
        {
          keyId: "connection-key-v1",
          algorithm: "RSA-OAEP-256",
          encapsulation: "wrapped",
        },
      ],
      nonce: "nonce",
      ciphertext: "ciphertext",
      plaintext: { clientSecret: "must-not-pass" },
    },
    clientSecret: "must-not-pass",
    scopes: ["items:read"],
  } as unknown as CreateConnectionInput;
  const body = connectionRequestBody(input, list);
  assert.deepEqual(body, {
    backendId: "ready",
    connectionKind: "work-tracker",
    name: "work-items",
    displayName: "Work items",
    parameters: { siteId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" },
    encryptedValue: {
      format: "encrypted",
      version: 2,
      issuedAt: 1_796_817_600,
      suite: "RSA-OAEP-256+A256GCM",
      recipients: [
        {
          keyId: "connection-key-v1",
          algorithm: "RSA-OAEP-256",
          encapsulation: "wrapped",
        },
      ],
      nonce: "nonce",
      ciphertext: "ciphertext",
    },
    authorization: { mode: "service", requestedScopes: ["items:read"] },
  });
  assert.doesNotMatch(JSON.stringify(body), /must-not-pass/u);
  assert.deepEqual(connectionRequestBody({ ...input, scopes: [] } as CreateConnectionInput, list)?.authorization,
    { mode: "service", requestedScopes: [] });
  assert.equal(connectionRequestBody({ ...input, connectionKind: "undeclared" } as CreateConnectionInput, list), undefined);
  assert.equal(connectionRequestBody({ ...input, mode: "delegated" } as CreateConnectionInput, list), undefined);
  assert.equal(connectionRequestBody({ ...input, backendId: "foreign" } as CreateConnectionInput, list), undefined);
  assert.equal(connectionRequestBody({ ...input, parameters: {} } as CreateConnectionInput, list), undefined);
  assert.equal(
    connectionRequestBody(
      {
        ...input,
        parameters: { siteId: "not-a-uuid" },
      } as CreateConnectionInput,
      list,
    ),
    undefined,
  );
});
