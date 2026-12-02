import { readDatabaseConfiguration } from "../src/config.ts";
import { createDatabase } from "../src/database.ts";

const localDatabaseUrl = process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgres://postgres:postgres@127.0.0.1:5432/hypershell";

export const integrationDatabaseConfiguration = readDatabaseConfiguration({
  ...process.env,
  DATABASE_URL: localDatabaseUrl,
}, 1);

export const integrationDatabase = createDatabase(integrationDatabaseConfiguration);

export const integrationApiDatabase = {
  database: integrationDatabaseConfiguration,
};
