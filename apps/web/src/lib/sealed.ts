import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

// Authenticated encryption for values the browser must carry but never read or change.
// Each purpose derives its own key, so a value sealed for one cookie never opens as another.
function key(purpose: string, secret: Buffer): Buffer {
  return createHmac("sha256", secret).update(`hypershell-web:${purpose}`).digest();
}

export function seal(purpose: string, value: unknown, secret: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(purpose, secret), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}

export function unseal(purpose: string, sealed: string | undefined, secret: Buffer): unknown {
  if (!sealed) return undefined;
  try {
    const bytes = Buffer.from(sealed, "base64url");
    if (bytes.length < 29) return undefined;
    const decipher = createDecipheriv("aes-256-gcm", key(purpose, secret), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const plain = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    return JSON.parse(plain.toString("utf8"));
  } catch {
    return undefined;
  }
}
