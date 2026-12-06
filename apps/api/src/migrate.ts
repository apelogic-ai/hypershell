import { migrateDatabase } from "./api.ts";
import { readMigrationConfig } from "./config.ts";

const { database } = readMigrationConfig();

await migrateDatabase(database);
