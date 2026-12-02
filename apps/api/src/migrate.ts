import { migrateDatabase } from "./api.ts";
import { readDatabaseDriver, readMigrationConfig } from "./config.ts";

const { databaseUrl } = readMigrationConfig();

await migrateDatabase(databaseUrl, readDatabaseDriver());
