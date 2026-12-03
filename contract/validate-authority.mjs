import { createPublicKey, verify } from "node:crypto";

import canonicalize from "canonicalize";

const decimalPattern = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/;
const signaturePattern = /^[A-Za-z0-9_-]{85}[AQgw]$/;

export function canonicalizeAuthority(value) {
  const result = canonicalize(value);
  if (result === undefined) {
    throw new Error("The authority payload cannot be canonicalized.");
  }
  return result;
}

function compareDecimal(first, second) {
  if (!decimalPattern.test(first) || !decimalPattern.test(second)) {
    throw new Error("Money amounts must be non-negative decimal strings.");
  }
  const [firstInteger, firstFraction = ""] = first.split(".");
  const [secondInteger, secondFraction = ""] = second.split(".");
  if (firstInteger.length !== secondInteger.length) {
    return firstInteger.length < secondInteger.length ? -1 : 1;
  }
  if (firstInteger !== secondInteger) {
    return firstInteger < secondInteger ? -1 : 1;
  }
  const fractionLength = Math.max(firstFraction.length, secondFraction.length);
  const normalizedFirst = firstFraction.padEnd(fractionLength, "0");
  const normalizedSecond = secondFraction.padEnd(fractionLength, "0");
  return normalizedFirst === normalizedSecond ? 0 : normalizedFirst < normalizedSecond ? -1 : 1;
}

function validateNotAfter(signed, now) {
  const notAfter = new Date(signed.notAfter);
  if (!Number.isFinite(notAfter.getTime()) || notAfter.getTime() <= now.getTime()) {
    throw new Error("The authority has expired.");
  }
}

function validateBackendScope(signed, backendId) {
  if (typeof signed.backendRef?.id !== "string" || signed.backendRef.id.length === 0) {
    throw new Error("The authority must refer to a Backend.");
  }
  if (backendId !== undefined && signed.backendRef.id !== backendId) {
    throw new Error("The authority belongs to another Backend.");
  }
}

function validateBudgetLease(signed) {
  if (signed.amount.currency !== signed.cap.currency) {
    throw new Error("The budget amount and cap must use the same currency.");
  }
  if (compareDecimal(signed.amount.amount, signed.cap.amount) > 0) {
    throw new Error("The budget amount must not exceed its cap.");
  }
}

function validateApprovalRecord(signed, pathRunId) {
  if (pathRunId !== undefined && signed.runRef.id !== pathRunId) {
    throw new Error("The approval record must refer to the Run in the request path.");
  }
  if (signed.decision === "denied" && (signed.heldRun?.grantedDifferences?.length ?? 0) > 0) {
    throw new Error("A denied approval record must not grant any difference.");
  }
}

function validateSignature(document, publicKeys) {
  const { signature, signed } = document.spec;
  const signatureBytes = Buffer.from(signature.value, "base64url");
  if (
    signature.algorithm !== "Ed25519" ||
    !signaturePattern.test(signature.value) ||
    signatureBytes.length !== 64 ||
    signatureBytes.toString("base64url") !== signature.value
  ) {
    throw new Error("The authority signature is not valid Ed25519 base64url data.");
  }
  const publicKey = publicKeys[signature.keyId];
  if (publicKey === undefined) {
    throw new Error("The authority signing key is not trusted.");
  }
  const valid = verify(
    null,
    Buffer.from(canonicalizeAuthority(signed), "utf8"),
    createPublicKey({ key: publicKey, format: "jwk" }),
    signatureBytes,
  );
  if (!valid) {
    throw new Error("The authority signature does not match its signed payload.");
  }
}

export function validateAuthorityResource(
  document,
  { now = new Date(), pathRunId, backendId, publicKeys = {} } = {},
) {
  const signed = document.spec.signed;
  validateNotAfter(signed, now);
  validateBackendScope(signed, backendId);
  if (document.kind === "BudgetLease") {
    validateBudgetLease(signed);
  } else if (document.kind === "ApprovalRecord") {
    validateApprovalRecord(signed, pathRunId);
  } else if (document.kind !== "FlowGrant") {
    throw new Error("The resource kind is not signed authority.");
  }
  validateSignature(document, publicKeys);
}
