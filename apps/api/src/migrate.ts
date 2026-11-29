import { migrateDatabase } from "./api.ts";
import { readMigrationConfig } from "./config.ts";

const { databaseUrl } = readMigrationConfig();

await migrateDatabase(databaseUrl);
