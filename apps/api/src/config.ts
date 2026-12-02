import type { DatabaseConfiguration } from "./database.ts";

type Environment = Readonly<Record<string, string | undefined>>;

export type DatabaseDriver = DatabaseConfiguration["driver"];

export interface ServerConfig {
  database: DatabaseConfiguration;
  leaseDurationSeconds: number;
  port: number;
  publicOrigin?: string;
  authoritySigningPrivateKeyFile: string;
  authoritySigningKeyId: string;
  authorityFreshnessValidForSeconds: number;
  authorityAdmissionBearerDigest: Buffer;
  githubOidcIssuer: string;
  githubOidcAudience: string;
  runTokenSigningPrivateKeyFile: string;
  runTokenSigningKeyId: string;
  runTokenAudience: string;
  runTokenValidForSeconds: number;
  portalClients: readonly PortalClientConfig[];
  portalTokenAudience: string;
  portalTokenValidForSeconds: number;
}

function publicOrigin(environment: Environment): string | undefined {
  const value = environment.PUBLIC_ORIGIN;
  if (value === undefined) return undefined;
  try {
    const parsed = new URL(value);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      value !== parsed.origin
    ) {
      throw new Error();
    }
    return parsed.origin;
  } catch {
    throw new Error(
      "PUBLIC_ORIGIN must be an HTTP or HTTPS origin without credentials, path, query, or fragment.",
    );
  }
}

export interface PortalClientConfig {
  tenantId: string;
  clientId: string;
  secretDigest: Buffer;
}

export interface EnrollmentConfig {
  database: DatabaseConfiguration;
  tenantId: string;
  ttlSeconds: number;
}

export interface MigrationConfig {
  database: DatabaseConfiguration;
}

