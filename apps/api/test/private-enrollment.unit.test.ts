import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import {
  createPrivateEnrollmentServer,
  PrivateEnrollmentAlreadyProvisionedError,
  provisionPrivateEnrollment,
  type EnrollmentRecord,
  type StoreEnrollment,
} from "../src/private-enrollment.ts";

const config = {
  credentialSecretArn: "arn:aws:secretsmanager:us-east-2:123456789012:secret:governor-credential",
  ttlSeconds: 600,
};

test("stores one digest, writes the raw token only to the credential secret, and returns success", async () => {
  let stored: EnrollmentRecord | undefined;
  const writes: Array<{ secretArn: string; value: string }> = [];
  const storeEnrollment: StoreEnrollment = async (record, publish) => {
    stored = record;
    await publish();
  };

  const result = await provisionPrivateEnrollment(config, {
    randomSecret: () => "test-only-secret",
    now: () => new Date("2026-11-30T00:00:00.000Z"),
    storeEnrollment,
    writeSecret: async (secretArn, value) => {
      writes.push({ secretArn, value });
    },
  });

  assert.deepEqual(result, { success: true });
  assert.deepEqual(Object.keys(result), ["success"]);
  assert.ok(stored);
  assert.equal(stored.expiresAt.toISOString(), "2026-11-30T00:10:00.000Z");
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.secretArn, config.credentialSecretArn);
  assert.match(writes[0]?.value ?? "", /^enr_[0-9a-f]{64}\.test-only-secret$/);
  assert.equal(stored.tokenId, writes[0]?.value.split(".", 1)[0]);
  assert.equal(stored.secretDigest.toString("hex"),
    "64af848afc4e507188b584e1bf9bdece3fe17bce49e77a86a6f97004fd5face5");
  assert.equal(JSON.stringify(result).includes("test-only-secret"), false);
});

test("refuses re-invocation before another credential secret write", async () => {
  const records = new Set<string>();
  const writes: string[] = [];
  const storeEnrollment: StoreEnrollment = async (record, publish) => {
    if (records.has(record.tokenId)) {
      throw new PrivateEnrollmentAlreadyProvisionedError();
    }
    records.add(record.tokenId);
    await publish();
  };
  const dependencies = {
    randomSecret: () => "test-only-secret",
    now: () => new Date("2026-11-30T00:00:00.000Z"),
    storeEnrollment,
    writeSecret: async (_secretArn: string, value: string) => {
      writes.push(value);
    },
  };

  assert.deepEqual(await provisionPrivateEnrollment(config, dependencies), { success: true });
  await assert.rejects(
    provisionPrivateEnrollment(config, dependencies),
    PrivateEnrollmentAlreadyProvisionedError,
  );
  assert.deepEqual(writes, [writes[0]]);
  assert.equal(writes.length, 1);
});

test("the invocation endpoint returns only a success marker", async () => {
  const server = createPrivateEnrollmentServer(async () => ({ success: true }));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/events`, {
      method: "POST",
      body: JSON.stringify({ ignored: true }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.deepEqual(await response.json(), { success: true });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => error === undefined ? resolve() : reject(error))
    );
  }
});

test("the invocation endpoint refuses re-invocation without returning data", async () => {
  const server = createPrivateEnrollmentServer(async () => {
    throw new PrivateEnrollmentAlreadyProvisionedError();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/events`, {
      method: "POST",
      body: "{}",
    });
    assert.equal(response.status, 409);
    assert.equal(await response.text(), "");
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => error === undefined ? resolve() : reject(error))
    );
  }
});
