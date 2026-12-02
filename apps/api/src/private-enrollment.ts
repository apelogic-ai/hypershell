import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";

import {
  GetSecretValueCommand,
  PutSecretValueCommand,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";

import { migrateDatabase } from "./api.ts";
import { readDatabaseDriver, type DatabaseDriver } from "./config.ts";
import { createDatabase } from "./database.ts";
import { resolveDatabaseUrl } from "./runtime-secrets.ts";

type Environment = Readonly<Record<string, string | undefined>>;

export interface EnrollmentRecord {
  tokenId: string;
  tenantId: string;
  secretDigest: Buffer;
  expiresAt: Date;
}

export type StoreEnrollment = (
  record: EnrollmentRecord,
  publish: () => Promise<void>,
) => Promise<void>;

interface PrivateEnrollmentConfig {
  credentialSecretArn: string;
  tenantId: string;
  ttlSeconds: number;
}

interface PrivateEnrollmentDependencies {
  randomSecret: () => string;
  now: () => Date;
  storeEnrollment: StoreEnrollment;
  writeSecret: (secretArn: string, value: string) => Promise<void>;
}

type SecretsManagerCommand = GetSecretValueCommand | PutSecretValueCommand;

interface SecretsManagerClientLike {
  send(command: SecretsManagerCommand): Promise<unknown>;
}

export interface PrivateEnrollmentEnvironmentDependencies {
  createSecretsManagerClient: () => SecretsManagerClientLike;
  migrateDatabase: (databaseUrl: string, databaseDriver?: DatabaseDriver) => Promise<void>;
  createEnrollmentStore: (
    databaseUrl: string,
    databaseDriver?: DatabaseDriver,
  ) => StoreEnrollment;
  randomSecret: () => string;
  now: () => Date;
}

export interface PrivateEnrollmentResult {
  success: true;
}

export class PrivateEnrollmentAlreadyProvisionedError extends Error {
  constructor() {
    super("Private enrollment was already provisioned.");
    this.name = "PrivateEnrollmentAlreadyProvisionedError";
  }
}

function required(environment: Environment, name: string): string {
  const value = environment[name];
  if (value === undefined || value.length === 0) throw new Error(`${name} is required.`);
  return value;
}

function positiveInteger(environment: Environment, name: string): number {
  const value = Number(required(environment, name));
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return value;
}

export async function provisionPrivateEnrollment(
  config: PrivateEnrollmentConfig,
  dependencies: PrivateEnrollmentDependencies,
): Promise<PrivateEnrollmentResult> {
  const tokenId = `enr_${createHash("sha256").update(config.credentialSecretArn).digest("hex")}`;
  const secret = dependencies.randomSecret();
  const value = `${tokenId}.${secret}`;
  const record: EnrollmentRecord = {
    tokenId,
    tenantId: config.tenantId,
    secretDigest: createHash("sha256").update(secret, "utf8").digest(),
    expiresAt: new Date(dependencies.now().getTime() + config.ttlSeconds * 1000),
  };
  await dependencies.storeEnrollment(record, () =>
    dependencies.writeSecret(config.credentialSecretArn, value)
  );
  return { success: true };
}

export function databaseEnrollmentStore(
  databaseUrl: string,
  databaseDriver: DatabaseDriver = "node-postgres",
): StoreEnrollment {
  return async (record, publish) => {
    const database = createDatabase({ driver: databaseDriver, url: databaseUrl, maxConnections: 1 });
    try {
      await database.begin(async (transaction) => {
        const inserted = await transaction<{ token_id: string }[]>`
          INSERT INTO enrollment_tokens (token_id, tenant_id, secret_digest, expires_at)
          VALUES (${record.tokenId}, ${record.tenantId}, ${record.secretDigest}, ${record.expiresAt})
          ON CONFLICT (token_id) DO NOTHING
          RETURNING token_id
        `;
        if (inserted.length === 0) throw new PrivateEnrollmentAlreadyProvisionedError();
        await publish();
      });
    } finally {
      await database.end();
    }
  };
}

const productionEnvironmentDependencies: PrivateEnrollmentEnvironmentDependencies = {
  createSecretsManagerClient: () => {
    const client = new SecretsManagerClient({});
    return {
      send: (command) => command instanceof GetSecretValueCommand
        ? client.send(command)
        : client.send(command),
    };
  },
  migrateDatabase,
  createEnrollmentStore: databaseEnrollmentStore,
  randomSecret: () => randomBytes(32).toString("base64url"),
  now: () => new Date(),
};

export async function provisionPrivateEnrollmentFromEnvironment(
  environment: Environment = process.env,
  dependencies: PrivateEnrollmentEnvironmentDependencies = productionEnvironmentDependencies,
): Promise<PrivateEnrollmentResult> {
  const client = dependencies.createSecretsManagerClient();
  const readSecret = async (secretArn: string): Promise<string | undefined> => {
    const response = await client.send(new GetSecretValueCommand({ SecretId: secretArn })) as {
      SecretString?: string;
      SecretBinary?: Uint8Array;
    };
    if (response.SecretString !== undefined) return response.SecretString;
    return response.SecretBinary === undefined
      ? undefined
      : Buffer.from(response.SecretBinary).toString("utf8");
  };
  const databaseUrl = await resolveDatabaseUrl(environment, readSecret);
  const databaseDriver = readDatabaseDriver(environment);
  await dependencies.migrateDatabase(databaseUrl, databaseDriver);
  const config = {
    credentialSecretArn: required(environment, "GOVERNOR_CREDENTIAL_SECRET_ARN"),
    tenantId: required(environment, "ENROLLMENT_TENANT_ID"),
    ttlSeconds: positiveInteger(environment, "ENROLLMENT_TOKEN_TTL_SECONDS"),
  };
  return provisionPrivateEnrollment(config, {
    randomSecret: dependencies.randomSecret,
    now: dependencies.now,
    storeEnrollment: dependencies.createEnrollmentStore(databaseUrl, databaseDriver),
    writeSecret: async (secretArn, value) => {
      await client.send(new PutSecretValueCommand({ SecretId: secretArn, SecretString: value }));
    },
  });
}

export function createPrivateEnrollmentServer(
  provision: () => Promise<PrivateEnrollmentResult>,
): Server {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/health") {
      response.statusCode = 204;
      response.end();
      return;
    }
    if (request.method !== "POST" || request.url !== "/events") {
      response.statusCode = 404;
      response.end();
      return;
    }
    request.resume();
    try {
      const result = await provision();
      response.statusCode = 200;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(result));
    } catch (error) {
      response.statusCode = error instanceof PrivateEnrollmentAlreadyProvisionedError ? 409 : 500;
      response.end();
    }
  });
}
