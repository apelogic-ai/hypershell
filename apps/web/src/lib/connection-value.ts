import canonicalize from "canonicalize";

export const CONNECTION_VALUE_SUITE = "RSA-OAEP-256+A256GCM";
export const CONNECTION_KEY_ALGORITHM = "RSA-OAEP-256";
const MAX_PLAINTEXT_BYTES = 16_384;
const PRIVATE_JWK_MEMBERS = ["d", "p", "q", "dp", "dq", "qi", "oth"] as const;

export interface ConnectionEncryptionKey {
  keyId: string;
  algorithm: string;
  suites?: string[];
  publicKeyJwk: Record<string, unknown>;
}

export interface EncryptedConnectionValue {
  format: "encrypted";
  version: 2;
  issuedAt: number;
  suite: string;
  recipients: Array<{ keyId: string; algorithm: string; encapsulation: string }>;
  nonce: string;
  ciphertext: string;
}

export interface ConnectionValueInput {
  backendId: string;
  connectionKind: string;
  name: string;
  mode: string;
  subjectRef?: string;
  parameters?: Record<string, string>;
  // The scopes the admin chose for the connection's credential. Bound when present, even when empty.
  scopes?: string[];
  value: Record<string, string>;
  encryptionKeys: ConnectionEncryptionKey[];
  issuedAt?: number;
}

export function isSupportedEncryptionKey(key: ConnectionEncryptionKey): boolean {
  const jwk = key.publicKeyJwk;
  return key.algorithm === CONNECTION_KEY_ALGORITHM &&
    key.suites?.includes(CONNECTION_VALUE_SUITE) === true &&
    jwk.kty === "RSA" && typeof jwk.n === "string" && jwk.n.length > 0 &&
    typeof jwk.e === "string" && jwk.e.length > 0 &&
    PRIVATE_JWK_MEMBERS.every((member) => jwk[member] === undefined);
}

function base64url(value: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < value.length; offset += 8192) {
    binary += String.fromCharCode(...value.subarray(offset, offset + 8192));
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function defaultRandomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

export async function encryptConnectionValue(
  input: ConnectionValueInput,
  webCrypto: Crypto = crypto,
  randomBytes: (length: number) => Uint8Array = defaultRandomBytes,
): Promise<EncryptedConnectionValue> {
  const key = input.encryptionKeys.find(isSupportedEncryptionKey);
  if (key === undefined) throw new Error("This backend cannot encrypt this connection yet.");

  const plaintext = canonicalize(input.value);
  if (plaintext === undefined || plaintext === null) {
    throw new Error("The connection value cannot be encrypted.");
  }
  const plaintextBytes = new TextEncoder().encode(plaintext);
  if (plaintextBytes.byteLength > MAX_PLAINTEXT_BYTES) {
    throw new Error("The connection value is too large to encrypt.");
  }

  const issuedAt = input.issuedAt ?? Math.floor(Date.now() / 1000);
  const binding = {
    version: 2,
    suite: CONNECTION_VALUE_SUITE,
    keyIds: [key.keyId],
    backendId: input.backendId,
    connectionKind: input.connectionKind,
    name: input.name,
    mode: input.mode,
    ...(input.subjectRef === undefined ? {} : { subjectRef: input.subjectRef }),
    issuedAt,
    ...(input.parameters === undefined || Object.keys(input.parameters).length === 0
      ? {}
      : { parameters: input.parameters }),
    ...(input.scopes === undefined ? {} : { scopes: input.scopes }),
  };
  const authenticatedData = canonicalize(binding);
  if (authenticatedData === undefined || authenticatedData === null) {
    throw new Error("The connection value cannot be encrypted.");
  }

  const dataKey = Uint8Array.from(randomBytes(32));
  const nonce = Uint8Array.from(randomBytes(12));
  if (dataKey.byteLength !== 32 || nonce.byteLength !== 12) {
    throw new Error("The connection value cannot be encrypted.");
  }
  const aesKey = await webCrypto.subtle.importKey("raw", dataKey, "AES-GCM", false, ["encrypt"]);
  const ciphertext = await webCrypto.subtle.encrypt({
    name: "AES-GCM",
    iv: nonce,
    additionalData: new TextEncoder().encode(authenticatedData),
    tagLength: 128,
  }, aesKey, plaintextBytes);
  const publicKey = await webCrypto.subtle.importKey(
    "jwk",
    key.publicKeyJwk as JsonWebKey,
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"],
  );
  const encapsulation = await webCrypto.subtle.encrypt({ name: "RSA-OAEP" }, publicKey, dataKey);

  return {
    format: "encrypted",
    version: 2,
    issuedAt,
    suite: CONNECTION_VALUE_SUITE,
    recipients: [{
      keyId: key.keyId,
      algorithm: key.algorithm,
      encapsulation: base64url(new Uint8Array(encapsulation)),
    }],
    nonce: base64url(nonce),
    ciphertext: base64url(new Uint8Array(ciphertext)),
  };
}
