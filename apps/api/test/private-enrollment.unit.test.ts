import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import {
  GetSecretValueCommand,
  PutSecretValueCommand,
} from "@aws-sdk/client-secrets-manager";

import {
  createPrivateEnrollmentServer,
  PrivateEnrollmentAlreadyProvisionedError,
  provisionPrivateEnrollment,
  provisionPrivateEnrollmentFromEnvironment,
  type EnrollmentRecord,
  type StoreEnrollment,
} from "../src/private-enrollment.ts";
import type { DatabaseConfiguration } from "../src/database.ts";

const config = {
  credentialSecretArn: "arn:aws:secretsmanager:us-east-2:123456789012:secret:governor-credential",
  tenantId: "tenant-one",
  ttlSeconds: 600,
};

test("the private enrollment entrypoint reports startup failures", () => {
  const result = spawnSync(
    process.execPath,
    [new URL("../src/private-enrollment-server.ts", import.meta.url).pathname],
    {
      encoding: "utf8",
      env: { ...process.env, PORT: "not-a-port" },
    },
  );

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Private enrollment server failed to start\./);
});

async function captureAllOutput(operation: () => Promise<void>): Promise<string> {
  const output: string[] = [];
  const consoleMethods = ["debug", "error", "info", "log", "warn"] as const;
  const originals = new Map<typeof consoleMethods[number], (...values: unknown[]) => void>();
  for (const method of consoleMethods) {
    originals.set(method, console[method]);
    console[method] = (...values: unknown[]) => {
      output.push(values.map(String).join(" "));
    };
  }
  const stdoutWrite = process.stdout.write;
  const stderrWrite = process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    output.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    output.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    await operation();
  } finally {
    for (const method of consoleMethods) console[method] = originals.get(method)!;
    process.stdout.write = stdoutWrite;
    process.stderr.write = stderrWrite;
  }
  return output.join("\n");
}

async function captureErrorOutput(operation: () => Promise<void>): Promise<string> {
  const output: string[] = [];
  const original = console.error;
  console.error = (...values: unknown[]) => {
    output.push(values.map(String).join(" "));
  };
  try {
    await operation();
  } finally {
    console.error = original;
  }
  return output.join("\n");
}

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
  assert.equal(stored.tenantId, "tenant-one");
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

test("never writes the raw enrollment token to console, stdout, or stderr", async () => {
  let rawToken = "";
  const output = await captureAllOutput(async () => {
    await provisionPrivateEnrollment(config, {
      randomSecret: () => "logging-test-secret",
      now: () => new Date("2026-11-30T00:00:00.000Z"),
      storeEnrollment: async (_record, publish) => publish(),
      writeSecret: async (_secretArn, value) => {
        rawToken = value;
      },
    });
  });

  assert.match(rawToken, /^enr_[0-9a-f]{64}\.logging-test-secret$/);
  assert.equal(output.includes(rawToken), false);
});

