import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

import type { CiIdentity, CiIdentityVerifier } from "./api.ts";
import { discoveredJwksUri } from "./identity.ts";

// The CI identity token profile the install's admin sets: the issuer and audience, where its keys are (the issuer's
// OpenID discovery when not set), the accepted asymmetric algorithms, and which claims name the repository and the
// workflow that ran. Those two values are what a CI FlowGrant's principal is matched against.
export interface CiIdentityProfile {
  issuer: string;
  audience: string;
  jwksUri?: string;
  algorithms: readonly string[];
  repositoryClaim: string;
  workflowClaim: string;
}

function claim(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`The ${name} claim must be a non-empty string.`);
  }
  return value;
}

// Verifies a workflow's OIDC token through the issuer's published keys, and reads the repository and workflow from
// the profile's claims. The keys are looked up once and cached; a failed lookup is tried again on the next token.
export function createCiIdentityVerifier(profile: CiIdentityProfile): CiIdentityVerifier {
  const issuer = profile.issuer.replace(/\/+$/, "");
  let keys: Promise<JWTVerifyGetKey> | undefined;
  const keySet = (): Promise<JWTVerifyGetKey> => {
    if (keys === undefined) {
      const lookup = (async () =>
        createRemoteJWKSet(new URL(profile.jwksUri ?? await discoveredJwksUri(issuer)))
      )();
      lookup.catch(() => {
        if (keys === lookup) keys = undefined;
      });
      keys = lookup;
    }
    return keys;
  };
  return {
    async verify(token: string): Promise<CiIdentity> {
      const { payload } = await jwtVerify(token, await keySet(), {
        issuer,
        audience: profile.audience,
        algorithms: [...profile.algorithms],
      });
      return {
        repositoryId: claim(payload[profile.repositoryClaim], profile.repositoryClaim),
        workflowRef: claim(payload[profile.workflowClaim], profile.workflowClaim),
      };
    },
  };
}
