import { issueEnrollmentToken } from "./api.ts";
import { readEnrollmentConfig } from "./config.ts";

const { databaseUrl, tenantId, ttlSeconds } = readEnrollmentConfig();

const token = await issueEnrollmentToken(databaseUrl, tenantId, ttlSeconds);
console.log(token);
