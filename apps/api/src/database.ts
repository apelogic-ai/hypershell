import { readFile } from "node:fs/promises";

import { RDSDataClient, type ColumnMetadata } from "@aws-sdk/client-rds-data";
import { sql, type SQL } from "drizzle-orm";
import { drizzle as dataApiDrizzle } from "drizzle-orm/aws-data-api/pg";
import { drizzle as nodePostgresDrizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { apiSchema } from "./schema.ts";

export interface NodePostgresDatabaseConfiguration {
  driver: "node-postgres";
  url: string;
  maxConnections?: number;
}

export interface DataApiDatabaseConfiguration {
  driver: "aws-data-api";
  resourceArn: string;
  secretArn: string;
  database: string;
}

export type DatabaseConfiguration =
  | NodePostgresDatabaseConfiguration
  | DataApiDatabaseConfiguration;

export interface DatabaseSession {
  <T>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  json(value: unknown): SQL;
  numeric(value: string | number | null): SQL;
  timestamptz(value: Date | string | null): SQL;
  uuid(value: string): SQL;
}

export interface Database extends DatabaseSession {
  begin<T>(operation: (transaction: DatabaseSession) => Promise<T>): Promise<T>;
  file(path: string): Promise<void>;
  end(): Promise<void>;
}

type Execute = (query: SQL) => Promise<unknown[]>;

export interface DataApiRetryOptions {
  resumeRetryDelaysMs?: readonly number[];
  sleep?: (milliseconds: number) => Promise<void>;
}

// An auto-paused Aurora Serverless v2 instance typically resumes in about 15 seconds, and in 30 seconds
// or longer after a deep sleep; the Data API answers DatabaseResumingException until then.
export const DEFAULT_RESUME_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 8_000, 8_000, 8_000];

export function isDatabaseResuming(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Error && depth < 8; depth += 1) {
    if (current.name === "DatabaseResumingException") return true;
    current = current.cause;
  }
  return false;
}

// Every Data API call goes through this client, so one wrapper covers startup, requests and transactions.
function retryWhileResuming(client: RDSDataClient, options: DataApiRetryOptions): RDSDataClient {
  const delays = options.resumeRetryDelaysMs ?? DEFAULT_RESUME_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? ((milliseconds: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const send = client.send.bind(client) as (...args: unknown[]) => Promise<unknown>;
  const retryingSend = async (...args: unknown[]): Promise<unknown> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await send(...args);
      } catch (error) {
        if (!isDatabaseResuming(error) || attempt >= delays.length) throw error;
        await sleep(delays[attempt]!);
      }
    }
  };
  return new Proxy(client, {
    get(target, property, receiver) {
      return property === "send" ? retryingSend : Reflect.get(target, property, receiver);
    },
  });
}

const dateTypeIds = new Set([
  pg.types.builtins.DATE,
  pg.types.builtins.TIMESTAMP,
  pg.types.builtins.TIMESTAMPTZ,
]);

function dataApiDate(value: string): Date {
  const isoValue = value.replace(" ", "T");
  const hasTimeZone = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/u.test(isoValue);
  return new Date(hasTimeZone ? isoValue : `${isoValue}Z`);
}

function nodePostgresRows(result: pg.QueryResult, dataApiTimestamps = false): unknown[] {
  for (const field of result.fields) {
    if (!dateTypeIds.has(field.dataTypeID)) continue;
    const parse = pg.types.getTypeParser(field.dataTypeID);
    for (const row of result.rows as Record<string, unknown>[]) {
      const value = row[field.name];
      if (typeof value === "string") {
        const source = dataApiTimestamps && field.dataTypeID === pg.types.builtins.TIMESTAMPTZ
          ? new Date(value).toISOString().slice(0, -1)
          : value;
        row[field.name] = dataApiTimestamps ? dataApiDate(source) : parse(source);
      }
    }
  }
  return result.rows;
}

function dataApiRows(result: {
  columnMetadata?: ColumnMetadata[];
  rows: Record<string, unknown>[];
}): unknown[] {
  const metadata = new Map(
    (result.columnMetadata ?? []).flatMap((column) =>
      column.name === undefined ? [] : [[column.name, column.typeName?.toLowerCase()]]
    ),
  );
  for (const row of result.rows) {
    for (const [name, value] of Object.entries(row)) {
      const type = metadata.get(name);
      if (typeof value === "string" && (type === "json" || type === "jsonb")) {
        row[name] = JSON.parse(value) as unknown;
      } else if (
        typeof value === "string" &&
        (type === "date" || type === "timestamp" || type === "timestamptz")
      ) {
        row[name] = dataApiDate(value);
      } else if (typeof value === "number" && (type === "int8" || type === "bigint")) {
        row[name] = String(value);
      } else if (value instanceof Uint8Array && !Buffer.isBuffer(value)) {
        row[name] = Buffer.from(value);
      }
    }
  }
  return result.rows;
}

