import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  BeginTransactionCommand,
  CommitTransactionCommand,
  ExecuteStatementCommand,
  RollbackTransactionCommand,
  type RDSDataClient,
} from "@aws-sdk/client-rds-data";

import {
  DEFAULT_RESUME_RETRY_DELAYS_MS,
  assertTransactionalStatement,
  createDatabase,
  isDatabaseResuming,
  splitSqlStatements,
} from "../src/database.ts";
import { readDatabaseConfiguration, readDatabaseDriver } from "../src/config.ts";

const databaseUrl = "postgres://postgres:postgres@127.0.0.1:5432/hypershell";

test("database configuration defaults to the node-postgres driver", () => {
  assert.equal(readDatabaseDriver({}), "node-postgres");
  assert.equal(readDatabaseDriver({ DATABASE_DRIVER: "node-postgres" }), "node-postgres");
});

test("database configuration selects the Data API with complete coordinates", () => {
  const environment = {
    DATABASE_DRIVER: "aws-data-api",
    DATABASE_RESOURCE_ARN: "arn:aws:rds:us-east-2:123456789012:cluster:example",
    DATABASE_SECRET_ARN: "arn:aws:secretsmanager:us-east-2:123456789012:secret:database",
    DATABASE_NAME: "example_api",
  };
  assert.equal(readDatabaseDriver(environment), "aws-data-api");
  assert.deepEqual(readDatabaseConfiguration(environment), {
    driver: "aws-data-api",
    resourceArn: environment.DATABASE_RESOURCE_ARN,
    secretArn: environment.DATABASE_SECRET_ARN,
    database: environment.DATABASE_NAME,
  });
});

for (const name of ["DATABASE_RESOURCE_ARN", "DATABASE_SECRET_ARN", "DATABASE_NAME"] as const) {
  test(`Data API configuration requires ${name}`, () => {
    const environment: Record<string, string> = {
      DATABASE_DRIVER: "aws-data-api",
      DATABASE_RESOURCE_ARN: "cluster-arn",
      DATABASE_SECRET_ARN: "secret-arn",
      DATABASE_NAME: "example_api",
    };
    delete environment[name];
    assert.throws(() => readDatabaseConfiguration(environment), new RegExp(`${name} is required`));
  });
}

test("database configuration refuses an unsupported driver before connecting", () => {
  assert.throws(
    () => readDatabaseDriver({ DATABASE_DRIVER: "unsupported" }),
    /DATABASE_DRIVER must name a supported database driver/,
  );
  assert.throws(
    () => createDatabase({ driver: "unsupported", url: databaseUrl } as never),
    /Database driver "unsupported" is not supported/,
  );
});

test("migration SQL splits only at top-level statement boundaries", () => {
  const source = `
    -- a semicolon in a comment; is not a boundary
    CREATE TABLE example (value text DEFAULT ';');
    /* nor is this ; */
    CREATE FUNCTION example_fn() RETURNS void AS $body$
    BEGIN
      PERFORM 'inside;body';
    END;
    $body$ LANGUAGE plpgsql;
    INSERT INTO example (value) VALUES ("quoted;identifier");
    INSERT INTO example (value) VALUES ('ordinary\\');
    INSERT INTO example (value) VALUES (E'escaped\\\';still quoted');
  `;
  assert.deepEqual(splitSqlStatements(source), [
    "-- a semicolon in a comment; is not a boundary\n    CREATE TABLE example (value text DEFAULT ';')",
    "/* nor is this ; */\n    CREATE FUNCTION example_fn() RETURNS void AS $body$\n    BEGIN\n      PERFORM 'inside;body';\n    END;\n    $body$ LANGUAGE plpgsql",
    'INSERT INTO example (value) VALUES ("quoted;identifier")',
    "INSERT INTO example (value) VALUES ('ordinary\\')",
    "INSERT INTO example (value) VALUES (E'escaped\\\';still quoted')",
  ]);
});

test("migrations refuse statements PostgreSQL cannot run transactionally", () => {
  for (const statement of [
    "BEGIN",
    "VACUUM backend_registrations",
    "  -- explain why this is unsafe\n  VACUUM backend_registrations",
    "/* outer /* nested */ still outer */ VACUUM backend_registrations",
    "\n/* first */\n-- second\nCREATE DATABASE another_database",
    "CREATE DATABASE another_database",
    "CREATE INDEX CONCURRENTLY backend_idx ON backend_registrations (backend_id)",
  ]) {
    assert.throws(
      () => assertTransactionalStatement(statement),
      /cannot run in the migration transaction/,
    );
  }
  assert.doesNotThrow(() => assertTransactionalStatement(
    "CREATE INDEX backend_idx ON backend_registrations (backend_id)",
  ));
});

