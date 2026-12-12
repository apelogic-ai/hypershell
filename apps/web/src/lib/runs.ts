export interface RunActor {
  kind: string;
  id: string;
}

export interface RunSummary {
  runId: string;
  agentId: string;
  backendId: string;
  startedBy: RunActor;
  harness?: string;
  status: string;
  result?: string;
  startedAt: string;
}

export interface RunApproval {
  state: string;
  href: string;
}

export interface RunOutput {
  name: string;
  ref: string;
  mediaType: string;
  digest: string;
}

export interface RunDetail extends RunSummary {
  admission: { decision: string; reason?: string };
  runToken: {
    runId: string;
    envelope: string;
    agent?: string;
    launcher?: string;
    harness?: string;
    tools?: string[];
    expiresAt?: string;
  };
  approvals: RunApproval[];
  outputs: RunOutput[];
  artifactAccessRequests: Array<Record<string, unknown>>;
}

export interface RunEvent {
  apiVersion: string;
  kind: string;
  eventId: string;
  sequence: number;
  eventType: string;
  runRef: { id: string };
  attemptId: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}

export interface RunFilters {
  agent?: string;
  backend?: string;
  status?: string;
  person?: string;
}
