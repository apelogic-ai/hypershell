import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { privateDecrypt, constants, webcrypto } from "node:crypto";
import test from "node:test";

import { encryptConnectionValue } from "./connection-value.ts";

const vectorDirectory = new URL("../../../../contract/governor/v0/vectors/connection-value/", import.meta.url);

test("browser encryption matches the shared parameterized envelope vector", async () => {
  const vector = JSON.parse(await readFile(new URL("suite-a-parameters.json", vectorDirectory), "utf8"));
  const privateKey = await readFile(new URL(vector.privateKeyFile, vectorDirectory), "utf8");
  const randomValues = [
    Buffer.from(vector.dataKey, "base64url"),
    Buffer.from(vector.encryptedValue.nonce, "base64url"),
  ];

  const encrypted = await encryptConnectionValue({
    backendId: vector.binding.backendId,
    connectionKind: vector.binding.connectionKind,
    name: vector.binding.name,
    mode: vector.binding.mode,
    parameters: vector.binding.parameters,
    value: JSON.parse(vector.plaintext),
    encryptionKeys: [vector.publicKey],
    issuedAt: vector.binding.issuedAt,
  }, webcrypto as Crypto, (length) => {
    const value = randomValues.shift();
    assert.equal(value?.byteLength, length);
    return new Uint8Array(value!);
  });

  assert.equal(encrypted.ciphertext, vector.encryptedValue.ciphertext);
  assert.equal(encrypted.nonce, vector.encryptedValue.nonce);
  assert.deepEqual(
    privateDecrypt({
      key: privateKey,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: "sha256",
    }, Buffer.from(encrypted.recipients[0]!.encapsulation, "base64url")),
    Buffer.from(vector.dataKey, "base64url"),
  );
});

test("browser encryption binds a delegated value to its subject", async () => {
  const vector = JSON.parse(await readFile(new URL("suite-a-delegated.json", vectorDirectory), "utf8"));
  const randomValues = [
    Buffer.from(vector.dataKey, "base64url"),
    Buffer.from(vector.encryptedValue.nonce, "base64url"),
  ];

  const encrypted = await encryptConnectionValue({
    backendId: vector.binding.backendId,
    connectionKind: vector.binding.connectionKind,
    name: vector.binding.name,
    mode: vector.binding.mode,
    subjectRef: vector.binding.subjectRef,
    value: JSON.parse(vector.plaintext),
    encryptionKeys: [vector.publicKey],
    issuedAt: vector.binding.issuedAt,
  }, webcrypto as Crypto, (length) => {
    const value = randomValues.shift();
    assert.equal(value?.byteLength, length);
    return new Uint8Array(value!);
  });

  assert.equal(encrypted.ciphertext, vector.encryptedValue.ciphertext);
});

test("browser encryption binds the admin's scopes, in their order", async () => {
  const vector = JSON.parse(await readFile(new URL("suite-a-scopes.json", vectorDirectory), "utf8"));
  const randomValues = [
    Buffer.from(vector.dataKey, "base64url"),
    Buffer.from(vector.encryptedValue.nonce, "base64url"),
  ];

  const encrypted = await encryptConnectionValue({
    backendId: vector.binding.backendId,
    connectionKind: vector.binding.connectionKind,
    name: vector.binding.name,
    mode: vector.binding.mode,
    subjectRef: vector.binding.subjectRef,
    parameters: vector.binding.parameters,
    scopes: vector.binding.scopes,
    value: JSON.parse(vector.plaintext),
    encryptionKeys: [vector.publicKey],
    issuedAt: vector.binding.issuedAt,
  }, webcrypto as Crypto, (length) => {
    const value = randomValues.shift();
    assert.equal(value?.byteLength, length);
    return new Uint8Array(value!);
  });

  assert.equal(encrypted.ciphertext, vector.encryptedValue.ciphertext);
});

test("browser encryption refuses unsupported keys and oversized plaintext", async () => {
  const vector = JSON.parse(await readFile(new URL("suite-a-parameters.json", vectorDirectory), "utf8"));
  const common = {
    backendId: "backend-1",
    connectionKind: "tracker",
    name: "work-items",
    mode: "service",
    parameters: { cloudId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" },
  } as const;
  await assert.rejects(
    encryptConnectionValue({ ...common, value: { clientId: "id", clientSecret: "secret" }, encryptionKeys: [] }, webcrypto as Crypto),
    // Shared code names no system: the message is the same whatever the connection reaches.
    { message: "This backend cannot encrypt this connection yet." },
  );
  await assert.rejects(
    encryptConnectionValue({
      ...common,
      value: { clientId: "id", clientSecret: "x".repeat(16_384) },
      encryptionKeys: [vector.publicKey],
    }, webcrypto as Crypto),
    /too large/i,
  );
});
