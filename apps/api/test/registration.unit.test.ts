import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { test } from "node:test";

import {
  buildBackendResource,
  canonicalJson,
  hashSecret,
  selectVersion,
  verifySecret,
  type RegistrationRequest,
} from "../src/api.ts";

const publicKeyJwk = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "jwk" });

const request: RegistrationRequest = {
  instanceId: "instance-1",
  leaseGeneration: "1",
  governorVersion: "1.0.0",
  supportedProtocolVersions: ["1"],
  supportedResourceApiVersions: ["v0"],
  capabilities: {
    supportedFeatures: ["registration"],
    runtimeContainment: {
      description: "Runs in an isolated runtime.",
      controls: [
        {
          kind: "isolation",
          description: "Separates each run.",
        },
      ],
    },
    modelGateway: {
      kind: "runtime-gateway",
      spendLevel: "observed",
    },
    connectionKinds: [{ kind: "tracker", modes: ["service"], secretFields: ["client_id", "client_secret"] }],
  },
  backendEncryptionKeys: [{
    keyId: "provisioning-key", algorithm: "RSA-OAEP-256", publicKeyJwk: publicKeyJwk as Record<string, never>,
  }],
};

test("selectVersion chooses the server's preferred common version", () => {
  assert.equal(selectVersion(["1", "0"], ["0", "1"]), "1");
});

test("selectVersion refuses a client without a common version", () => {
  assert.throws(
    () => selectVersion(["1"], ["2"]),
    /supported version/i,
  );
});

test("selectVersion refuses a missing client version declaration", () => {
  assert.throws(
    () => selectVersion(["1"], undefined),
    /supported version/i,
  );
});

test("canonicalJson gives equivalent objects the same representation", () => {
  assert.equal(
    canonicalJson({ second: 2, first: { beta: true, alpha: false } }),
    canonicalJson({ first: { alpha: false, beta: true }, second: 2 }),
  );
});

test("verifySecret accepts a matching secret digest", () => {
  const secret = randomBytes(32).toString("base64url");
  assert.equal(verifySecret(secret, hashSecret(secret)), true);
});

test("verifySecret refuses a different secret digest", () => {
  const secret = randomBytes(32).toString("base64url");
  const differentSecret = randomBytes(32).toString("base64url");
  assert.equal(
    verifySecret(secret, hashSecret(differentSecret)),
    false,
  );
});

test("buildBackendResource records registration as observed", () => {
  const backend = buildBackendResource(request, {
    backendId: "backend-1",
    resourceVersion: "resource-version-1",
    generation: 1,
    now: new Date("2026-11-29T09:00:00Z"),
  });

  assert.equal(backend.apiVersion, "v0");
  assert.equal(backend.kind, "Backend");
  assert.equal(backend.metadata.id, "backend-1");
  assert.equal(backend.metadata.generation, 1);
  assert.equal(backend.status.observedGeneration, 1);
  assert.deepEqual(backend.spec.capabilities.supportedFeatures, ["registration"]);
  assert.equal(backend.spec.capabilities.modelGateway.spendLevel, "observed");
  assert.deepEqual(backend.spec.capabilities.connectionKinds, request.capabilities?.connectionKinds);
  // A registration key lives only in the registering process, so it is never published for connection values.
  assert.equal(backend.spec.encryptionKeys, undefined);
});

test("buildBackendResource keeps only a fixed HTTPS delegated authorization declaration", () => {
  const delegated = {
    authorizationEndpoint: "https://provider.example.test/oauth/authorize",
    clientIdParameter: "clientId",
    scopes: ["work:read"],
    queryParameters: { audience: "https://api.provider.example.test" },
  };
  const capabilities = {
    ...request.capabilities,
    connectionKinds: [{
      kind: "tracker",
      modes: ["delegated"],
      parameters: [{ name: "clientId" }],
      delegatedAuthorization: delegated,
    }],
  };
  const build = (declaration: unknown) => buildBackendResource({
    ...request,
    capabilities: {
      ...capabilities,
      connectionKinds: [{ ...capabilities.connectionKinds[0]!, delegatedAuthorization: declaration }],
    },
  } as RegistrationRequest, {
    backendId: "backend-1",
    resourceVersion: "resource-version-1",
    generation: 1,
    now: new Date("2026-11-29T09:00:00Z"),
  });
  assert.deepEqual(
    build(delegated).spec.capabilities.connectionKinds?.[0],
    capabilities.connectionKinds[0],
  );
  assert.throws(() => build({ ...delegated, authorizationEndpoint: "http://provider.example.test/authorize" }), /HTTPS URL/u);
  assert.throws(() => build({ ...delegated, queryParameters: { redirect_uri: "https://wrong.example.test" } }), /cannot replace/u);
  assert.throws(() => build({ ...delegated, scopes: ["work:read", "work:read"] }), /unique/u);
});

test("buildBackendResource keeps each mode's default scopes, which only prefill the admin's choice", () => {
  const build = (defaultScopes: unknown) => buildBackendResource({
    ...request,
    capabilities: {
      ...request.capabilities,
      connectionKinds: [{ kind: "tracker", modes: ["service", "delegated"], defaultScopes }],
    },
  } as RegistrationRequest, {
    backendId: "backend-1",
    resourceVersion: "resource-version-1",
    generation: 1,
    now: new Date("2026-11-29T09:00:00Z"),
  });
  const defaults = { service: ["work:read", "work:write"], delegated: ["work:read", "offline_access"] };
  assert.deepEqual(build(defaults).spec.capabilities.connectionKinds?.[0], {
    kind: "tracker",
    modes: ["service", "delegated"],
    defaultScopes: defaults,
  });
  assert.throws(() => build(["work:read"]), /defaultScopes/u);
  assert.throws(() => build({ service: "work:read" }), /defaultScopes/u);
  assert.throws(() => build({ service: ["work:read", "work:read"] }), /defaultScopes/u);
  assert.throws(() => build({ service: [""] }), /defaultScopes/u);
});

test("buildBackendResource refuses private or malformed backend encryption keys", () => {
  assert.throws(() => buildBackendResource({
    ...request,
    backendEncryptionKeys: [{
      keyId: "private-key",
      algorithm: "RSA-OAEP-256",
      publicKeyJwk: { ...publicKeyJwk, d: "private" } as unknown as Record<string, never>,
    }],
  }, {
    backendId: "backend-1",
    resourceVersion: "resource-version-1",
    generation: 1,
    now: new Date("2026-11-29T09:00:00Z"),
  }), /public key/i);
});
