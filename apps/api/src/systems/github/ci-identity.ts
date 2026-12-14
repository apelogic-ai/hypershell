// The identity token profile of this system's hosted CI workflows: the default when an install sets no other.
// The repository claim is the immutable repository ID; the workflow claim names the workflow that ran.
export const defaultCiIdentityProfile = {
  algorithms: ["RS256"],
  repositoryClaim: "repository_id",
  workflowClaim: "workflow_ref",
} as const;
