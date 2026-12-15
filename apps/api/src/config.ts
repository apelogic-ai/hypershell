import type { DatabaseConfiguration } from "./database.ts";
import type { CiIdentityProfile } from "./ci-identity.ts";
import { ALLOWED_PROVIDER_ALGORITHMS, type IdentityProvider } from "./identity.ts";
import { defaultCiIdentityProfile } from "./systems/registry.ts";
import { readModelGateways, type ModelGateway } from "./inference-route.ts";

type Environment = Readonly<Record<string, string | undefined>>;

export type DatabaseDriver = DatabaseConfiguration["driver"];

export interface ServerConfig {
  database: DatabaseConfiguration;
  leaseDurationSeconds: number;
  port: number;
  publicOrigin?: string;
  delegatedAuthorizationHmacKeyFile?: string;
  authoritySigningPrivateKeyFile: string;
  authoritySigningKeyId: string;
  authorityOverlapKeys?: Readonly<Record<string, unknown>>;
  authorityFreshnessValidForSeconds: number;
  testRunValidForSeconds: number;
  authorityAdmissionBearerDigest: Buffer;
  ciIdentity?: CiIdentityProfile;
  runTokenSigningPrivateKeyFile: string;
  runTokenSigningKeyId: string;
  runTokenAudience: string;
  runTokenValidForSeconds: number;
  portalClients: readonly PortalClientConfig[];
  portalTokenAudience: string;
  portalTokenValidForSeconds: number;
  trustedIdentityProviders: readonly IdentityProvider[];
  userTokenValidForSeconds: number;
  enrollmentTokenValidForSeconds: number;
  modelGateways: readonly ModelGateway[];
}

function httpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && parsed.username === "" && parsed.password === "";
  } catch {
    return false;
  }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function stringRecord(value: unknown): value is Record<string, string> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.values(value).every(nonEmptyString);
}

// Reads TRUSTED_IDENTITY_PROVIDERS_JSON: the identity providers each tenant trusts for
// end-user sign-in. Absent means no end-user sign-in is configured.
export function readTrustedIdentityProviders(source: string | undefined): IdentityProvider[] {
  if (source === undefined) return [];
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw new Error("TRUSTED_IDENTITY_PROVIDERS_JSON must be a JSON array.");
  }
  if (!Array.isArray(value)) throw new Error("TRUSTED_IDENTITY_PROVIDERS_JSON must be a JSON array.");
  const providers = value.map((item): IdentityProvider => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Each trusted identity provider must be an object.");
    }
    const input = item as Record<string, unknown>;
    if (!nonEmptyString(input.tenantId) || !nonEmptyString(input.providerId)) {
      throw new Error("Each trusted identity provider must name its tenantId and providerId.");
    }
    if (!httpsUrl(input.issuer)) {
      throw new Error("Each trusted identity provider issuer must be an HTTPS URL.");
    }
    if (!Array.isArray(input.audiences) || input.audiences.length === 0 ||
      !input.audiences.every(nonEmptyString)) {
      throw new Error("Each trusted identity provider must list at least one audience in audiences.");
    }
    if (input.jwksUri !== undefined && !httpsUrl(input.jwksUri)) {
      throw new Error("A trusted identity provider jwksUri must be an HTTPS URL.");
    }
    if (!Array.isArray(input.algorithms) || input.algorithms.length === 0 ||
      !input.algorithms.every((algorithm) =>
        typeof algorithm === "string" && ALLOWED_PROVIDER_ALGORITHMS.has(algorithm)
      )) {
      throw new Error(
        "Each trusted identity provider must list asymmetric signature algorithms in algorithms.",
      );
    }
    const claims = input.claims ?? {};
    if (!stringRecord(claims)) {
      throw new Error("A trusted identity provider claims mapping must contain claim names.");
    }
    const requiredClaims = input.requiredClaims ?? {};
    if (!stringRecord(requiredClaims)) {
      throw new Error("A trusted identity provider requiredClaims must map claim names to strings.");
    }
    const emailVerification = input.emailVerification ?? "required";
    if (emailVerification !== "required" && emailVerification !== "not_required") {
      throw new Error("A trusted identity provider emailVerification must be required or not_required.");
    }
    const linkByEmail = input.linkByEmail ?? false;
    if (typeof linkByEmail !== "boolean") {
      throw new Error("A trusted identity provider linkByEmail must be true or false.");
    }
    return {
      tenantId: input.tenantId,
      providerId: input.providerId,
      issuer: input.issuer,
      audiences: input.audiences,
      ...(input.jwksUri === undefined ? {} : { jwksUri: input.jwksUri as string }),
      algorithms: input.algorithms as string[],
      claims: {
        subject: claims.subject ?? "sub",
        email: claims.email ?? "email",
        emailVerified: claims.emailVerified ?? "email_verified",
        name: claims.name ?? "name",
      },
      requiredClaims,
      emailVerification,
      linkByEmail,
    };
  });
  const bindings = new Set<string>();
  const providerIds = new Set<string>();
  for (const provider of providers) {
    for (const audience of provider.audiences) {
      const binding = `${provider.issuer}\u0000${audience}`;
      if (bindings.has(binding)) {
        throw new Error("Each trusted identity provider issuer and audience pair must map to one provider.");
      }
      bindings.add(binding);
    }
    const providerId = `${provider.tenantId}\u0000${provider.providerId}`;
    if (providerIds.has(providerId)) {
      throw new Error("Each trusted identity provider providerId must be unique within its tenant.");
    }
    providerIds.add(providerId);
  }
  return providers;
}

