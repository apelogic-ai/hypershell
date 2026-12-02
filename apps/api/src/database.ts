import { readFile } from "node:fs/promises";

import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { apiSchema } from "./schema.ts";

export interface DatabaseConfiguration {
  driver: string;
  url: string;
  maxConnections?: number;
}

export interface DatabaseSession {
  <T>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  json(value: unknown): SQL;
}

export interface Database extends DatabaseSession {
  begin<T>(operation: (transaction: DatabaseSession) => Promise<T>): Promise<T>;
  file(path: string): Promise<void>;
  end(): Promise<void>;
}

type Execute = (query: SQL) => Promise<unknown[]>;

const dateTypeIds = new Set([
  pg.types.builtins.DATE,
  pg.types.builtins.TIMESTAMP,
  pg.types.builtins.TIMESTAMPTZ,
]);

function resultRows(result: pg.QueryResult): unknown[] {
  for (const field of result.fields) {
    if (!dateTypeIds.has(field.dataTypeID)) continue;
    const parse = pg.types.getTypeParser(field.dataTypeID);
    for (const row of result.rows as Record<string, unknown>[]) {
      const value = row[field.name];
      if (typeof value === "string") row[field.name] = parse(value);
    }
  }
  return result.rows;
}

function session(execute: Execute): DatabaseSession {
  const query = async <T>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T> => {
    return await execute(sql(strings, ...values)) as T;
  };
  query.json = (value: unknown): SQL => sql`${JSON.stringify(value)}::jsonb`;
  return query;
}

export function createDatabase(configuration: DatabaseConfiguration): Database {
  if (configuration.driver !== "node-postgres") {
    throw new Error(`Database driver "${configuration.driver}" is not supported.`);
  }
  const pool = new pg.Pool({
    connectionString: configuration.url,
    max: configuration.maxConnections ?? 10,
  });
  const database = drizzle(pool, { schema: apiSchema });
  const connection = session(async (query) => resultRows(await database.execute(query)));
  return Object.assign(connection, {
    begin<T>(operation: (transaction: DatabaseSession) => Promise<T>): Promise<T> {
      return database.transaction((transaction) => operation(
        session(async (query) => resultRows(await transaction.execute(query))),
      ));
    },
    async file(path: string): Promise<void> {
      await database.execute(sql.raw(await readFile(path, "utf8")));
    },
    end(): Promise<void> {
      return pool.end();
    },
  });
}
