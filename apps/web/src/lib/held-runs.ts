export interface HeldRunValue {
  kind: "quantity" | "set";
  value?: string;
  unit?: string;
  values?: string[];
}

export interface HeldRunDifference {
  parameter: string;
  requested: HeldRunValue;
  allowed: HeldRunValue;
  ceiling: HeldRunValue;
  classification: string;
  approvers: string[];
  grant: HeldRunValue;
}

export interface HeldRun {
  runId: string;
  agentRef: Record<string, unknown>;
  caller: Record<string, unknown>;
  requestDigest: string;
  differences: HeldRunDifference[];
  holdExpiresAt: string;
  state: "held" | "expired" | "approved" | "denied";
  decision?: "approved" | "denied";
  decidedAt?: string;
}

// Held-run pages call the API through the shared signed-in user helper.
export {
  UserApiError as HeldRunApiError,
  userApiRequest as heldRunRequest,
  UserSignInRequired,
} from "./user-api.ts";
