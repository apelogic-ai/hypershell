import { createRemoteJWKSet, jwtVerify } from "jose";

import type { CiIdentity, CiIdentityVerifier } from "../../api.ts";

function claim(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`The ${name} claim must be a non-empty string.`);
  }
  return value;
}

// Verifies a workflow's OIDC token through the issuer's published keys, and reads the immutable repository ID
// and the workflow that ran from this system's claims.
export function createCiIdentityVerifier(issuer: string, audience: string): CiIdentityVerifier {
  const normalizedIssuer = issuer.replace(/\/$/, "");
  const keys = createRemoteJWKSet(new URL(`${normalizedIssuer}/.well-known/jwks`));
  return {
    async verify(token: string): Promise<CiIdentity> {
      const { payload } = await jwtVerify(token, keys, {
        issuer: normalizedIssuer,
        audience,
        algorithms: ["RS256"],
      });
      return {
        repositoryId: claim(payload.repository_id, "repository_id"),
        workflowRef: claim(payload.workflow_ref, "workflow_ref"),
      };
    },
  };
}