function parameter(value: unknown): unknown {
  if (Buffer.isBuffer(value)) return sql`decode(${value.toString("hex")}, 'hex')`;
  if (value instanceof Date) return sql`${value.toISOString()}::timestamptz`;
  return value;
}

function session(execute: Execute): DatabaseSession {
  const query = async <T>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T> => {
    return await execute(sql(strings, ...values.map(parameter))) as T;
  };
  query.json = (value: unknown): SQL => sql`${JSON.stringify(value)}::jsonb`;
  query.numeric = (value: string | number | null): SQL =>
    sql`${value === null ? null : String(value)}::numeric`;
  query.timestamptz = (value: Date | string | null): SQL =>
    sql`${value instanceof Date ? value.toISOString() : value}::timestamptz`;
  query.uuid = (value: string): SQL => sql`${value}::uuid`;
  return query;
}

function leadingSql(statement: string): string {
  let index = 0;
  while (index < statement.length) {
    while (/\s/u.test(statement[index] ?? "")) index += 1;
    if (statement.startsWith("--", index)) {
      const newline = statement.indexOf("\n", index + 2);
      index = newline === -1 ? statement.length : newline + 1;
      continue;
    }
    if (statement.startsWith("/*", index)) {
      let depth = 1;
      index += 2;
      while (index < statement.length && depth > 0) {
        if (statement.startsWith("/*", index)) {
          depth += 1;
          index += 2;
        } else if (statement.startsWith("*/", index)) {
          depth -= 1;
          index += 2;
        } else {
          index += 1;
        }
      }
      continue;
    }
    break;
  }
  return statement.slice(index);
}

// Test-only compatibility mode: make PostgreSQL see the same text-bound values as the Data API.
function textBoundParameters(statement: string): string {
  return statement.replace(
    /\$([1-9]\d*)\b(?!::text\b)/gu,
    (_placeholder, index: string) => `$${index}::text`,
  );
}

function bindNodePostgresTextParameters<T extends pg.ClientBase | pg.Pool>(target: T): void {
  const query = target.query.bind(target) as (...arguments_: unknown[]) => unknown;
  target.query = ((...arguments_: unknown[]) => {
    const first = arguments_[0];
    const values = arguments_[1];
    if (
      typeof first === "string" &&
      Array.isArray(values) &&
      values.length > 0
    ) {
      arguments_[0] = textBoundParameters(first);
    } else if (
      typeof first === "object" &&
      first !== null &&
      "text" in first &&
      typeof first.text === "string" &&
      Array.isArray(values) &&
      values.length > 0
    ) {
      arguments_[0] = {
        ...first,
        text: textBoundParameters(first.text),
      };
    }
    return query(...arguments_);
  }) as typeof target.query;
}

export function assertTransactionalStatement(statement: string): void {
  const value = leadingSql(statement);
  const disallowed = [
    /^(?:begin|commit|end|rollback|savepoint|release)\b/iu,
    /^(?:vacuum|checkpoint|alter\s+system)\b/iu,
    /^(?:create|drop)\s+(?:database|tablespace)\b/iu,
    /^(?:create|drop|reindex)\s+(?:unique\s+)?index\s+concurrently\b/iu,
    /^refresh\s+materialized\s+view\s+concurrently\b/iu,
    /^prepare\s+transaction\b/iu,
  ];
  if (disallowed.some((pattern) => pattern.test(value))) {
    throw new Error("The SQL statement cannot run in the migration transaction.");
  }
}