function publicOrigin(environment: Environment): string | undefined {
  const value = environment.PUBLIC_ORIGIN;
  if (value === undefined) return undefined;
  try {
    const parsed = new URL(value);
    if (
      parsed.protocol !== "https:" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      value !== parsed.origin
    ) {
      throw new Error();
    }
    return parsed.origin;
  } catch {
    throw new Error(
      "PUBLIC_ORIGIN must be an HTTPS origin without credentials, path, query, or fragment.",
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

const EMPTY_SECRET_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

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
    if (secretSha256 === EMPTY_SECRET_SHA256) {
      throw new Error("A portal client secretSha256 must not be the digest of an empty secret.");
    }
    return { tenantId, clientId, secretDigest: Buffer.from(secretSha256, "hex") };
  });
  if (new Set(clients.map((client) => client.clientId)).size !== clients.length) {
    throw new Error("Portal clientId values must be unique.");
  }
  return clients;
}

// Entries are checked as Ed25519 public keys when the API loads its signing key.
const CI_IDENTITY_SETTINGS = [
  "CI_OIDC_JWKS_URI",
  "CI_OIDC_ALGORITHMS",
  "CI_OIDC_REPOSITORY_CLAIM",
  "CI_OIDC_WORKFLOW_CLAIM",
] as const;

function claimName(environment: Environment, name: string, fallback: string): string {
  const value = environment[name];
  if (value === undefined || value.length === 0) return fallback;
  if (!/^[A-Za-z0-9_.:-]+$/u.test(value)) throw new Error(`${name} must be one claim name.`);
  return value;
}

