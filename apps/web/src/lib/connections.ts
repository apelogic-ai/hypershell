import { CONNECTION_KEY_ALGORITHM, CONNECTION_VALUE_SUITE, isSupportedEncryptionKey, type ConnectionEncryptionKey, type EncryptedConnectionValue } from "./connection-value.ts";
import { relativeAge } from "./format.ts";

const CONNECTION_NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const BASE64URL = /^[A-Za-z0-9_-]+$/u;
const PRINTABLE = /^[\u0020-\u007E]{1,256}$/u;

export interface ConnectionParameter {
  name: string;
  description?: string;
  format?: string;
}
export interface ConnectionKindDeclaration {
  kind: string;
  modes: string[];
  secretFields: string[];
  parameters: ConnectionParameter[];
  delegatedAuthorization?: { owner: "backend"; scopes: string[] };
}
interface ConnectionsBackend {
  metadata: { id: string };
  spec?: {
    displayName?: string;
    encryptionKeys?: ConnectionEncryptionKey[];
    capabilities?: {
      connectionKinds?: Array<
        string | (Omit<ConnectionKindDeclaration, "modes" | "secretFields" | "parameters" | "delegatedAuthorization"> &
          Partial<Pick<ConnectionKindDeclaration, "modes" | "secretFields" | "parameters" | "delegatedAuthorization">>)
      >;
    };
  };
}
export interface ConnectionsBackendList {
  items: ConnectionsBackend[];
  identities?: Array<{ backendId: string; backendIdentity: string }>;
  heartbeats?: Array<{ backendId: string; lastHeartbeatAt: string }>;
}
export interface ConnectionBackend {
  id: string;
  name: string;
  lastHeartbeat?: { at: string; ago: string };
  kinds: ConnectionKindDeclaration[];
  encryptionKeys: ConnectionEncryptionKey[];
}
export interface ConnectionSummary {
  metadata: { id: string; generation?: number };
  spec: {
    name?: string;
    displayName: string;
    connectionKind: string;
    backendRef: { id: string };
    authorization: { mode: string; subjectRef?: string };
    parameters?: Record<string, string>;
  };
  status: {
    phase?: string;
    conditions?: Array<{ message?: string; reason?: string }>;
    authorizationCallbackUrl?: string;
  };
}
export interface ConnectionList {
  items: ConnectionSummary[];
  inUseConnectionIds?: string[];
}

export function visibleConnections(list: ConnectionList): ConnectionList {
  return { ...list, items: list.items.filter(({ status }) => status.phase !== "Revoked") };
}
export interface CreateConnectionInput {
  backendId: string;
  connectionKind: string;
  mode: string;
  name: string;
  displayName: string;
  parameters: Record<string, string>;
  encryptedValue: EncryptedConnectionValue;
}
export type ConnectionRequestBody = Omit<CreateConnectionInput, "mode"> & {
  authorization:
    | { mode: "service" }
    | { mode: "delegated"; subjectRef: string; requestedScopes: string[] };
};

export function systemName(kind: string): string {
  const words = kind
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/[-_]+/gu, " ")
    .trim()
    .toLowerCase();
  return words ? `${words[0]!.toUpperCase()}${words.slice(1)}` : kind;
}