test("production wiring reads the database, migrates, and writes exactly one credential secret", async () => {
  const commands: Array<GetSecretValueCommand | PutSecretValueCommand> = [];
  const migrated: DatabaseConfiguration[] = [];
  const stores: DatabaseConfiguration[] = [];
  let result: { success: true } | undefined;
  const output = await captureAllOutput(async () => {
    result = await provisionPrivateEnrollmentFromEnvironment({
      DATABASE_NAME: "hypershell",
      DATABASE_HOST: "database.example.test",
      DATABASE_PORT: "5432",
      DATABASE_SECRET_ARN: "database-secret",
      ENROLLMENT_TOKEN_TTL_SECONDS: "600",
      GOVERNOR_CREDENTIAL_SECRET_ARN: "credential-secret",
      ENROLLMENT_TENANT_ID: "tenant-one",
    }, {
      createSecretsManagerClient: () => ({
        async send(command: GetSecretValueCommand | PutSecretValueCommand) {
          commands.push(command);
          if (command instanceof GetSecretValueCommand) {
            return {
              SecretString: JSON.stringify({
                username: "api user",
                password: "database password",
              }),
            };
          }
          return {};
        },
      }),
      migrateDatabase: async (database) => {
        migrated.push(database);
      },
      createEnrollmentStore: (database) => {
        stores.push(database);
        return async (_record, publish) => publish();
      },
      randomSecret: () => "wiring-test-secret",
      now: () => new Date("2026-11-30T00:00:00.000Z"),
    });
  });

  const expectedDatabaseUrl =
    "postgres://api%20user:database%20password@database.example.test:5432/hypershell?sslmode=verify-full";
  assert.deepEqual(result, { success: true });
  const expectedDatabase = {
    driver: "node-postgres",
    url: expectedDatabaseUrl,
    maxConnections: 1,
  };
  assert.deepEqual(migrated, [expectedDatabase]);
  assert.deepEqual(stores, [expectedDatabase]);
  assert.equal(commands.length, 2);
  assert.ok(commands[0] instanceof GetSecretValueCommand);
  assert.deepEqual(commands[0].input, { SecretId: "database-secret" });
  assert.ok(commands[1] instanceof PutSecretValueCommand);
  assert.equal(commands[1].input.SecretId, "credential-secret");
  const rawToken = commands[1].input.SecretString ?? "";
  assert.match(rawToken, /^enr_[0-9a-f]{64}\.wiring-test-secret$/);
  assert.equal(output.includes(rawToken), false);
});

test("Data API private enrollment never reads or returns the database credential", async () => {
  const commands: Array<GetSecretValueCommand | PutSecretValueCommand> = [];
  const databases: DatabaseConfiguration[] = [];
  await provisionPrivateEnrollmentFromEnvironment({
    DATABASE_DRIVER: "aws-data-api",
    DATABASE_RESOURCE_ARN: "cluster-arn",
    DATABASE_SECRET_ARN: "database-secret",
    DATABASE_NAME: "example_api",
    ENROLLMENT_TOKEN_TTL_SECONDS: "600",
    GOVERNOR_CREDENTIAL_SECRET_ARN: "credential-secret",
    ENROLLMENT_TENANT_ID: "tenant-one",
  }, {
    createSecretsManagerClient: () => ({
      async send(command: GetSecretValueCommand | PutSecretValueCommand) {
        commands.push(command);
        if (command instanceof GetSecretValueCommand) {
          throw new Error("The Data API credential must remain in Secrets Manager.");
        }
        return {};
      },
    }),
    migrateDatabase: async (database) => {
      databases.push(database);
    },
    createEnrollmentStore: (database) => {
      databases.push(database);
      return async (_record, publish) => publish();
    },
    randomSecret: () => "wiring-test-secret",
    now: () => new Date("2026-11-30T00:00:00.000Z"),
  });

  const expectedDatabase = {
    driver: "aws-data-api",
    resourceArn: "cluster-arn",
    secretArn: "database-secret",
    database: "example_api",
  };
  assert.deepEqual(databases, [expectedDatabase, expectedDatabase]);
  assert.equal(commands.length, 1);
  assert.ok(commands[0] instanceof PutSecretValueCommand);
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

test("the invocation endpoint logs a sanitized error class and message", async () => {
  const databaseUrl = "postgres://api-user:database-password@database.example.test:5432/example";
  const secretArn = "arn:aws:secretsmanager:us-east-2:123456789012:secret:database-secret";
  const enrollmentToken = `enr_${"a".repeat(64)}.raw-enrollment-secret`;
  let responseStatus: number | undefined;
  const output = await captureErrorOutput(async () => {
    const server = createPrivateEnrollmentServer(async () => {
      throw new TypeError(
        `Database connection failed at ${databaseUrl} for ${secretArn} using ${enrollmentToken}`,
      );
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
      responseStatus = response.status;
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => error === undefined ? resolve() : reject(error))
      );
    }
  });

  assert.equal(responseStatus, 500);
  assert.match(
    output,
    /Private enrollment failed: TypeError: Database connection failed at \[redacted-url\] for \[redacted-arn\] using \[redacted-token\]/,
  );
  assert.equal(output.includes("database-password"), false);
  assert.equal(output.includes(secretArn), false);
  assert.equal(output.includes(enrollmentToken), false);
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