test("the Data API driver uses exact coordinates and preserves PostgreSQL values", async () => {
  const commands: object[] = [];
  const client = {
    async send(command: object) {
      commands.push(command);
      if (command instanceof BeginTransactionCommand) return { transactionId: "transaction-1" };
      if (command instanceof ExecuteStatementCommand) {
        return {
          columnMetadata: [
            { name: "created_at", typeName: "timestamptz" },
            { name: "document", typeName: "jsonb" },
            { name: "digest", typeName: "bytea" },
            { name: "count", typeName: "int8" },
          ],
          records: [[
            { stringValue: "2026-12-01 12:30:00.000" },
            { stringValue: '{"ready":true}' },
            { blobValue: new Uint8Array([1, 2, 3]) },
            { longValue: 42 },
          ]],
        };
      }
      return {};
    },
  } as unknown as RDSDataClient;
  const database = createDatabase({
    driver: "aws-data-api",
    resourceArn: "cluster-arn",
    secretArn: "secret-arn",
    database: "example_api",
  }, client);

  const occurredAt = new Date("2026-12-01T12:30:00.000Z");
  const auditId = "5a875ee4-9b7b-4867-8296-345e431a2569";
  const rows = await database<Array<{
    created_at: Date;
    document: unknown;
    digest: Buffer;
    count: string;
  }>>`
    SELECT ${Buffer.from([4, 5])} AS digest,
           ${occurredAt} AS occurred_at,
           ${database.numeric("12")} AS lease_generation,
           ${database.uuid(auditId)} AS audit_id,
           ${database.timestamptz(null)} AS optional_at,
           ${database.numeric(null)} AS optional_count
  `;
  await database.begin(async (transaction) => {
    await transaction`SELECT ${"inside"} AS value`;
  });
  await database.end();

  assert.equal(rows[0]?.created_at.toISOString(), "2026-12-01T12:30:00.000Z");
  assert.deepEqual(rows[0]?.document, { ready: true });
  assert.deepEqual(rows[0]?.digest, Buffer.from([1, 2, 3]));
  assert.equal(rows[0]?.count, "42");
  assert.deepEqual(commands.map((command) => command.constructor), [
    ExecuteStatementCommand,
    BeginTransactionCommand,
    ExecuteStatementCommand,
    CommitTransactionCommand,
  ]);
  for (const command of commands.filter((value) => value instanceof ExecuteStatementCommand)) {
    assert.equal(command.input.resourceArn, "cluster-arn");
    assert.equal(command.input.secretArn, "secret-arn");
    assert.equal(command.input.database, "example_api");
  }
  const first = commands[0] as ExecuteStatementCommand;
  assert.match(
    first.input.sql ?? "",
    /decode\(:1, 'hex'\).*:2::timestamptz.*:3::numeric.*:4::uuid.*:5::timestamptz.*:6::numeric/s,
  );
  assert.deepEqual(first.input.parameters, [
    { name: "1", value: { stringValue: "0405" }, typeHint: undefined },
    {
      name: "2",
      value: { stringValue: "2026-12-01T12:30:00.000Z" },
      typeHint: undefined,
    },
    { name: "3", value: { stringValue: "12" }, typeHint: undefined },
    { name: "4", value: { stringValue: auditId }, typeHint: undefined },
    { name: "5", value: { isNull: true }, typeHint: undefined },
    { name: "6", value: { isNull: true }, typeHint: undefined },
  ]);
  const transactional = commands[2] as ExecuteStatementCommand;
  const committed = commands[3] as CommitTransactionCommand;
  assert.equal(transactional.input.transactionId, "transaction-1");
  assert.equal(committed.input.transactionId, "transaction-1");
});

test("a Data API statement failure rolls back the exact transaction and surfaces the error", async () => {
  const commands: object[] = [];
  const statementError = new Error("statement failed");
  const client = {
    async send(command: object) {
      commands.push(command);
      if (command instanceof BeginTransactionCommand) return { transactionId: "transaction-2" };
      if (command instanceof ExecuteStatementCommand) throw statementError;
      return {};
    },
  } as unknown as RDSDataClient;
  const database = createDatabase({
    driver: "aws-data-api",
    resourceArn: "cluster-arn",
    secretArn: "secret-arn",
    database: "example_api",
  }, client);

  await assert.rejects(database.begin(async (transaction) => {
    await transaction`SELECT ${"fail"} AS value`;
  }), (error) => (error as Error & { cause?: unknown }).cause === statementError);
  assert.deepEqual(commands.map((command) => command.constructor), [
    BeginTransactionCommand,
    ExecuteStatementCommand,
    RollbackTransactionCommand,
  ]);
  assert.equal(
    (commands[1] as ExecuteStatementCommand).input.transactionId,
    "transaction-2",
  );
  assert.equal(
    (commands[2] as RollbackTransactionCommand).input.transactionId,
    "transaction-2",
  );
});

