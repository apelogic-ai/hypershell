// The system adapters this API uses. Shared code imports them from here, so it names no system itself.

// Verifies the CI identity tokens that admit runs.
export { createCiIdentityVerifier } from "./github/ci-identity.ts";