export function connectionBackends(list: ConnectionsBackendList, now = Date.now()): ConnectionBackend[] {
  return list.items.map((backend) => {
    const lastHeartbeatAt = list.heartbeats?.find(({ backendId }) => backendId === backend.metadata.id)?.lastHeartbeatAt;
    return {
      id: backend.metadata.id,
      name: list.identities?.find(({ backendId }) => backendId === backend.metadata.id)?.backendIdentity ?? backend.spec?.displayName ?? backend.metadata.id,
      ...(lastHeartbeatAt === undefined ? {} : { lastHeartbeat: { at: lastHeartbeatAt, ago: relativeAge(lastHeartbeatAt, now) } }),
      kinds: (backend.spec?.capabilities?.connectionKinds ?? []).map((item) =>
        typeof item === "string"
          ? { kind: item, modes: [], secretFields: [], parameters: [] }
          : {
              kind: item.kind,
              modes: item.modes ?? [],
              secretFields: item.secretFields ?? [],
              parameters: item.parameters ?? [],
              ...(item.delegatedAuthorization?.owner === "backend" &&
              Array.isArray(item.delegatedAuthorization.scopes) &&
              item.delegatedAuthorization.scopes.length > 0 &&
              item.delegatedAuthorization.scopes.every((scope) => typeof scope === "string" && PRINTABLE.test(scope))
                ? { delegatedAuthorization: { owner: "backend" as const, scopes: [...item.delegatedAuthorization.scopes] } }
                : {}),
            },
      ),
      encryptionKeys: backend.spec?.encryptionKeys?.filter(isSupportedEncryptionKey) ?? [],
    };
  });
}

export function connectionName(displayName: string): string {
  const name = displayName
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32)
    .replace(/-+$/gu, "");
  if (!CONNECTION_NAME.test(name)) throw new Error("Enter a name that includes a letter or number.");
  return name;
}

export function isConnectionId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function parametersMatch(given: Record<string, string>, declared: ConnectionParameter[]): boolean {
  return (
    Object.keys(given).length === declared.length &&
    declared.every(({ name, format }) => Object.hasOwn(given, name) && PRINTABLE.test(given[name]!) && (format !== "uuid" || UUID.test(given[name]!)))
  );
}

export function connectionRequestBody(
  input: CreateConnectionInput,
  list: ConnectionsBackendList,
  subjectRef?: string,
): ConnectionRequestBody | undefined {
  const backend = connectionBackends(list).find(({ id }) => id === input?.backendId);
  const declaration = backend?.kinds.find(({ kind, modes }) => kind === input?.connectionKind && modes.includes(input?.mode));
  const value = input?.encryptedValue;
  const recipient = value?.recipients?.[0];
  const displayName = typeof input?.displayName === "string" ? input.displayName.trim() : "";
  if (
    !backend ||
    !declaration ||
    (input.mode !== "service" && input.mode !== "delegated") ||
    (input.mode === "delegated" &&
      (!isConnectionId(subjectRef) || declaration.delegatedAuthorization?.owner !== "backend")) ||
    declaration.secretFields.length === 0 ||
    backend.encryptionKeys.length === 0 ||
    typeof input.name !== "string" ||
    !CONNECTION_NAME.test(input.name) ||
    !displayName ||
    !parametersMatch(input.parameters ?? {}, declaration.parameters) ||
    value?.format !== "encrypted" ||
    value.version !== 2 ||
    value.suite !== CONNECTION_VALUE_SUITE ||
    !Number.isInteger(value.issuedAt) ||
    value.issuedAt <= 0 ||
    value.recipients?.length !== 1 ||
    recipient?.algorithm !== CONNECTION_KEY_ALGORITHM ||
    !backend.encryptionKeys.some(({ keyId }) => keyId === recipient.keyId) ||
    !BASE64URL.test(recipient.encapsulation) ||
    !BASE64URL.test(value.nonce) ||
    !BASE64URL.test(value.ciphertext)
  )
    return undefined;
  return {
    backendId: backend.id,
    connectionKind: declaration.kind,
    name: input.name,
    displayName,
    parameters: { ...input.parameters },
    encryptedValue: {
      format: "encrypted",
      version: 2,
      issuedAt: value.issuedAt,
      suite: CONNECTION_VALUE_SUITE,
      recipients: [
        {
          keyId: recipient.keyId,
          algorithm: CONNECTION_KEY_ALGORITHM,
          encapsulation: recipient.encapsulation,
        },
      ],
      nonce: value.nonce,
      ciphertext: value.ciphertext,
    },
    authorization: input.mode === "service"
      ? { mode: "service" }
      : {
          mode: "delegated",
          subjectRef: subjectRef!,
          requestedScopes: [...declaration.delegatedAuthorization!.scopes],
        },
  };
}