test("a Data API result-size failure is surfaced without a partial result", async () => {
  const resultError = new Error("Data API response exceeded 1 MiB");
  const client = {
    async send(command: object) {
      if (command instanceof ExecuteStatementCommand) throw resultError;
      return {};
    },
  } as unknown as RDSDataClient;
  const database = createDatabase({
    driver: "aws-data-api",
    resourceArn: "cluster-arn",
    secretArn: "secret-arn",
    database: "example_api",
  }, client);

  await assert.rejects(
    database`SELECT ${"large"} AS value`,
    (error) => (error as Error & { cause?: unknown }).cause === resultError,
  );
});

test("Data API migrations send one statement at a time in one transaction", async () => {
  const commands: object[] = [];
  const client = {
    async send(command: object) {
      commands.push(command);
      return command instanceof BeginTransactionCommand ? { transactionId: "migration-1" } : {};
    },
  } as unknown as RDSDataClient;
  const directory = await mkdtemp(join(tmpdir(), "hypershell-data-api-migration-"));
  const path = join(directory, "migration.sql");
  await writeFile(path, `
    CREATE TABLE example (value text DEFAULT ';');
    /* statement boundary */
    INSERT INTO example (value) VALUES ('one;two');
  `);
  const database = createDatabase({
    driver: "aws-data-api",
    resourceArn: "cluster-arn",
    secretArn: "secret-arn",
    database: "example_api",
  }, client);
  try {
    await database.file(path);
  } finally {
    await database.end();
    await rm(directory, { recursive: true });
  }

  assert.deepEqual(commands.map((command) => command.constructor), [
    BeginTransactionCommand,
    ExecuteStatementCommand,
    ExecuteStatementCommand,
    CommitTransactionCommand,
  ]);
  assert.deepEqual(commands.slice(1, 3).map((command) =>
    (command as ExecuteStatementCommand).input.sql
  ), [
    "CREATE TABLE example (value text DEFAULT ';')",
    "/* statement boundary */\n    INSERT INTO example (value) VALUES ('one;two')",
  ]);
  for (const command of commands.slice(1, 3)) {
    assert.equal((command as ExecuteStatementCommand).input.transactionId, "migration-1");
  }
  assert.equal(
    (commands[3] as CommitTransactionCommand).input.transactionId,
    "migration-1",
  );
});

function databaseResuming(): Error {
  const error = new Error("The Aurora DB instance is resuming after being auto-paused.");
  error.name = "DatabaseResumingException";
  return error;
}

test("Data API calls retry a resuming database with bounded backoff, then succeed", async () => {
  let attempts = 0;
  const waits: number[] = [];
  const client = {
    async send(command: object) {
      if (command instanceof ExecuteStatementCommand) {
        attempts += 1;
        if (attempts <= 3) throw databaseResuming();
        return { columnMetadata: [{ name: "ready", typeName: "bool" }], records: [[{ booleanValue: true }]] };
      }
      return {};
    },
  } as unknown as RDSDataClient;
  const database = createDatabase(
    { driver: "aws-data-api", resourceArn: "cluster-arn", secretArn: "secret-arn", database: "hypershell" },
    client,
    { resumeRetryDelaysMs: [10, 20, 40, 80], sleep: async (milliseconds) => { waits.push(milliseconds); } },
  );

  assert.deepEqual(await database`SELECT true AS ready`, [{ ready: true }]);
  assert.equal(attempts, 4);
  assert.deepEqual(waits, [10, 20, 40]);
});

test("Data API calls stop retrying a resuming database after the bound and report it", async () => {
  let attempts = 0;
  const waits: number[] = [];
  const client = {
    async send() {
      attempts += 1;
      throw databaseResuming();
    },
  } as unknown as RDSDataClient;
  const database = createDatabase(
    { driver: "aws-data-api", resourceArn: "cluster-arn", secretArn: "secret-arn", database: "hypershell" },
    client,
    { resumeRetryDelaysMs: [10, 20], sleep: async (milliseconds) => { waits.push(milliseconds); } },
  );

  await assert.rejects(database`SELECT 1`, (error) => isDatabaseResuming(error));
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [10, 20]);
});

test("Data API calls never retry other errors", async () => {
  let attempts = 0;
  const client = {
    async send() {
      attempts += 1;
      const error = new Error("denied");
      error.name = "AccessDeniedException";
      throw error;
    },
  } as unknown as RDSDataClient;
  const database = createDatabase(
    { driver: "aws-data-api", resourceArn: "cluster-arn", secretArn: "secret-arn", database: "hypershell" },
    client,
    { resumeRetryDelaysMs: [10, 20], sleep: async () => { throw new Error("must not wait"); } },
  );

  await assert.rejects(database`SELECT 1`, (error) => !isDatabaseResuming(error));
  assert.equal(attempts, 1);
});

test("the default resume retry budget covers a deep-sleep resume", () => {
  const total = DEFAULT_RESUME_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0);
  assert.ok(total >= 30_000, `resume retries wait ${total} ms`);
  assert.ok(total <= 45_000, `resume retries wait ${total} ms`);
});