export function splitSqlStatements(source: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let singleQuoted = false;
  let escapedString = false;
  let doubleQuoted = false;
  let lineComment = false;
  let blockCommentDepth = 0;
  let dollarQuote: string | undefined;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    const next = source[index + 1];
    if (lineComment) {
      if (character === "\n") lineComment = false;
      continue;
    }
    if (blockCommentDepth > 0) {
      if (character === "/" && next === "*") {
        blockCommentDepth += 1;
        index += 1;
      } else if (character === "*" && next === "/") {
        blockCommentDepth -= 1;
        index += 1;
      }
      continue;
    }
    if (dollarQuote !== undefined) {
      if (source.startsWith(dollarQuote, index)) {
        index += dollarQuote.length - 1;
        dollarQuote = undefined;
      }
      continue;
    }
    if (singleQuoted) {
      if (character === "'" && next === "'") {
        index += 1;
      } else if (escapedString && character === "\\") {
        index += 1;
      } else if (character === "'") {
        singleQuoted = false;
        escapedString = false;
      }
      continue;
    }
    if (doubleQuoted) {
      if (character === '"' && next === '"') {
        index += 1;
      } else if (character === '"') {
        doubleQuoted = false;
      }
      continue;
    }
    if (character === "-" && next === "-") {
      lineComment = true;
      index += 1;
    } else if (character === "/" && next === "*") {
      blockCommentDepth = 1;
      index += 1;
    } else if (character === "'") {
      singleQuoted = true;
      const prefix = source.slice(Math.max(0, index - 2), index).toLowerCase();
      const beforePrefix = source[index - (prefix === "u&" ? 3 : 2)];
      escapedString = (
        source[index - 1]?.toLowerCase() === "e" || prefix === "u&"
      ) && (beforePrefix === undefined || !/[A-Za-z0-9_$]/u.test(beforePrefix));
    } else if (character === '"') {
      doubleQuoted = true;
    } else if (character === "$") {
      const match = source.slice(index).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/u);
      if (
        match !== null &&
        (index === 0 || !/[A-Za-z0-9_$]/u.test(source[index - 1]!))
      ) {
        dollarQuote = match[0];
        index += dollarQuote.length - 1;
      }
    } else if (character === ";") {
      const statement = source.slice(start, index).trim();
      if (statement.length > 0) statements.push(statement);
      start = index + 1;
    }
  }
  if (singleQuoted || doubleQuoted || blockCommentDepth > 0 || dollarQuote !== undefined) {
    throw new Error("The migration SQL contains an unterminated quote or comment.");
  }
  const statement = source.slice(start).trim();
  if (statement.length > 0) statements.push(statement);
  return statements;
}

export function createDatabase(
  configuration: DatabaseConfiguration,
  dataApiClient?: RDSDataClient,
  dataApiRetry: DataApiRetryOptions = {},
): Database {
  if (configuration.driver === "node-postgres") {
    const textParameters = process.env.TEST_NODE_POSTGRES_TEXT_PARAMETERS === "true";
    const pool = new pg.Pool({
      connectionString: configuration.url,
      max: configuration.maxConnections ?? 10,
      onConnect: textParameters ? bindNodePostgresTextParameters : undefined,
    });
    if (textParameters) bindNodePostgresTextParameters(pool);
    const database = nodePostgresDrizzle(pool, { schema: apiSchema });
    const connection = session(async (query) =>
      nodePostgresRows(await database.execute(query), textParameters)
    );
    return Object.assign(connection, {
      begin<T>(operation: (transaction: DatabaseSession) => Promise<T>): Promise<T> {
        return database.transaction((transaction) => operation(
          session(async (query) =>
            nodePostgresRows(await transaction.execute(query), textParameters)
          ),
        ));
      },
      async file(path: string): Promise<void> {
        const statements = splitSqlStatements(await readFile(path, "utf8"));
        statements.forEach(assertTransactionalStatement);
        await database.transaction(async (transaction) => {
          for (const statement of statements) await transaction.execute(sql.raw(statement));
        });
      },
      end(): Promise<void> {
        return pool.end();
      },
    });
  }
  if (configuration.driver === "aws-data-api") {
    const database = dataApiDrizzle({
      client: retryWhileResuming(dataApiClient ?? new RDSDataClient({}), dataApiRetry),
      resourceArn: configuration.resourceArn,
      secretArn: configuration.secretArn,
      database: configuration.database,
      schema: apiSchema,
    });
    const connection = session(async (query) => dataApiRows(await database.execute(query)));
    return Object.assign(connection, {
      begin<T>(operation: (transaction: DatabaseSession) => Promise<T>): Promise<T> {
        return database.transaction((transaction) => operation(
          session(async (query) => dataApiRows(await transaction.execute(query))),
        ));
      },
      async file(path: string): Promise<void> {
        const statements = splitSqlStatements(await readFile(path, "utf8"));
        statements.forEach(assertTransactionalStatement);
        await database.transaction(async (transaction) => {
          for (const statement of statements) await transaction.execute(sql.raw(statement));
        });
      },
      async end(): Promise<void> {},
    });
  }
  const unsupported = configuration as { driver: string };
  throw new Error(`Database driver "${unsupported.driver}" is not supported.`);
}
