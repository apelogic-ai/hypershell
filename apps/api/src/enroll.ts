import { issueEnrollmentToken } from "./api.ts";
import { readDatabaseDriver, readEnrollmentConfig } from "./config.ts";

const { databaseUrl, tenantId, ttlSeconds } = readEnrollmentConfig();

const token = await issueEnrollmentToken(databaseUrl, tenantId, ttlSeconds, readDatabaseDriver());
console.log(token);
