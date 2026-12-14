// The system adapters this API uses. Shared code imports them from here, so it names no system itself.

// The CI identity token profile used when an install sets none of its own.
export { defaultCiIdentityProfile } from "./github/ci-identity.ts";
