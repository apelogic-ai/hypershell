type Environment = Readonly<Record<string, string | undefined>>;

export interface WebProvider {
  id: string;
  label: string;
  issuer: string;
  clientId: string;
  clientSecret?: string;
  scopes: readonly string[];
  authorizationParams: Readonly<Record<string, string>>;
}

export interface WebConfig {
  appOrigin: string;
  apiBaseUrl: string;
  portalClientId: string;
  portalClientSecret: string;
  sessionSecret: Buffer;
  sessionTtlSeconds: number;
  delegatedConnectionTenants: readonly string[];
  providers: readonly WebProvider[];
  governorPackage?: GovernorPackage;
}

// The published Governor package the Register page's install snippet uses. One release tag carries both the
// deploy module and the package, so its version is also the module's source ref.
export interface GovernorPackage {
  version: string;
  sha256: string;
}

function required(environment: Environment, name: string): string {
  const value = environment[name];
  if (value === undefined || value.length === 0) throw new Error(`${name} is required.`);
  return value;
}

function httpsOrigin(value: string, name: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be an HTTPS origin.`);
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "" || value !== parsed.origin) {
    throw new Error(`${name} must be an HTTPS origin.`);
  }
  return parsed.origin;
}

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function stringRecord(value: unknown): value is Record<string, string> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === "string");
}

function providers(source: string): WebProvider[] {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw new Error("WEB_IDENTITY_PROVIDERS_JSON must be a JSON array.");
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("WEB_IDENTITY_PROVIDERS_JSON must list at least one provider.");
  }
  const parsed = value.map((item): WebProvider => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Each web identity provider must be an object.");
    }
    const input = item as Record<string, unknown>;
    if (typeof input.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(input.id)) {
      throw new Error("Each web identity provider id must be lowercase letters, digits and hyphens.");
    }
    if (typeof input.label !== "string" || input.label.length === 0) {
      throw new Error("Each web identity provider must have a label.");
    }
    if (!isHttpsUrl(input.issuer)) throw new Error("Each web identity provider issuer must be an HTTPS URL.");
    if (typeof input.clientId !== "string" || input.clientId.length === 0) {
      throw new Error("Each web identity provider must have a clientId.");
    }
    if (input.clientSecretArn !== undefined) {
      throw new Error("A web identity provider clientSecretArn must be resolved before the configuration is read.");
    }
    if (input.clientSecret !== undefined && (typeof input.clientSecret !== "string" || input.clientSecret === "")) {
      throw new Error("A web identity provider clientSecret must be a non-empty string.");
    }
    const scopes = input.scopes ?? ["openid", "email", "profile"];
    if (!Array.isArray(scopes) || !scopes.includes("openid") || !scopes.every((scope) => typeof scope === "string")) {
      throw new Error("A web identity provider scopes list must include openid.");
    }
    const authorizationParams = input.authorizationParams ?? {};
    if (!stringRecord(authorizationParams)) {
      throw new Error("A web identity provider authorizationParams must map names to strings.");
    }
    return {
      id: input.id,
      label: input.label,
      issuer: input.issuer,
      clientId: input.clientId,
      ...(input.clientSecret === undefined ? {} : { clientSecret: input.clientSecret as string }),
      scopes,
      authorizationParams,
    };
  });
  if (new Set(parsed.map((provider) => provider.id)).size !== parsed.length) {
    throw new Error("Each web identity provider id must be unique.");
  }
  return parsed;
}

// Reads WEB_GOVERNOR_PACKAGE_VERSION and WEB_GOVERNOR_PACKAGE_SHA256, set by the deployment from the release's
// SHA256SUMS. Both absent: no package. The version is also the install snippet's module ref, so it needs the first
// release whose deploy module registers during apply and has the region-only defaults: v0.1.3 or later.
export function readGovernorPackage(environment: Environment = process.env): GovernorPackage | undefined {
  const version = environment.WEB_GOVERNOR_PACKAGE_VERSION;
  const sha256 = environment.WEB_GOVERNOR_PACKAGE_SHA256;
  if (version === undefined && sha256 === undefined) return undefined;
  const parts = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/u.exec(version ?? "");
  if (!parts) throw new Error("WEB_GOVERNOR_PACKAGE_VERSION must be a release version such as v1.2.3.");
  const [major, minor, patch] = parts.slice(1).map(Number) as [number, number, number];
  if (major === 0 && (minor === 0 || (minor === 1 && patch < 3))) {
    throw new Error("WEB_GOVERNOR_PACKAGE_VERSION must be v0.1.3 or later: earlier releases' deploy module can't install from the region alone.");
  }
  if (sha256 === undefined || !/^[0-9a-f]{64}$/u.test(sha256)) {
    throw new Error("WEB_GOVERNOR_PACKAGE_SHA256 must be the package's 64-character lowercase hexadecimal SHA-256.");
  }
  return { version: version!, sha256 };
}

export function readWebConfig(environment: Environment = process.env): WebConfig {
  const sessionSecret = Buffer.from(required(environment, "WEB_SESSION_SECRET"), "base64");
  if (sessionSecret.length < 32) throw new Error("WEB_SESSION_SECRET must be at least 32 bytes, base64-encoded.");
  const ttl = Number(environment.WEB_SESSION_TTL_SECONDS ?? 3600);
  if (!Number.isInteger(ttl) || ttl < 60 || ttl > 86_400) {
    throw new Error("WEB_SESSION_TTL_SECONDS must be an integer from 60 through 86400.");
  }
  const delegatedConnectionTenants = (environment.WEB_DELEGATED_CONNECTIONS_TENANTS ?? "")
    .split(",")
    .map((tenant) => tenant.trim())
    .filter((tenant) => tenant.length > 0);
  return {
    appOrigin: httpsOrigin(required(environment, "WEB_APP_ORIGIN"), "WEB_APP_ORIGIN"),
    apiBaseUrl: httpsOrigin(required(environment, "WEB_API_BASE_URL"), "WEB_API_BASE_URL"),
    portalClientId: required(environment, "WEB_PORTAL_CLIENT_ID"),
    portalClientSecret: required(environment, "WEB_PORTAL_CLIENT_SECRET"),
    sessionSecret,
    sessionTtlSeconds: ttl,
    delegatedConnectionTenants: [...new Set(delegatedConnectionTenants)],
    providers: providers(required(environment, "WEB_IDENTITY_PROVIDERS_JSON")),
    ...(() => {
      const governorPackage = readGovernorPackage(environment);
      return governorPackage === undefined ? {} : { governorPackage };
    })(),
  };
}

export function delegatedConnectionsEnabled(config: WebConfig, tenantId: string): boolean {
  return config.delegatedConnectionTenants.includes(tenantId);
}