// The CI identity token profile. CI run admission is optional: without an issuer and audience the API refuses every
// CI run. The admin sets the rest; anything left unset takes the default profile.
function ciIdentity(environment: Environment): CiIdentityProfile | undefined {
  const issuer = environment.CI_OIDC_ISSUER || undefined;
  const audience = environment.CI_OIDC_AUDIENCE || undefined;
  if (issuer === undefined && audience === undefined) {
    const stray = CI_IDENTITY_SETTINGS.find((name) => (environment[name] ?? "") !== "");
    if (stray !== undefined) {
      throw new Error(`${stray} needs CI_OIDC_ISSUER and CI_OIDC_AUDIENCE.`);
    }
    return undefined;
  }
  if (issuer === undefined || audience === undefined) {
    throw new Error("CI_OIDC_ISSUER and CI_OIDC_AUDIENCE must be set together.");
  }
  if (!httpsUrl(issuer)) throw new Error("CI_OIDC_ISSUER must be an HTTPS URL.");
  const jwksUri = environment.CI_OIDC_JWKS_URI || undefined;
  if (jwksUri !== undefined && !httpsUrl(jwksUri)) throw new Error("CI_OIDC_JWKS_URI must be an HTTPS URL.");
  const algorithms = environment.CI_OIDC_ALGORITHMS
    ? environment.CI_OIDC_ALGORITHMS.split(/[\s,]+/u).filter((value) => value.length > 0)
    : [...defaultCiIdentityProfile.algorithms];
  if (algorithms.length === 0 || !algorithms.every((algorithm) => ALLOWED_PROVIDER_ALGORITHMS.has(algorithm))) {
    throw new Error("CI_OIDC_ALGORITHMS must list asymmetric signature algorithms.");
  }
  return {
    issuer,
    audience,
    ...(jwksUri === undefined ? {} : { jwksUri }),
    algorithms,
    repositoryClaim: claimName(environment, "CI_OIDC_REPOSITORY_CLAIM", defaultCiIdentityProfile.repositoryClaim),
    workflowClaim: claimName(environment, "CI_OIDC_WORKFLOW_CLAIM", defaultCiIdentityProfile.workflowClaim),
  };
}

function authorityOverlapKeys(environment: Environment): Record<string, unknown> | undefined {
  const source = environment.AUTHORITY_OVERLAP_KEYS_JSON;
  if (source === undefined || source.length === 0) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    parsed = undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("AUTHORITY_OVERLAP_KEYS_JSON must be a JSON object of key IDs to public keys.");
  }
  return parsed as Record<string, unknown>;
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
  const delegatedAuthorizationHmacKeyFile = environment.DELEGATED_AUTHORIZATION_HMAC_KEY_FILE;
  if (delegatedAuthorizationHmacKeyFile !== undefined && delegatedAuthorizationHmacKeyFile.length === 0) {
    throw new Error("DELEGATED_AUTHORIZATION_HMAC_KEY_FILE must name a file when it is set.");
  }
  const overlapKeys = authorityOverlapKeys(environment);
  const configuredCiIdentity = ciIdentity(environment);
  return {
    database: readDatabaseConfiguration(environment, 10),
    leaseDurationSeconds: integer(environment, "GOVERNOR_LEASE_DURATION_SECONDS", {
      minimum: 1,
    }),
    port: integer(environment, "PORT", { defaultValue: 3000, minimum: 0, maximum: 65535 }),
    ...(configuredPublicOrigin === undefined ? {} : { publicOrigin: configuredPublicOrigin }),
    ...(delegatedAuthorizationHmacKeyFile === undefined ? {} : { delegatedAuthorizationHmacKeyFile }),
    authoritySigningPrivateKeyFile: requiredValue(
      environment,
      "AUTHORITY_SIGNING_PRIVATE_KEY_FILE",
    ),
    authoritySigningKeyId: requiredValue(environment, "AUTHORITY_SIGNING_KEY_ID"),
    ...(overlapKeys === undefined ? {} : { authorityOverlapKeys: overlapKeys }),
    authorityFreshnessValidForSeconds: integer(
      environment,
      "AUTHORITY_FRESHNESS_VALID_FOR_SECONDS",
      { minimum: 1 },
    ),
    testRunValidForSeconds: integer(environment, "TEST_RUN_VALID_FOR_SECONDS", {
      defaultValue: 900,
      minimum: 1,
    }),
    authorityAdmissionBearerDigest: Buffer.from(digest, "hex"),
    ...(configuredCiIdentity === undefined ? {} : { ciIdentity: configuredCiIdentity }),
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
    trustedIdentityProviders: readTrustedIdentityProviders(
      environment.TRUSTED_IDENTITY_PROVIDERS_JSON,
    ),
    userTokenValidForSeconds: integer(environment, "USER_TOKEN_VALID_FOR_SECONDS", {
      defaultValue: 300,
      minimum: 1,
      maximum: 86_400,
    }),
    enrollmentTokenValidForSeconds: integer(environment, "ENROLLMENT_TOKEN_TTL_SECONDS", {
      defaultValue: 3600,
      minimum: 1,
    }),
    modelGateways: readModelGateways(environment.MODEL_GATEWAYS_JSON),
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
