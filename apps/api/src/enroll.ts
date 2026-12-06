import { issueEnrollmentToken } from "./api.ts";
import { readEnrollmentConfig } from "./config.ts";

const { database, tenantId, ttlSeconds } = readEnrollmentConfig();

const token = await issueEnrollmentToken(database, tenantId, ttlSeconds);
console.log(token);