function requiredValue(environment: Environment, name: string): string {
  const value = environment[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is required.`);
  }
  return value;
}

export function readDatabaseDriver(environment: Environment = process.env): DatabaseDriver {
  const driver = environment.DATABASE_DRIVER ?? "node-postgres";
  if (driver !== "node-postgres" && driver !== "aws-data-api") {
    throw new Error("DATABASE_DRIVER must name a supported database driver.");
  }
  return driver;
}

export function readDatabaseConfiguration(
  environment: Environment = process.env,
  maxConnections?: number,
): DatabaseConfiguration {
  const driver = readDatabaseDriver(environment);
  if (driver === "aws-data-api") {
    return {
      driver,
      resourceArn: requiredValue(environment, "DATABASE_RESOURCE_ARN"),
      secretArn: requiredValue(environment, "DATABASE_SECRET_ARN"),
      database: requiredValue(environment, "DATABASE_NAME"),
    };
  }
  return {
    driver,
    url: requiredValue(environment, "DATABASE_URL"),
    ...(maxConnections === undefined ? {} : { maxConnections }),
  };
}

function integer(
  environment: Environment,
  name: string,
  options: { defaultValue?: number; minimum: number; maximum?: number },
): number {
  const source = environment[name];
  if (source === undefined && options.defaultValue !== undefined) {
    return options.defaultValue;
  }
  const value = Number(requiredValue(environment, name));
  if (
    !Number.isInteger(value) ||
    value < options.minimum ||
    (options.maximum !== undefined && value > options.maximum)
  ) {
    const range = options.maximum === undefined
      ? `an integer of at least ${options.minimum}`
      : `an integer from ${options.minimum} through ${options.maximum}`;
    throw new Error(`${name} must be ${range}.`);
  }
  return value;
}

function portalClients(environment: Environment): readonly PortalClientConfig[] {
  let value: unknown;
  try {
    value = JSON.parse(requiredValue(environment, "PORTAL_SERVICE_CLIENTS_JSON"));
  } catch (error) {
    if (error instanceof Error && error.message === "PORTAL_SERVICE_CLIENTS_JSON is required.") {
      throw error;
    }
    throw new Error("PORTAL_SERVICE_CLIENTS_JSON must be a JSON array.");
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("PORTAL_SERVICE_CLIENTS_JSON must be a JSON array with at least one client.");
  }
  const clients = value.map((item) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Each portal client must be an object.");
    }
    const input = item as Record<string, unknown>;
    const tenantId = input.tenantId;
    const clientId = input.clientId;
    const secretSha256 = input.secretSha256;
    if (
      typeof tenantId !== "string" || tenantId.length === 0 ||
      typeof clientId !== "string" || clientId.length === 0 ||
      typeof secretSha256 !== "string" || !/^[0-9a-f]{64}$/.test(secretSha256)
    ) {
      throw new Error("Each portal client must contain a tenantId, clientId, and lowercase SHA-256 digest.");
    }
    return { tenantId, clientId, secretDigest: Buffer.from(secretSha256, "hex") };
  });
  if (new Set(clients.map((client) => client.clientId)).size !== clients.length) {
    throw new Error("Portal clientId values must be unique.");
  }
  return clients;
}

export function readServerConfig(environment: Environment = process.env): ServerConfig {
  const digest = requiredValue(environment, "AUTHORITY_ADMISSION_BEARER_SHA256");
  if (!/^[0-9a-fA-F]{64}$/.test(digest)) {
    throw new Error(
      "AUTHORITY_ADMISSION_BEARER_SHA256 must be a 64-character hexadecimal SHA-256 digest.",
    );
  }
  const runTokenAudience = requiredValue(environment, "RUN_TOKEN_AUDIENCE");
  const portalTokenAudience = requiredValue(environment, "PORTAL_TOKEN_AUDIENCE");
  if (portalTokenAudience === runTokenAudience) {
    throw new Error("PORTAL_TOKEN_AUDIENCE must differ from RUN_TOKEN_AUDIENCE.");
  }
  const configuredPublicOrigin = publicOrigin(environment);
  return {
    database: readDatabaseConfiguration(environment, 10),
    leaseDurationSeconds: integer(environment, "GOVERNOR_LEASE_DURATION_SECONDS", {
      minimum: 1,
    }),
    port: integer(environment, "PORT", { defaultValue: 3000, minimum: 0, maximum: 65535 }),
    ...(configuredPublicOrigin === undefined ? {} : { publicOrigin: configuredPublicOrigin }),
    authoritySigningPrivateKeyFile: requiredValue(
      environment,
      "AUTHORITY_SIGNING_PRIVATE_KEY_FILE",
    ),
    authoritySigningKeyId: requiredValue(environment, "AUTHORITY_SIGNING_KEY_ID"),
    authorityFreshnessValidForSeconds: integer(
      environment,
      "AUTHORITY_FRESHNESS_VALID_FOR_SECONDS",
      { minimum: 1 },
    ),
    authorityAdmissionBearerDigest: Buffer.from(digest, "hex"),
    githubOidcIssuer: requiredValue(environment, "GITHUB_OIDC_ISSUER"),
    githubOidcAudience: requiredValue(environment, "GITHUB_OIDC_AUDIENCE"),
    runTokenSigningPrivateKeyFile: requiredValue(
      environment,
      "RUN_TOKEN_SIGNING_PRIVATE_KEY_FILE",
    ),
    runTokenSigningKeyId: requiredValue(environment, "RUN_TOKEN_SIGNING_KEY_ID"),
    runTokenAudience,
    runTokenValidForSeconds: integer(environment, "RUN_TOKEN_VALID_FOR_SECONDS", { minimum: 1 }),
    portalClients: portalClients(environment),
    portalTokenAudience,
    portalTokenValidForSeconds: integer(environment, "PORTAL_TOKEN_VALID_FOR_SECONDS", {
      minimum: 1,
    }),
  };
}

export function readEnrollmentConfig(environment: Environment = process.env): EnrollmentConfig {
  return {
    database: readDatabaseConfiguration(environment, 1),
    tenantId: requiredValue(environment, "ENROLLMENT_TENANT_ID"),
    ttlSeconds: integer(environment, "ENROLLMENT_TOKEN_TTL_SECONDS", { minimum: 1 }),
  };
}

export function readMigrationConfig(environment: Environment = process.env): MigrationConfig {
  return { database: readDatabaseConfiguration(environment, 1) };
}
