// A local stand-in for the HyperShell API and an identity provider, for hand tests and browser journeys.
// Never used by the production image. It answers only the endpoints the web app calls, with example data.
//
// Usage: node dev/fixture-api.mjs   (started by scripts/dev-fixture.sh)
// Environment:
//   FIXTURE_PORT          default 8443
//   FIXTURE_HOST          interface to listen on; default 127.0.0.1 (the browser journeys use 0.0.0.0 so
//                         the image under test can reach it)
//   FIXTURE_TLS_KEY/CERT  default certificates/localhost-key.pem and localhost.pem, which `next dev
//                         --experimental-https` creates; the fixture waits for them
//   FIXTURE_DELAY_MS      delay on API reads, so loading skeletons are visible; default 700
//   FIXTURE_STEP_MS       time per enrollment step (registered, online, discovered); default 10000
// POST /__state?backends=empty|one|two&connections=reset|existing|pending|failed|delegated&authorization=waiting|success|different&enrollment=pending|registered|online|discovered&inventory=reported|callers|governed|harness|graph-absent|graph-withheld|none&scans=reset&scan=running|done|failed&scanStart=refused|accepted&testRun=materialized
// sets what it returns.
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:https";
import { randomUUID } from "node:crypto";

const port = Number(process.env.FIXTURE_PORT ?? 8443);
const host = process.env.FIXTURE_HOST ?? "127.0.0.1";
const keyPath = process.env.FIXTURE_TLS_KEY ?? "certificates/localhost-key.pem";
const certPath = process.env.FIXTURE_TLS_CERT ?? "certificates/localhost.pem";
const delayMs = Number(process.env.FIXTURE_DELAY_MS ?? 700);
const stepMs = Number(process.env.FIXTURE_STEP_MS ?? 10_000);
const jiraPort = Number(process.env.FIXTURE_JIRA_PORT ?? 0);
const issuer = `https://localhost:${port}`;
const connectionVector = JSON.parse(readFileSync(
  new URL("../../../contract/governor/v0/vectors/connection-value/suite-a-parameters.json", import.meta.url),
  "utf8",
));

const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const base64url = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
// Unsigned tokens: the web app reads claims only; the real API verifies signatures.
const token = (claims) => `${base64url({ alg: "none", typ: "JWT" })}.${base64url(claims)}.fixture`;

const user = { id: "3b2a1c0d-0000-4000-8000-000000000001", tenant: "example-tenant", name: "Alex Example", email: "alex@example.test" };
const production = { id: "7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01", name: "Production", profile: "governance" };
const staging = { id: "c4d5e6f7-1a2b-4c3d-8e9f-0a1b2c3d4e5f", name: "Staging", profile: "discovery" };
const enrollmentId = "enr_6d1f0b2e-1c3a-4e5f-8a9b-0c1d2e3f4a5b";
const deletableConnectionId = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const boundConnectionId = "4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const delegatedConnectionId = "5f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const authorizationRequestId = "6f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const STEPS = ["pending", "registered", "online", "discovered"];
const agents = [
  {
    agentRuntimeId: "support-agent-x1y2", agentRuntimeName: "Customer support agent", status: "READY",
    governanceState: "ungoverned",
    governanceGaps: [{
      kind: "entry-boundary",
      summary: "The resource policy admits callers outside the governed entry path.",
      evidence: { present: true, callerRestricted: false },
    }],
  },
  { agentRuntimeId: "triage-agent-a9b8", agentRuntimeName: "Ticket triage agent", status: "READY", governanceState: "governed", governanceGaps: [] },
];
// The production backend's latest inventory, as its Governor reports it. Staging has not reported one yet.
const arn = (kind, id) => `arn:aws:bedrock-agentcore:us-east-1:000000000000:${kind}/${id}`;

function slotControl(slot) {
  switch (slot?.classification) {
    case "empty": return { state: "notApplicable", note: "This interceptor slot is free." };
    case "hypershell": return { state: "enforced", note: "The verified HyperShell check occupies this slot." };
    case "customer": return { state: "bypass", note: "Another function occupies this slot." };
    case "unknown": return { state: "notChecked", note: "The function in this slot could not be verified." };
    default: return { state: "notChecked", note: "This interceptor slot was not reported." };
  }
}

function governanceGraph(inventory) {
  const capabilities = [
    { name: "instanceInventory", status: "notReported", note: "The backend does not list runtime sessions." },
    { name: "admission", status: "supported", note: "Start paths and their checks are reported." },
    { name: "toolRequests", status: "supported", note: "Tool gateways and request controls are reported." },
    { name: "networkEgress", status: "notReported", note: "General egress enforcement is not reported." },
    { name: "identityAttribution", status: "supported", note: "Execution identities are reported when available." },
    { name: "evidenceCollection", status: "supported", note: "All configured discovery reads completed." },
  ];
  const nodes = [{
    id: "control:inventory",
    role: "control",
    displayName: "Inventory evidence",
    nativeKind: "Discovery coverage",
    control: { state: "enforced", note: "The configured discovery reads completed." },
  }];
  const edges = [];
  const nativeNodeIds = new Map([["inventory", "control:inventory"]]);
  const runtimeNodeIds = new Map();
  const gatewayNodeIds = new Map();
  const requestControlIds = new Map();
  const harnessEnvironmentRuntimeArns = new Set((inventory.harnesses ?? []).flatMap((harness) =>
    harness.environment?.runtimeArn === undefined ? [] : [harness.environment.runtimeArn]));

  for (const runtime of inventory.runtimes) {
    if (harnessEnvironmentRuntimeArns.has(runtime.agentRuntimeArn)) continue;
    const agentId = `agent:runtime:${runtime.agentRuntimeId}`;
    const callerId = `caller:runtime:${runtime.agentRuntimeId}`;
    const controlId = `control:runtime:${runtime.agentRuntimeId}:start`;
    const startState = runtime.governanceState === "governed" ? "enforced" : "bypass";
    nodes.push({
      id: agentId,
      role: "agent",
      displayName: runtime.agentRuntimeName,
      nativeKind: "AgentCore runtime",
      status: runtime.status,
      identity: runtime.executionRoleArn === undefined
        ? undefined
        : { mode: "attested", note: "The runtime executes with a backend-reported identity." },
      nativeRef: runtime.agentRuntimeArn,
      nativeDetail: {
        version: runtime.agentRuntimeVersion,
        executionRoleArn: runtime.executionRoleArn,
        modelRoute: runtime.inference?.route,
        endpoints: (runtime.endpoints ?? []).map((endpoint) =>
          endpoint.liveVersion === undefined ? endpoint.name : `${endpoint.name} (version ${endpoint.liveVersion})`),
      },
    });
    nodes.push({ id: callerId, role: "caller", displayName: `Starts ${runtime.agentRuntimeName}`, nativeKind: "Caller set" });
    nodes.push({
      id: controlId,
      role: "control",
      displayName: "Runtime start boundary",
      nativeKind: "Resource policy",
      control: {
        state: startState,
        note: startState === "enforced"
          ? "The runtime restricts direct starts."
          : "The runtime permits starts outside the reported entry path.",
      },
    });
    edges.push({
      id: `edge:${callerId}:${agentId}:starts`,
      sourceNodeId: callerId,
      targetNodeId: agentId,
      relation: "starts",
      governance: { state: startState, ...(startState === "enforced" ? { checkNodeId: controlId } : {}) },
    });
    runtimeNodeIds.set(runtime.agentRuntimeArn, agentId);
    nativeNodeIds.set(runtime.agentRuntimeArn, agentId);
    for (const endpoint of runtime.inference?.endpoints ?? []) {
      const dependencyId = `dependency:runtime:${runtime.agentRuntimeId}:model:${endpoint.variableName}`;
      nodes.push({
        id: dependencyId,
        role: "dependency",
        displayName: endpoint.host ?? endpoint.variableName,
        nativeKind: "Model endpoint",
        nativeDetail: { variableName: endpoint.variableName, host: endpoint.host },
      });
      edges.push({
        id: `edge:${agentId}:${dependencyId}:depends`,
        sourceNodeId: agentId,
        targetNodeId: dependencyId,
        relation: "dependsOn",
        governance: { state: "notApplicable" },
        detail: { dependency: "model" },
      });
    }
  }

  for (const harness of inventory.harnesses ?? []) {
    const agentId = `agent:harness:${harness.harnessId}`;
    const callerId = `caller:harness:${harness.harnessId}`;
    nodes.push({
      id: agentId,
      role: "agent",
      displayName: harness.harnessName,
      nativeKind: "Managed harness",
      status: harness.status,
      nativeRef: harness.harnessArn,
      identity: harness.executionRoleArn === undefined
        ? undefined
        : { mode: "attested", note: "The harness executes with a backend-reported identity." },
      nativeDetail: { version: harness.harnessVersion, executionRoleArn: harness.executionRoleArn },
    });
    nodes.push({ id: callerId, role: "caller", displayName: `Starts ${harness.harnessName}`, nativeKind: "Caller set" });
    edges.push({
      id: `edge:${callerId}:${agentId}:starts`,
      sourceNodeId: callerId,
      targetNodeId: agentId,
      relation: "starts",
      governance: { state: "bypass" },
    });
    if (harness.environment !== undefined) {
      const environmentId = `dependency:harness:${harness.harnessId}:environment`;
      const runtime = inventory.runtimes.find((candidate) => candidate.agentRuntimeArn === harness.environment.runtimeArn);
      nodes.push({
        id: environmentId,
        role: "dependency",
        displayName: harness.environment.runtimeName ?? harness.environment.runtimeId ?? "Managed runtime",
        nativeKind: "Managed runtime environment",
        status: runtime?.status,
        nativeRef: harness.environment.runtimeArn,
        nativeDetail: { type: harness.environment.type, runtimeId: harness.environment.runtimeId },
      });
      edges.push({
        id: `edge:${agentId}:${environmentId}:environment`,
        sourceNodeId: agentId,
        targetNodeId: environmentId,
        relation: "dependsOn",
        governance: { state: "notApplicable" },
        detail: { dependency: "environment" },
      });
      runtimeNodeIds.set(harness.environment.runtimeArn, environmentId);
      nativeNodeIds.set(harness.environment.runtimeArn, environmentId);
    }
    if (harness.model?.modelId !== undefined) {
      const modelId = `dependency:harness:${harness.harnessId}:model`;
      nodes.push({
        id: modelId,
        role: "dependency",
        displayName: harness.model.modelId,
        nativeKind: "Model",
        nativeDetail: { provider: harness.model.provider },
      });
      edges.push({
        id: `edge:${agentId}:${modelId}:depends`,
        sourceNodeId: agentId,
        targetNodeId: modelId,
        relation: "dependsOn",
        governance: { state: "notApplicable" },
        detail: { dependency: "model" },
      });
    }
    // Referenced memory and built-in tools, as the AgentCore driver draws them: one shared node each.
    const referenced = [
      ...(harness.memory?.memoryArn === undefined ? [] : [{ arn: harness.memory.memoryArn, kind: "Memory", list: inventory.memories, use: "memory" }]),
      ...(harness.tools ?? []).flatMap((tool) => {
        if (inventory.browsers?.some((item) => item.resourceArn === tool.resourceArn)) return [{ arn: tool.resourceArn, kind: "Browser", list: inventory.browsers, use: "tool" }];
        if (inventory.codeInterpreters?.some((item) => item.resourceArn === tool.resourceArn)) return [{ arn: tool.resourceArn, kind: "Code interpreter", list: inventory.codeInterpreters, use: "tool" }];
        return [];
      }),
    ];
    for (const { arn: resourceArn, kind, list, use } of referenced) {
      const resource = list?.find((item) => item.resourceArn === resourceArn);
      const dependencyId = `dependency:resource:${resourceArn}`;
      if (!nodes.some((node) => node.id === dependencyId)) {
        nodes.push({
          id: dependencyId,
          role: "dependency",
          displayName: resource?.name ?? resource?.resourceId ?? resourceArn.split("/").at(-1),
          nativeKind: kind,
          ...(resource === undefined ? {} : { status: resource.status }),
          nativeRef: resourceArn,
        });
      }
      edges.push({
        id: `edge:${agentId}:${dependencyId}:depends`,
        sourceNodeId: agentId,
        targetNodeId: dependencyId,
        relation: "dependsOn",
        governance: { state: "notApplicable" },
        detail: { dependency: use },
      });
    }
  }

  for (const gateway of inventory.gateways) {
    const isEntry = gateway.targets.some((target) => target.detail?.runtimeArn !== undefined);
    const gatewayId = `gateway:${gateway.gatewayId}`;
    const requestControlId = `control:gateway:${gateway.gatewayId}:request`;
    const responseControlId = `control:gateway:${gateway.gatewayId}:response`;
    const policyControlId = `control:gateway:${gateway.gatewayId}:policy`;
    const requestState = gateway.interceptorSlots?.request.classification === "hypershell"
      || (gateway.interceptorSlots === undefined && (gateway.interceptors?.length ?? 0) > 0)
      ? "enforced"
      : "notChecked";
    const requestSlot = slotControl(gateway.interceptorSlots?.request);
    const responseSlot = slotControl(gateway.interceptorSlots?.response);
    nodes.push({
      id: gatewayId,
      role: isEntry ? "entry" : "toolGateway",
      displayName: gateway.name,
      nativeKind: isEntry ? "AgentCore entry gateway" : "AgentCore tool gateway",
      status: gateway.status,
      nativeRef: gateway.gatewayArn,
      nativeDetail: { authorizerType: gateway.authorizerType },
    });
    nodes.push({
      id: requestControlId,
      role: "control",
      displayName: "Request check",
      nativeKind: "Gateway interceptor slot",
      control: requestSlot,
      nativeRef: gateway.interceptorSlots?.request.lambdaArn,
      nativeDetail: { functionName: gateway.interceptorSlots?.request.functionName, reason: gateway.interceptorSlots?.request.reason },
    });
    nodes.push({
      id: responseControlId,
      role: "control",
      displayName: "Response check",
      nativeKind: "Gateway interceptor slot",
      control: responseSlot,
      nativeRef: gateway.interceptorSlots?.response.lambdaArn,
      nativeDetail: { functionName: gateway.interceptorSlots?.response.functionName, reason: gateway.interceptorSlots?.response.reason },
    });
    nodes.push({
      id: policyControlId,
      role: "control",
      displayName: "Gateway policy",
      nativeKind: "Policy engine",
      control: { state: "notApplicable", note: "No separate policy engine was reported." },
    });
    edges.push({
      id: `edge:${requestControlId}:${gatewayId}:control`,
      sourceNodeId: requestControlId,
      targetNodeId: gatewayId,
      relation: "controls",
      governance: { state: requestSlot.state, ...(requestSlot.state === "enforced" ? { checkNodeId: requestControlId } : {}) },
      detail: { slot: "request" },
    });
    edges.push({
      id: `edge:${responseControlId}:${gatewayId}:control`,
      sourceNodeId: responseControlId,
      targetNodeId: gatewayId,
      relation: "controls",
      governance: { state: responseSlot.state, ...(responseSlot.state === "enforced" ? { checkNodeId: responseControlId } : {}) },
      detail: { slot: "response" },
    });
    edges.push({
      id: `edge:${policyControlId}:${gatewayId}:control`,
      sourceNodeId: policyControlId,
      targetNodeId: gatewayId,
      relation: "controls",
      governance: { state: "notApplicable" },
    });
    gatewayNodeIds.set(gateway.gatewayArn, gatewayId);
    requestControlIds.set(gateway.gatewayArn, requestControlId);
    nativeNodeIds.set(gateway.gatewayArn, gatewayId);
    if (isEntry) {
      const callerId = `caller:gateway:${gateway.gatewayId}`;
      nodes.push({ id: callerId, role: "caller", displayName: `Starts ${gateway.name}`, nativeKind: "Caller set" });
      edges.push({
        id: `edge:${callerId}:${gatewayId}:starts`,
        sourceNodeId: callerId,
        targetNodeId: gatewayId,
        relation: "starts",
        governance: { state: requestState, ...(requestState === "enforced" ? { checkNodeId: requestControlId } : {}) },
      });
    }
    for (const target of gateway.targets) {
      const runtimeNodeId = target.detail?.runtimeArn === undefined
        ? undefined
        : runtimeNodeIds.get(target.detail.runtimeArn);
      if (runtimeNodeId !== undefined) {
        edges.push({
          id: `edge:${gatewayId}:${runtimeNodeId}:starts:${target.targetId}`,
          sourceNodeId: gatewayId,
          targetNodeId: runtimeNodeId,
          relation: "starts",
          governance: { state: requestState, ...(requestState === "enforced" ? { checkNodeId: requestControlId } : {}) },
        });
        continue;
      }
      const targetId = `target:${gateway.gatewayId}:${target.targetId}`;
      nodes.push({
        id: targetId,
        role: "toolTarget",
        displayName: target.name,
        nativeKind: target.targetType ?? "Tool target",
        status: target.status,
        nativeDetail: { toolCount: target.toolCount },
      });
      edges.push({
        id: `edge:${gatewayId}:${targetId}:targets`,
        sourceNodeId: gatewayId,
        targetNodeId: targetId,
        relation: "targets",
        governance: { state: "notApplicable" },
      });
    }
  }

  for (const runtime of inventory.runtimes) {
    const agentId = runtimeNodeIds.get(runtime.agentRuntimeArn);
    for (const gatewayArn of runtime.toolGatewayArns ?? []) {
      const gatewayId = gatewayNodeIds.get(gatewayArn);
      if (agentId === undefined || gatewayId === undefined) continue;
      edges.push({
        id: `edge:${agentId}:${gatewayId}:tools`,
        sourceNodeId: agentId,
        targetNodeId: gatewayId,
        relation: "reachesToolsVia",
        governance: { state: "notChecked" },
      });
    }
  }

  for (const harness of inventory.harnesses ?? []) {
    const agentId = `agent:harness:${harness.harnessId}`;
    for (const tool of harness.tools ?? []) {
      const gatewayId = gatewayNodeIds.get(tool.resourceArn);
      if (gatewayId === undefined) continue;
      const requestControlId = requestControlIds.get(tool.resourceArn);
      edges.push({
        id: `edge:${agentId}:${gatewayId}:tools`,
        sourceNodeId: agentId,
        targetNodeId: gatewayId,
        relation: "reachesToolsVia",
        governance: { state: requestControlId === undefined ? "notChecked" : "enforced", ...(requestControlId === undefined ? {} : { checkNodeId: requestControlId }) },
      });
    }
  }

  // A credential provider is drawn only when a tool target on the map uses it.
  // Workload identities, as the AgentCore driver draws them: one node each, linked to its owner by exact ARN (a runtime,
  // a gateway, or the harness whose environment runtime has it).
  for (const workloadIdentity of inventory.workloadIdentities ?? []) {
    const identityId = `identity:native:${workloadIdentity.workloadIdentityArn}`;
    nodes.push({
      id: identityId,
      role: "identity",
      displayName: workloadIdentity.name,
      nativeKind: "Workload identity",
      identity: { mode: "attested", note: "The backend reports this workload identity." },
      nativeRef: workloadIdentity.workloadIdentityArn,
    });
    // A runtime a harness runs in isn't drawn: the harness owns its identity.
    const runtimeOwner = (runtime) => {
      const harness = (inventory.harnesses ?? []).find((candidate) => candidate.environment?.runtimeArn === runtime.agentRuntimeArn);
      return harness === undefined ? `agent:runtime:${runtime.agentRuntimeId}` : `agent:harness:${harness.harnessId}`;
    };
    const owners = [
      ...inventory.runtimes.filter((runtime) => runtime.workloadIdentityArn === workloadIdentity.workloadIdentityArn)
        .map(runtimeOwner),
      ...inventory.gateways.filter((gateway) => gateway.workloadIdentityArn === workloadIdentity.workloadIdentityArn)
        .map((gateway) => `gateway:${gateway.gatewayId}`),
    ].filter((owner) => nodes.some((node) => node.id === owner));
    for (const owner of owners) {
      edges.push({
        id: `edge:${owner}:${identityId}:workload-identity`,
        sourceNodeId: owner,
        targetNodeId: identityId,
        relation: "runsAsIdentity",
        governance: { state: "notApplicable" },
      });
    }
  }

  for (const provider of inventory.credentialProviders ?? []) {
    const targets = provider.targetRefs.flatMap((ref) => {
      const [gatewayArn, targetId] = ref.split("/target/");
      const gateway = inventory.gateways.find((item) => item.gatewayArn === gatewayArn);
      const id = gateway === undefined ? undefined : `target:${gateway.gatewayId}:${targetId}`;
      return id !== undefined && nodes.some((node) => node.id === id) ? [id] : [];
    });
    if (targets.length === 0) continue;
    const providerId = `dependency:credential:${provider.credentialProviderArn}`;
    nodes.push({
      id: providerId,
      role: "dependency",
      displayName: provider.name,
      nativeKind: provider.type === "OAUTH2" ? "OAuth credential provider" : provider.type === "API_KEY" ? "API key credential provider" : "Credential provider",
      nativeRef: provider.credentialProviderArn,
      nativeDetail: { vendor: provider.vendor },
    });
    for (const target of targets) {
      edges.push({
        id: `edge:${target}:${providerId}:depends`,
        sourceNodeId: target,
        targetNodeId: providerId,
        relation: "dependsOn",
        governance: { state: "notApplicable" },
        detail: { dependency: "credential" },
      });
    }
  }

  const summaries = {
    "runtime.resource-policy.unrestricted": "The agent can be started outside an enforced entry path.",
    "gateway.interceptor.unapproved": "The gateway does not have an enforced request check.",
    "gateway.authorizer.none": "The gateway does not check caller identity.",
  };
  const findings = inventory.findings.map((finding, index) => {
    const fixDetail = fixtureFixDetail(finding, inventory);
    const gatewayNodeId = nativeNodeIds.get(finding.resourceRef);
    const nodeId = finding.code === "gateway.interceptor.unapproved"
      ? requestControlIds.get(finding.resourceRef) ?? gatewayNodeId
      : gatewayNodeId;
    return {
      code: finding.code ?? `finding-${index + 1}`,
      severity: finding.code === "gateway.authorizer.none" ? "high" : "medium",
      state: "open",
      summary: summaries[finding.code] ?? "The reported resource needs review.",
      capability: finding.topic === "runtime" ? "admission" : "toolRequests",
      nodeIds: nodeId === undefined ? ["control:inventory"] : [nodeId],
      fix: "Review the reported boundary and make its check enforce decisions.",
      ...(fixDetail === undefined ? {} : { fixDetail }),
      evidence: finding.evidence ?? {},
    };
  });
  for (const harness of inventory.harnesses ?? []) {
    findings.push({
      code: "start_not_governed",
      severity: "medium",
      state: "open",
      summary: "Managed harness starts are not checked by an enforced entry boundary.",
      capability: "admission",
      nodeIds: [`agent:harness:${harness.harnessId}`, `caller:harness:${harness.harnessId}`],
      fix: "Keep tool checks enforced and add a governed start boundary when the backend supports one.",
      fixDetail: fixtureHarnessFixDetail(harness),
      evidence: {},
    });
  }
  findings.push({
    code: "governance_drift",
    severity: "high",
    state: "open",
    summary: "A reported setting no longer matches the setting the Governor wrote.",
    capability: "evidenceCollection",
    nodeIds: ["control:inventory"],
    fix: "Review the reported setting and restore or update the intended value.",
    evidence: {},
  });
  // Simulate an already stored finding from before lifecycle state became required.
  findings.push({
    code: "legacy_finding_state",
    severity: "low",
    summary: "Lifecycle state was not reported by an older Governor.",
    capability: "evidenceCollection",
    nodeIds: ["control:inventory"],
    fix: "Scan again with a current Governor.",
    evidence: {},
  });
  return { backend: { type: "agentcore", name: "AgentCore" }, capabilities, nodes, edges, findings };
}

// Playbooks shaped like the AgentCore driver's, for the fixture's two agent-level finding kinds.
const FIXTURE_ACCOUNT = "AWS account 000000000000";
function fixtureFixDetail(finding, inventory) {
  if (finding.code !== "runtime.resource-policy.unrestricted") return undefined;
  const runtime = inventory.runtimes.find((item) => item.agentRuntimeArn === finding.resourceRef);
  if (runtime === undefined) return undefined;
  const runtimeArn = runtime.agentRuntimeArn;
  const close = "Allow only the entry gateway to start it";
  return {
    actor: { kind: "customer", text: `Needs a change in ${FIXTURE_ACCOUNT} and in the HyperShell install's Terraform. HyperShell can't make it: its Governor can't change runtime policies or the install.` },
    before: `Lets only HyperShell's entry gateway start ${runtime.agentRuntimeName}. Anything that starts it directly today is refused afterwards and must start it through HyperShell.`,
    playbook: [
      {
        kind: "terraform",
        title: "Add the runtime to the HyperShell entry gateway",
        text: `# In the HyperShell install configuration; keep the runtimes already listed, then apply.\ngoverned_runtimes = [\n  { arn = "${runtimeArn}" },\n]`,
      },
      {
        kind: "terraform",
        title: close,
        text: `module "support_closure" {\n  source = "<published module source>//deploy/agentcore-runtime-closure?ref=<HyperShell release tag>"\n\n  runtime_arn            = "${runtimeArn}"\n  entry_gateway_role_arn = "<entry_gateway_role_arn from: terraform output -json runtime_closure_configuration>"\n}`,
      },
      {
        kind: "policy",
        title: close,
        text: JSON.stringify({
          Version: "2012-10-17",
          Statement: [{
            Effect: "Deny",
            Action: "bedrock-agentcore:InvokeAgentRuntime*",
            Principal: "*",
            Resource: runtimeArn,
            Condition: { ArnNotEquals: { "aws:PrincipalArn": "<entry gateway role ARN>" } },
          }],
        }, null, 2),
      },
      {
        kind: "cli",
        title: close,
        text: `aws bedrock-agentcore-control put-resource-policy --region us-east-1 \\\n  --resource-arn ${runtimeArn} \\\n  --policy file://${runtime.agentRuntimeName}-policy.json`,
      },
    ],
    verify: { kind: "cli", text: `aws bedrock-agentcore-control get-resource-policy --region us-east-1 \\\n  --resource-arn ${runtimeArn}` },
    undo: { kind: "cli", text: `aws bedrock-agentcore-control delete-resource-policy --region us-east-1 \\\n  --resource-arn ${runtimeArn}` },
  };
}

function fixtureHarnessFixDetail(harness) {
  const deny = "Deny starts except for the principals you choose";
  return {
    actor: { kind: "customer", text: `Needs an IAM change in ${FIXTURE_ACCOUNT}. HyperShell can't make it: its Governor has no IAM permissions.` },
    before: `AWS gives a managed harness no start check of its own, so IAM in ${FIXTURE_ACCOUNT} decides who can start ${harness.harnessName}. Recommended instead: run it as a governed runtime (step 3).`,
    playbook: [
      {
        kind: "cli",
        title: "See who can start it today",
        text: `for principal in $(aws iam list-roles --query 'Roles[].Arn' --output text); do\n  aws iam simulate-principal-policy --policy-source-arn "$principal" \\\n    --action-names bedrock-agentcore:InvokeHarness \\\n    --resource-arns ${harness.harnessArn}\ndone`,
      },
      {
        kind: "policy",
        title: deny,
        text: JSON.stringify({
          Version: "2012-10-17",
          Statement: [{
            Sid: "OnlyApprovedHarnessStarters",
            Effect: "Deny",
            Action: ["bedrock-agentcore:InvokeHarness", "bedrock-agentcore:InvokeAgentRuntime"],
            Resource: [harness.harnessArn, `${harness.harnessArn}/harness-endpoint/*`],
            Condition: { ArnNotEquals: { "aws:PrincipalArn": ["<approved role or user ARN>"] } },
          }],
        }, null, 2),
      },
      { kind: "console", title: deny, text: "AWS Organizations → Policies → Service control policies → Create policy → paste the policy → attach it to the account." },
      {
        kind: "terraform",
        title: "Recommended: run it as a governed runtime behind HyperShell admission",
        text: `module "managed_ticket_triage_runtime" {\n  source = "<published module source>//deploy/kits/agentcore-agent?ref=<HyperShell release tag>"\n\n  name_prefix         = "Managed_ticket_triage"\n  container_image_uri = "<agent image URI in Amazon ECR>"\n  gateway             = null\n}`,
      },
    ],
    verify: { kind: "note", text: `Ask a principal you didn't approve to start ${harness.harnessName}: AWS refuses it with AccessDeniedException.` },
    undo: { kind: "cli", text: "aws organizations detach-policy --policy-id <policy ID> --target-id 000000000000" },
  };
}

function productionInventory() {
  // As the API returns it: the Governor reports model endpoints, and the control plane sets each route.
  const role = (name) => `arn:aws:iam::000000000000:role/${name}`;
  const inference = {
    "support-agent-x1y2": {
      executionRoleArn: role("support-agent"),
      inference: { endpoints: [{ variableName: "MODEL_BASE_URL", host: "litellm.example.test" }], route: "HyperShell LiteLLM" },
    },
    "triage-agent-a9b8": { executionRoleArn: role("triage-agent"), inference: { endpoints: [], route: "bedrock" } },
  };
  const runtimes = agents.map((agent) => ({
    ...agent, ...inference[agent.agentRuntimeId], agentRuntimeArn: arn("runtime", agent.agentRuntimeId), agentRuntimeVersion: "1",
    endpoints: [{ agentRuntimeEndpointArn: `${arn("runtime", agent.agentRuntimeId)}/runtime-endpoint/DEFAULT`, id: "DEFAULT", name: "DEFAULT", status: "READY", liveVersion: "1" }],
  }));
  const [support, triage] = runtimes;
  support.workloadIdentityArn = arn("workload-identity", "support-agent-identity");
  triage.workloadIdentityArn = arn("workload-identity", "triage-agent-identity");
  if (state.inventory === "harness") {
    triage.governanceState = "ungoverned";
    triage.governanceGaps = [{
      kind: "entry-boundary",
      summary: "Managed harness starts do not have a resource policy or entry-gateway target.",
      evidence: { present: false, callerRestricted: false },
    }];
  }
  // inventory=callers: a Governor that also reports who can call each agent and which tool gateway it is set to use.
  if (state.inventory === "callers") {
    support.callers = { evaluation: "open", principals: [] };
    triage.callers = {
      evaluation: "listed",
      principals: [
        { principalArn: role("on-call-operator"), route: "direct" },
        { principalArn: role("triage-entry"), route: "entryGateway", gatewayArn: arn("gateway", "triage-entry-p4") },
      ],
    };
    // The support agent's configuration names no gateway; the triage agent's names the tool gateway.
    triage.toolGatewayArns = [arn("gateway", "ticket-tools-m7")];
  }
  if (state.inventory === "governed") {
    triage.callers = {
      evaluation: "listed",
      principals: [{ principalArn: role("approved-caller"), route: "direct" }],
    };
    triage.toolGatewayArns = [arn("gateway", "ticket-tools-m7")];
  }
  const model = (resourceType, resourceId) => ({
    effect: "ALLOW", resourceType, resourceId, resourceArn: `arn:aws:bedrock:us-east-1::${resourceId}`, actions: ["bedrock:InvokeModel"],
  });
  const harnesses = state.inventory === "harness" ? [{
    harnessArn: arn("harness", "managed-triage-h3"),
    harnessId: "managed-triage-h3",
    harnessName: "Managed ticket triage",
    harnessVersion: "3",
    status: "READY",
    executionRoleArn: role("managed-triage-harness"),
    model: { provider: "BEDROCK", modelId: "example.model-large" },
    environment: {
      type: "AGENTCORE_RUNTIME",
      runtimeArn: triage.agentRuntimeArn,
      runtimeId: triage.agentRuntimeId,
      runtimeName: triage.agentRuntimeName,
    },
    endpoints: [{
      harnessEndpointArn: arn("harness-endpoint", "managed-triage-h3/live"),
      name: "live",
      status: "READY",
      liveVersion: "2",
      targetVersion: "3",
    }],
    versions: [{ harnessVersion: "2", status: "READY" }, { harnessVersion: "3", status: "READY" }],
    tools: [
      { type: "AGENTCORE_GATEWAY", name: "ticket tools", resourceArn: arn("gateway", "ticket-tools-m7") },
      { type: "AGENTCORE_BROWSER", name: "browser", resourceArn: arn("browser", "managed-browser-b2") },
      { type: "AGENTCORE_CODE_INTERPRETER", name: "code", resourceArn: arn("code-interpreter", "managed-code-c4") },
    ],
    memory: { type: "AGENTCORE_MEMORY", memoryArn: arn("memory", "managed-triage-memory-m6") },
    hooks: [{ event: "AFTER_INVOCATION", name: "audit", targetType: "SNS", targetArn: arn("hook", "audit-topic") }],
  }] : undefined;
  const result = {
    backendId: production.id,
    // A requested scan that completed (scan=done) is the latest report, a moment ago.
    reportedAt: state.scanReportedAt ?? state.scheduledReportedAt,
    source: state.scanReportedAt === undefined ? "scheduled" : "requested",
    // The recent reports, newest first: the latest and two earlier scheduled scans.
    reports: [
      ...(state.scanReportedAt === undefined ? [] : [{
        reportedAt: state.scanReportedAt, source: "requested", requestId: state.scanRequestId, runtimeCount: 2, gatewayCount: 3, findingCount: 4,
      }]),
      { reportedAt: state.scheduledReportedAt, source: "scheduled", runtimeCount: 2, gatewayCount: 3, findingCount: 4 },
      { reportedAt: ago(65), source: "scheduled", runtimeCount: 2, gatewayCount: 3, findingCount: 4 },
      { reportedAt: ago(125), source: "scheduled", runtimeCount: 2, gatewayCount: 2, findingCount: 3 },
    ],
    inventory: {
      runtimes: state.inventory === "governed" ? [triage] : runtimes,
      ...(harnesses === undefined ? {} : { harnesses }),
      gateways: [
        ...(state.inventory === "governed" ? [] : [{
          gatewayArn: arn("gateway", "support-entry-k2"), gatewayId: "support-entry-k2", name: "support-entry", status: "READY",
          authorizerType: "CUSTOM_JWT", interceptors: [],
          interceptorSlots: { request: { classification: "empty" }, response: { classification: "empty" } },
          ...(state.inventory === "callers" ? { callers: {
            evaluation: "listed",
            subjects: [
              { kind: "jwtAudience", value: "support-portal" },
              { kind: "jwtClient", value: "support-console" },
            ],
          } } : {}),
          targets: [{ targetId: "rt1", name: "support-runtime", status: "READY", targetType: "AGENTCORE_RUNTIME", detail: { kind: "AGENTCORE_RUNTIME", runtimeArn: support.agentRuntimeArn } }],
        }]),
        {
          gatewayArn: arn("gateway", "triage-entry-p4"), gatewayId: "triage-entry-p4", name: "triage-entry", status: "READY",
          authorizerType: "CUSTOM_JWT", interceptors: [{ interceptionPoints: ["REQUEST"], lambdaArn: "arn:aws:lambda:us-east-1:000000000000:function:check" }],
          ...(state.inventory === "callers" ? { callers: { evaluation: "unknown", subjects: [] } } : {}),
          interceptorSlots: state.inventory === "harness" ? {
            request: {
              classification: "customer",
              functionName: "custom-admission-check",
              lambdaArn: "arn:aws:lambda:us-east-1:000000000000:function:custom-admission-check:live",
            },
            response: { classification: "empty" },
          } : {
            request: {
              classification: "hypershell",
              functionName: "hypershell-admission",
              lambdaArn: "arn:aws:lambda:us-east-1:000000000000:function:hypershell-admission:live",
            },
            response: { classification: "empty" },
          },
          targets: [{ targetId: "rt2", name: "triage-runtime", status: "READY", targetType: "AGENTCORE_RUNTIME", detail: { kind: "AGENTCORE_RUNTIME", runtimeArn: triage.agentRuntimeArn } }],
        },
        ...(state.inventory === "callers" ? [{
          gatewayArn: arn("gateway", "audit-entry-r8"), gatewayId: "audit-entry-r8", name: "audit-entry", status: "READY",
          authorizerType: "AWS_IAM", interceptors: [],
          callers: {
            evaluation: "listed",
            subjects: [{ kind: "iamPrincipal", value: role("gateway-operator") }],
          },
          targets: [{ targetId: "rt3", name: "audit-runtime", status: "READY", targetType: "AGENTCORE_RUNTIME", detail: { kind: "AGENTCORE_RUNTIME", runtimeArn: support.agentRuntimeArn } }],
        }] : []),
        {
          gatewayArn: arn("gateway", "ticket-tools-m7"), gatewayId: "ticket-tools-m7", name: "ticket-tools", status: "READY",
          authorizerType: "NONE", interceptors: [], workloadIdentityArn: arn("workload-identity", "ticket-tools-identity"),
          interceptorSlots: {
            request: { classification: "unknown", reason: "The configured request function could not be verified." },
            response: { classification: "unknown", reason: "The configured response function could not be verified." },
          },
          targets: state.inventory === "governed" ? [
            { targetId: "tk1", name: "work-items", status: "READY", targetType: "OPEN_API_SCHEMA", toolCount: 2 },
          ] : [
            // Counted from inline tool definitions; a target whose definitions aren't inline has no count.
            { targetId: "tk1", name: "tickets", status: "READY", targetType: "OPEN_API_SCHEMA", toolCount: 5 },
            { targetId: "tk2", name: "knowledge-search", status: "READY", targetType: "LAMBDA" },
          ],
        },
      ],
      policyEngines: [],
      // One per runtime and gateway (AgentCore creates them), and one no resource uses any more.
      workloadIdentities: [
        { name: "support-agent-identity", workloadIdentityArn: arn("workload-identity", "support-agent-identity") },
        { name: "triage-agent-identity", workloadIdentityArn: arn("workload-identity", "triage-agent-identity") },
        { name: "ticket-tools-identity", workloadIdentityArn: arn("workload-identity", "ticket-tools-identity") },
        { name: "retired-agent-identity", workloadIdentityArn: arn("workload-identity", "retired-agent-identity") },
      ],
      memories: [{ resourceArn: arn("memory", "managed-triage-memory-m6"), resourceId: "managed-triage-memory-m6", name: "Triage memory", status: "ACTIVE" }],
      browsers: [{ resourceArn: arn("browser", "managed-browser-b2"), resourceId: "managed-browser-b2", name: "Research browser", status: "READY" }],
      codeInterpreters: [{ resourceArn: arn("code-interpreter", "managed-code-c4"), resourceId: "managed-code-c4", name: "Analysis sandbox", status: "READY" }],
      credentialProviders: [
        {
          credentialProviderArn: arn("token-vault", "default/oauth2credentialprovider/tickets-oauth"),
          name: "tickets-oauth", type: "OAUTH2", vendor: "CustomOauth2",
          targetRefs: [`${arn("gateway", "ticket-tools-m7")}/target/tk1`],
        },
        // Referenced by nothing on the map, so it is not drawn.
        { credentialProviderArn: arn("token-vault", "default/apikeycredentialprovider/unused"), name: "unused-key", type: "API_KEY", targetRefs: [] },
      ],
      inferenceAccess: [{
        executionRoleArn: role("triage-agent"),
        resources: [
          model("FOUNDATION_MODEL", "example.model-large"),
          model("FOUNDATION_MODEL", "example.model-small"),
          model("INFERENCE_PROFILE", "us.example.model-large"),
        ],
      }],
      findings: [
        { topic: "runtime", code: "runtime.resource-policy.unrestricted", resourceRef: support.agentRuntimeArn, evidence: {} },
        ...(state.inventory === "harness" ? [{
          topic: "runtime",
          code: "runtime.resource-policy.unrestricted",
          resourceRef: triage.agentRuntimeArn,
          evidence: {},
        }] : []),
        {
          topic: "upgrades",
          code: "gateway.interceptor.unapproved",
          resourceRef: arn("gateway", "support-entry-k2"),
          evidence: { expectedInterceptorArn: "arn:aws:lambda:us-east-1:000000000000:function:hypershell-admission:live" },
        },
        ...(state.inventory === "harness" ? [{
          topic: "upgrades",
          code: "gateway.interceptor.unapproved",
          resourceRef: arn("gateway", "triage-entry-p4"),
          evidence: { expectedInterceptorArn: "arn:aws:lambda:us-east-1:000000000000:function:hypershell-admission:live" },
        }] : []),
        { topic: "entry", code: "gateway.authorizer.none", resourceRef: arn("gateway", "ticket-tools-m7"), evidence: {} },
        {
          topic: "upgrades",
          code: "gateway.interceptor.unapproved",
          resourceRef: arn("gateway", "ticket-tools-m7"),
          evidence: { expectedInterceptorArn: "arn:aws:lambda:us-east-1:000000000000:function:hypershell-tools:live" },
        },
      ],
    },
  };
  result.inventory.graphStatus = { status: "reported" };
  result.inventory.graph = governanceGraph(result.inventory);
  if (state.inventory === "graph-absent" || state.inventory === "graph-withheld") {
    delete result.inventory.graph;
    result.inventory.graphStatus = state.inventory === "graph-withheld"
      ? { status: "withheld", reason: "The reported graph references a resource that was not present." }
      : { status: "notReported" };
    result.reports = result.reports.map(({ runtimeCount: _, gatewayCount: __, findingCount: ___, ...report }) => report);
  }
  return result;
}

const registeredAgent = {
  agentId: "deployment-reviewer",
  displayName: "deployment-reviewer",
  assurance: "vouched",
  backend: { id: production.id, type: "agentcore", name: "AgentCore" },
  kind: "Registered agent",
  identityNote: "Shares the identity reported for Customer support agent.",
  governanceState: "bypass",
  instances: { status: "notReported", note: "The backend does not list runtime sessions." },
  lastSeenAt: ago(15),
  launcherArn: arn("runtime", "support-agent-x1y2"),
  owner: "Platform team",
  tools: ["getIssue", "editIssue"],
  definitionHash: `sha256:${"b".repeat(64)}`,
  findingCount: 1,
};
const registeredAgents = new Map([[registeredAgent.agentId, structuredClone(registeredAgent)]]);

const registeredAgentFindings = [{
  topic: "tools",
  code: "agent.shared-runtime.high-privilege",
  resourceRef: registeredAgent.agentId,
  evidence: {
    tools: [
      { name: "createDeployment", action: "write" },
      { name: "legacyAdminTool", action: "unmarked" },
    ],
  },
}];

function graphGovernanceState(graph, nodeId) {
  const states = graph.edges
    .filter((edge) => edge.relation === "starts" && edge.targetNodeId === nodeId)
    .map((edge) => edge.governance.state);
  if (states.every((state) => state === "enforced")) return states.length === 0 ? undefined : "enforced";
  return ["bypass", "notChecked", "failsOpen", "auditOnly"]
    .find((state) => states.includes(state)) ?? states.find((state) => state !== "enforced");
}

function discoveredAgent(node, graph, reportedAt) {
  const instanceCapability = graph.capabilities.find((capability) => capability.name === "instanceInventory");
  return {
    agentId: node.nativeRef ?? node.id,
    displayName: node.displayName,
    assurance: node.identity?.mode ?? "notReported",
    backend: { id: production.id, type: graph.backend.type, name: graph.backend.name },
    kind: node.nativeKind,
    ...(node.identity?.note === undefined ? {} : { identityNote: node.identity.note }),
    status: node.status,
    governanceState: graphGovernanceState(graph, node.id),
    instances: {
      status: instanceCapability?.status ?? "notReported",
      ...(instanceCapability?.note === undefined ? {} : { note: instanceCapability.note }),
    },
    findingCount: relatedAgentGraph(graph, node.id).graph.findings.length,
    lastSeenAt: reportedAt,
  };
}

function relatedAgentGraph(graph, agentId) {
  const nodeIds = new Set([agentId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of graph.edges) {
      if (!nodeIds.has(edge.sourceNodeId) && !nodeIds.has(edge.targetNodeId)) continue;
      for (const relatedId of [edge.sourceNodeId, edge.targetNodeId, edge.governance.checkNodeId]) {
        if (relatedId !== undefined && !nodeIds.has(relatedId)) {
          nodeIds.add(relatedId);
          changed = true;
        }
      }
    }
    for (const finding of graph.findings) {
      if (!finding.nodeIds.some((relatedId) => nodeIds.has(relatedId))) continue;
      for (const relatedId of finding.nodeIds) {
        if (!nodeIds.has(relatedId)) {
          nodeIds.add(relatedId);
          changed = true;
        }
      }
    }
  }
  return {
    graphStatus: { status: "reported" },
    graph: {
      backend: graph.backend,
      capabilities: graph.capabilities,
      nodes: graph.nodes.filter((node) => nodeIds.has(node.id)),
      edges: graph.edges.filter((edge) => nodeIds.has(edge.sourceNodeId) && nodeIds.has(edge.targetNodeId)),
      findings: graph.findings.filter((finding) => finding.nodeIds.some((nodeId) => nodeIds.has(nodeId))),
    },
    runtimes: [],
    gateways: [],
    policyEngines: [],
    workloadIdentities: [],
    findings: [],
  };
}
const scans = [{ backendId: production.id, requestId: "disc-1f2e3d4c", status: "failed", createdAt: ago(60 * 26), failureReason: "The account's agents could not be read." }];

const quantity = (value, unit) => ({ kind: "quantity", value, unit });
const heldRuns = new Map([["run-5c2e9a", {
  runId: "run-5c2e9a",
  agentRef: { agentRuntimeId: "support-agent-x1y2" },
  caller: { userId: user.id },
  requestDigest: "sha256:example",
  differences: [{
    parameter: "budget.usd", requested: quantity("40", "USD"), allowed: quantity("25", "USD"),
    ceiling: quantity("100", "USD"), classification: "exception", approvers: ["tenant-owner"], grant: quantity("40", "USD"),
  }],
  holdExpiresAt: ago(-45),
  state: "held",
}]]);

const activeRunId = "run-7d3b1e";
const supportAgentId = arn("runtime", "support-agent-x1y2");
const runSummaries = [{
  runId: activeRunId,
  agentId: supportAgentId,
  backendId: production.id,
  roleRef: "governed-entry",
  status: "Running",
  startedAt: ago(3),
}, {
  runId: "run-9f4a2c",
  agentId: supportAgentId,
  backendId: production.id,
  roleRef: "governed-entry",
  status: "Succeeded",
  result: "done",
  startedAt: ago(12),
}, {
  runId: "run-7a3d1f",
  agentId: "triage-agent-a9b8",
  backendId: production.id,
  roleRef: "triage-reviewer",
  status: "Failed",
  result: "refused",
  startedAt: ago(30),
}, {
  runId: "run-5c2e9a",
  agentId: supportAgentId,
  backendId: production.id,
  roleRef: "support-reviewer",
  status: "Pending",
  result: "held",
  startedAt: ago(45),
}];
const runDetails = new Map(runSummaries.map((run) => [run.runId, {
  ...run,
  canStop: run.runId === activeRunId,
  connections: run.runId === activeRunId ? [{ id: boundConnectionId }] : [],
  admission: run.result === "held"
    ? { decision: "held", reason: "This run is waiting for approval." }
    : run.result === "refused"
      ? { decision: "refused", reason: "This run was refused." }
      : { decision: "allowed" },
  runToken: {},
  approvals: run.result === "held" ? [{ state: "held", runId: run.runId }] : [],
  outputs: run.result === "done" ? [{
    name: "summary",
    mediaType: "text/plain",
  }] : [],
  artifactAccessRequests: [],
}]));
function resetActiveRun() {
  const run = runDetails.get(activeRunId);
  Object.assign(run, { canStop: true, status: "Running" });
  delete run.stop;
}
const testRunRequests = new Map();
// The tools each test run asked for, as the request named them.
const testRunTools = new Map();
// What each test run asked for: its prompt and spend cap.
const testRunInputs = new Map();
const toolCallEvent = (eventId, effect, reason, status) => ({
  eventId,
  sequence: 1,
  eventType: "toolCall",
  occurredAt: ago(11),
  toolCall: {
    toolName: "issues.read",
    decision: { effect, reason },
    outcome: { status },
  },
});
const runEvents = new Map([
  ["run-9f4a2c", [toolCallEvent("event-4d7e1b", "allow", "The tool is in the run envelope.", "succeeded")]],
  ["run-5c2e9a", [toolCallEvent("event-9a1b3c", "ask", "This call needs approval.", "notExecuted")]],
]);

const state = {
  backends: "one",
  enrollment: undefined,
  enrollmentOverride: undefined,
  inventory: "reported",
  lastConnectionRequest: undefined,
  connections: "empty",
  connectionDeletionStarted: false,
  delegatedConnection: undefined,
  authorizationOutcome: "waiting",
  scheduledReportedAt: ago(5.5),
};
const codes = new Map();

function enrollmentState() {
  if (state.enrollment === undefined) return undefined;
  if (state.enrollmentOverride) return state.enrollmentOverride;
  return STEPS[Math.min(STEPS.length - 1, Math.floor((Date.now() - state.enrollment.createdAt) / stepMs))];
}

function backendList() {
  const items = state.backends === "empty" ? [] : state.backends === "two" ? [production, staging] : [production];
  const enrolled = enrollmentState();
  if (enrolled && enrolled !== "pending") items.push(staging);
  return {
    // As the API does: the display name is the backend ID, and the name is the identity it registered with.
    items: items.map((backend) => ({
      apiVersion: "v0",
      metadata: { id: backend.id, createdAt: ago(60 * 24 * 3) },
      spec: {
        displayName: backend.id,
        encryptionKeys: [connectionVector.publicKey],
        capabilities: {
          driver: { kind: backend.id === staging.id ? "openshell" : "agentcore" },
          connectionKinds: backend.id === staging.id ? [] : [{
            kind: "jira",
            modes: ["service", "delegated"],
            tools: [
              { name: "searchIssues", action: "read" },
              { name: "getIssue", action: "read" },
              { name: "editIssue", action: "write" },
            ],
            secretFields: ["clientId", "clientSecret"],
            parameters: [{ name: "cloudId", description: "The Jira site's cloud ID.", format: "uuid" }],
            defaultScopes: {
              service: ["read:jira-work", "write:jira-work"],
              delegated: ["read:jira-work", "write:jira-work", "read:jira-user", "offline_access"],
            },
            delegatedAuthorization: { owner: "backend", scopes: ["read:jira-work", "write:jira-work", "read:jira-user", "offline_access"] },
          }],
        },
      },
    })),
    identities: items.map((backend) => ({ backendId: backend.id, backendIdentity: backend.name })),
    inventories: items.flatMap((backend) => backend.id === production.id || enrolled === "discovered"
      ? [{ backendId: backend.id, reportedAt: ago(5.5), source: "requested" }]
      : []),
    // What each Governor's last heartbeat reported about itself.
    heartbeats: items.map((backend) => ({ backendId: backend.id, lastHeartbeatAt: ago(0.2), governorVersion: "v0.1.4", profile: backend.profile })),
  };
}

function enrollmentView() {
  const current = enrollmentState() ?? "pending";
  const view = { enrollmentId, state: current, expiresAt: new Date(state.enrollment?.expiresAt ?? Date.now()).toISOString() };
  if (current === "pending") return view;
  return {
    ...view,
    backend: {
      id: staging.id, registeredAt: ago(1),
      ...(current === "online" || current === "discovered" ? { lastHeartbeatAt: ago(0.1) } : {}),
      ...(current === "discovered" ? { inventoryReportedAt: ago(0) } : {}),
    },
  };
}

async function body(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function handle(request, response) {
  const url = new URL(request.url ?? "/", issuer);
  const send = (status, value) => {
    response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify(value));
  };
  const route = `${request.method} ${url.pathname}`;

  // Identity provider: sign in as the example user at once, no password.
  if (route === "GET /.well-known/openid-configuration") {
    return send(200, { issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token` });
  }
  if (route === "GET /authorize") {
    const redirect = new URL(url.searchParams.get("redirect_uri") ?? "");
    const code = randomUUID();
    codes.set(code, { nonce: url.searchParams.get("nonce"), clientId: url.searchParams.get("client_id") });
    redirect.searchParams.set("code", code);
    redirect.searchParams.set("state", url.searchParams.get("state") ?? "");
    response.writeHead(302, { location: redirect.toString() });
    return response.end();
  }
  if (route === "POST /token") {
    const form = new URLSearchParams(await body(request));
    const grant = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    if (!grant) return send(400, { error: "invalid_grant" });
    const now = Math.floor(Date.now() / 1000);
    return send(200, {
      id_token: token({ iss: issuer, aud: grant.clientId, sub: user.id, nonce: grant.nonce, exp: now + 600, name: user.name, email: user.email }),
    });
  }

  // API.
  if (route === "POST /__state") {
    for (const [key, value] of url.searchParams) {
      if (key === "backends") state.backends = value;
      if (key === "enrollment") state.enrollmentOverride = value;
      if (key === "inventory") state.inventory = value;
      if (key === "agents" && value === "reset") {
        for (const requestId of testRunRequests.keys()) {
          runDetails.delete(requestId);
          runEvents.delete(requestId);
        }
        testRunRequests.clear();
        testRunTools.clear();
        testRunInputs.clear();
        for (let index = runSummaries.length - 1; index >= 0; index -= 1) {
          if (runSummaries[index].runId.startsWith("test-run-")) runSummaries.splice(index, 1);
        }
        registeredAgents.clear();
        registeredAgents.set(registeredAgent.agentId, structuredClone(registeredAgent));
      }
      if (key === "runs" && value === "reset") resetActiveRun();
      if (key === "runs" && value === "revoked") {
        const run = runDetails.get(activeRunId);
        run.canStop = false;
        run.stop = {
          state: "revoked",
          requestedBy: { id: user.id },
          reason: "No longer needed.",
          requestedAt: ago(0),
        };
      }
      if (key === "testRun" && (value === "materialized" || value === "done")) {
        for (const request of testRunRequests.values()) {
          const summary = {
            runId: request.requestId,
            agentId: request.agentId,
            backendId: production.id,
            startedBy: { kind: "person", id: user.id },
            status: "Running",
            startedAt: new Date().toISOString(),
          };
          const done = value === "done";
          const tools = testRunTools.get(request.requestId) ?? [];
          if (done) summary.status = "completed";
          runDetails.set(request.requestId, {
            ...summary,
            canStop: !done,
            connections: [],
            admission: { decision: "allowed" },
            // As the API returns it: the run token is empty, and the test run carries what the owner asked for.
            runToken: {},
            testRun: {
              ...testRunInputs.get(request.requestId),
              tools,
              expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
            },
            approvals: [],
            outputs: done ? [{ name: "answer", mediaType: "text/plain" }] : [],
            artifactAccessRequests: [],
          });
          // A finished run: one granted call allowed, one call outside its tools refused, and what the model cost.
          runEvents.set(request.requestId, done ? [
            { eventId: "usage-1", sequence: 1, eventType: "modelUsage", occurredAt: ago(1), modelUsage: { model: "example-model", cost: { amount: 0.01, currency: "USD" } } },
            // The gateway's own verdicts on the run's calls.
            { ...toolCallEvent("gateway-call-1", "allow", "The tool is in the run's tools.", "forwarded"), sequence: 2, toolCall: { toolName: tools[0] ?? "getIssue", source: "gateway", decision: { effect: "allow", reason: "The tool is in the run's tools." }, outcome: { status: "forwarded" } } },
            { ...toolCallEvent("gateway-call-2", "deny", "Not in this run's tools.", "notExecuted"), sequence: 3, toolCall: { toolName: "searchIssues", source: "gateway", decision: { effect: "deny", reason: "Not in this run's tools." }, outcome: { status: "notExecuted" } } },
            { eventId: "usage-2", sequence: 4, eventType: "modelUsage", occurredAt: ago(0), modelUsage: { model: "example-model", cost: { amount: 0.02, currency: "USD" } } },
            // The agent's answer, in two ordered parts.
            { eventId: "answer-1", sequence: 5, eventType: "answer", occurredAt: ago(0), answer: { text: "You have 2 open items:\n", part: 1, parts: 2 } },
            { eventId: "answer-2", sequence: 6, eventType: "answer", occurredAt: ago(0), answer: { text: "• Example item one\n• Example item two", part: 2, parts: 2 } },
          ] : []);
          if (!runSummaries.some((item) => item.runId === request.requestId)) runSummaries.unshift(summary);
          else Object.assign(runSummaries.find((item) => item.runId === request.requestId), summary);
          Object.assign(request, { phase: "Running", runId: request.requestId });
        }
      }
      if (key === "connections" && value === "reset") {
        state.lastConnectionRequest = undefined;
        state.connections = "empty";
        state.connectionDeletionStarted = false;
        state.delegatedConnection = undefined;
        state.authorizationOutcome = "waiting";
      }
      if (key === "connections" && value === "existing") {
        state.connections = "existing";
        state.connectionDeletionStarted = false;
      }
      if (key === "connections" && value === "pending") {
        state.connections = "pending";
        state.connectionDeletionStarted = false;
      }
      if (key === "connections" && value === "failed") {
        state.connections = "failed";
        state.connectionDeletionStarted = false;
      }
      if (key === "connections" && value === "delegated") {
        state.connections = "delegated";
        state.delegatedConnection = { displayName: "Jira OAuth app" };
      }
      if (key === "authorization") state.authorizationOutcome = value;
      if (key === "scans" && value === "reset") {
        scans.splice(0, scans.length - 1);
        state.scanStart = "accepted";
        state.scanReportedAt = undefined;
        state.scanRequestId = undefined;
        state.scheduledReportedAt = ago(5.5);
      }
      // scan=<status> moves the newest requested scan on, as its Governor would; scanStart=refused makes the
      // next request to start one fail.
      if (key === "scan" && scans.length > 1) {
        scans[0].status = value;
        if (value === "failed") scans[0].failureReason = "The account's agents could not be read.";
        if (value === "done") {
          scans[0].inventoryReportedAt = ago(0);
          state.scanReportedAt = scans[0].inventoryReportedAt;
          state.scanRequestId = scans[0].requestId;
        }
      }
      if (key === "scanStart") state.scanStart = value;
    }
    return send(200, { backends: state.backends, enrollment: enrollmentState() ?? null });
  }
  if (route === "POST /api/v1/auth/token") {
    const now = Math.floor(Date.now() / 1000);
    return send(200, { access_token: token({ user_id: user.id, tenant_id: user.tenant, exp: now + 3600 }), token_type: "Bearer", expires_in: 3600 });
  }
  if (route === "GET /__connection-request") {
    return state.lastConnectionRequest === undefined
      ? send(404, { error: "not_found" })
      : send(200, state.lastConnectionRequest);
  }
  if (request.method === "GET") await new Promise((resolve) => setTimeout(resolve, delayMs));
  if (route === "GET /api/v1/backends") return send(200, backendList());
  if (route === "GET /api/v1/connections") {
    const connection = (id, displayName, phase = "Active", authorization = { mode: "service" }, details = {}) => ({
      apiVersion: "v0",
      kind: "Connection",
      metadata: { id, createdAt: ago(30), generation: 1, resourceVersion: "1" },
      spec: {
        displayName,
        connectionKind: "jira",
        name: displayName.toLowerCase().replaceAll(" ", "-"),
        backendRef: { id: production.id },
        authorization,
        ...(details.parameters ? { parameters: details.parameters } : {}),
      },
      status: {
        observedGeneration: 1,
        conditions: phase === "Failed"
          ? [{ reason: "ProviderRefused", message: "The account was refused." }]
          : phase === "Active"
            ? [{ message: "The connection is set up." }]
            : [],
        phase,
        ...(details.authorizationCallbackUrl ? { authorizationCallbackUrl: details.authorizationCallbackUrl } : {}),
      },
    });
    return state.connections === "existing"
      ? send(200, {
          items: [
            connection(deletableConnectionId, "Work items", state.connectionDeletionStarted ? "Revoking" : "Active"),
            connection(boundConnectionId, "Release notes"),
          ],
          inUseConnectionIds: [boundConnectionId],
        })
      : state.connections === "delegated"
        ? send(200, {
            items: [connection(
              delegatedConnectionId,
              state.delegatedConnection?.displayName ?? "Jira OAuth app",
              "AwaitingAuthorization",
              { mode: "delegated", subjectRef: user.id },
              { authorizationCallbackUrl: "https://identity.example.test/oauth/callback/provider-1" },
            )],
            inUseConnectionIds: [],
          })
      : state.connections === "pending"
        ? send(200, { items: [connection(deletableConnectionId, "Work items", "Provisioning")], inUseConnectionIds: [] })
      : state.connections === "failed"
        ? send(200, { items: [connection(
            delegatedConnectionId,
            "Jira OAuth app",
            "Failed",
            { mode: "delegated", subjectRef: user.id },
            { parameters: { cloudId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" } },
          )], inUseConnectionIds: [] })
        : send(200, { items: [], inUseConnectionIds: [] });
  }
  if (route === "POST /api/v1/connections") {
    const requestBody = JSON.parse(await body(request) || "{}");
    state.lastConnectionRequest = requestBody;
    if (requestBody.authorization?.mode === "delegated") {
      state.delegatedConnection = requestBody;
      state.connections = "delegated";
    }
    return send(201, {
      apiVersion: "v0",
      kind: "Connection",
      metadata: { id: randomUUID(), createdAt: new Date().toISOString(), generation: 1, resourceVersion: "1" },
      spec: {
        displayName: requestBody.displayName,
        connectionKind: requestBody.connectionKind,
        name: requestBody.name,
        parameters: requestBody.parameters,
        backendRef: { id: requestBody.backendId },
        authorization: requestBody.authorization,
      },
      status: { observedGeneration: 0, conditions: [], phase: "Unverified" },
    });
  }
  const authorization = url.pathname.match(/^\/api\/v1\/connections\/([^/]+)\/authorization-requests(?:\/([^/:]+))?$/u);
  if (authorization && request.method === "POST" && authorization[2] === undefined) {
    return send(201, {
      authorizationRequestId,
      resourceVersion: "1",
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
  }
  if (authorization && request.method === "GET" && authorization[2] === authorizationRequestId) {
    return send(200, {
      metadata: { id: authorizationRequestId, resourceVersion: "1" },
      status: { phase: "Pending", conditions: [] },
    });
  }
  const confirmation = url.pathname.match(/^\/api\/v1\/connections\/([^/]+)\/authorization-requests\/([^/]+):confirm$/u);
  if (confirmation && request.method === "POST") {
    response.writeHead(204, { "cache-control": "no-store" });
    return response.end();
  }
  const connection = url.pathname.match(/^\/api\/v1\/connections\/([^/]+)$/u);
  if (connection && request.method === "GET") {
    const id = decodeURIComponent(connection[1]);
    if (id !== delegatedConnectionId || state.connections !== "delegated") return send(404, { reason: "Not found." });
    const failed = state.authorizationOutcome === "different";
    const phase = state.authorizationOutcome === "success" ? "Active" : failed ? "Failed" : "AwaitingAuthorization";
    return send(200, {
      metadata: { id },
      spec: {
        displayName: state.delegatedConnection?.displayName ?? "Jira OAuth app",
        connectionKind: "jira",
        name: "jira-oauth-app",
        backendRef: { id: production.id },
        authorization: { mode: "delegated", subjectRef: user.id },
      },
      status: {
        phase,
        conditions: failed ? [{ message: "You approved with a different account than the one you signed in with" }] : [],
      },
    });
  }
  if (connection && request.method === "DELETE") {
    const id = decodeURIComponent(connection[1]);
    if (id === boundConnectionId) return send(409, { reason: "This connection cannot be deleted because agents are using it." });
    if (id !== deletableConnectionId || state.connections !== "existing") return send(404, { reason: "Not found." });
    state.connectionDeletionStarted = true;
    return send(202, {
      metadata: { id },
      spec: { displayName: "Work items", connectionKind: "jira", backendRef: { id: production.id } },
      status: { phase: "Revoking" },
    });
  }
  const inventory = url.pathname.match(/^\/api\/v1\/backends\/([^/]+)\/inventory$/u);
  if (inventory && request.method === "GET") {
    // inventory=unreadable: the report exists and cannot be read just now.
    if (state.inventory === "unreadable") return send(503, { error: "unavailable" });
    return decodeURIComponent(inventory[1]) === production.id && state.backends !== "empty" && state.inventory !== "none"
      ? send(200, productionInventory())
      : send(404, { error: "not_found" });
  }
  const discovery = url.pathname.match(/^\/api\/v1\/backends\/([^/]+)\/discovery-requests(?:\/([^/]+))?$/u);
  if (discovery && request.method === "POST") {
    if (state.scanStart === "refused") return send(503, { error: "unavailable" });
    const scan = { backendId: decodeURIComponent(discovery[1]), requestId: `disc-${randomUUID().slice(0, 8)}`, status: "pending", createdAt: ago(0) };
    scans.unshift(scan);
    return send(202, { requestId: scan.requestId, status: scan.status });
  }
  if (discovery && discovery[2]) {
    const scan = scans.find((item) => item.requestId === discovery[2]);
    return send(200, scan ? { ...scan, backendId: undefined } : { requestId: discovery[2], status: "done", inventoryReportedAt: ago(0) });
  }
  if (discovery && request.method === "GET") {
    const backendId = decodeURIComponent(discovery[1]);
    return send(200, { items: scans.filter((scan) => scan.backendId === backendId).map(({ backendId: _, ...scan }) => scan) });
  }
  if (route === "GET /api/v1/agents") {
    const view = productionInventory();
    const graph = view.inventory.graph;
    return send(200, {
      items: view.inventory.runtimes,
      agentItems: [
        ...graph.nodes.filter((node) => node.role === "agent").map((node) => discoveredAgent(node, graph, view.reportedAt)),
        ...registeredAgents.values(),
      ],
    });
  }
  if (route === "POST /api/v1/agents") {
    const requestBody = JSON.parse(await body(request) || "{}");
    const view = productionInventory();
    const graph = view.inventory.graph;
    const launcher = graph.nodes.find((node) => node.role === "agent" && (
      node.id === requestBody.launcherArn || node.nativeRef === requestBody.launcherArn
    ));
    const saved = {
      ...requestBody,
      assurance: "vouched",
      kind: "Registered agent",
      ...(launcher === undefined ? {} : {
        backend: { id: production.id, type: graph.backend.type, name: graph.backend.name },
        identityNote: `Shares the identity reported for ${launcher.displayName}.`,
        governanceState: graphGovernanceState(graph, launcher.id),
        instances: {
          status: graph.capabilities.find(({ name }) => name === "instanceInventory")?.status ?? "notReported",
          note: graph.capabilities.find(({ name }) => name === "instanceInventory")?.note,
        },
      }),
      findingCount: 0,
    };
    registeredAgents.set(saved.agentId, saved);
    return send(201, saved);
  }
  const agentTestRun = url.pathname.match(/^\/api\/v1\/agents\/([^/]+)\/test-runs$/u);
  if (agentTestRun && request.method === "POST") {
    const agentId = decodeURIComponent(agentTestRun[1]);
    const input = JSON.parse(await body(request) || "{}");
    const requestId = "test-run-1";
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const view = { requestId, agentId, phase: "Pending", expiresAt };
    testRunRequests.set(requestId, view);
    testRunTools.set(requestId, Array.isArray(input?.tools) ? input.tools : []);
    testRunInputs.set(requestId, { prompt: String(input?.prompt ?? ""), spendCap: input?.spendCap ?? { amount: "1.00", currency: "USD" } });
    return send(202, view);
  }
  const testRun = url.pathname.match(/^\/api\/v1\/test-runs\/([^/]+)$/u);
  if (testRun && request.method === "GET") {
    const view = testRunRequests.get(decodeURIComponent(testRun[1]));
    return view === undefined ? send(404, { error: "not_found" }) : send(200, view);
  }
  const agent = url.pathname.match(/^\/api\/v1\/agents\/([^/]+)$/u);
  if (agent && request.method === "PATCH") {
    const agentId = decodeURIComponent(agent[1]);
    const current = registeredAgents.get(agentId);
    if (current === undefined) return send(404, { error: "not_found" });
    const requestBody = JSON.parse(await body(request) || "{}");
    const saved = { ...current, tools: requestBody.tools };
    registeredAgents.set(agentId, saved);
    return send(200, saved);
  }
  if (agent && request.method === "DELETE") {
    const agentId = decodeURIComponent(agent[1]);
    if (!registeredAgents.delete(agentId)) return send(404, { error: "not_found" });
    response.writeHead(204, { "cache-control": "no-store" });
    return response.end();
  }
  if (agent && request.method === "GET") {
    const agentId = decodeURIComponent(agent[1]);
    const registration = registeredAgents.get(agentId);
    if (registration !== undefined) {
      const view = productionInventory();
      const graph = view.inventory.graph;
      const launcher = graph.nodes.find((node) => node.role === "agent" && (
        node.id === registration.launcherArn || node.nativeRef === registration.launcherArn
      ));
      return send(200, {
        ...(launcher === undefined
          ? { runtimes: [], gateways: [], policyEngines: [], workloadIdentities: [], findings: [] }
          : relatedAgentGraph(graph, launcher.id)),
        agent: registration,
        findings: agentId === registeredAgent.agentId ? registeredAgentFindings : [],
      });
    }
    const view = productionInventory();
    const graph = view.inventory.graph;
    const node = graph.nodes.find((item) => item.role === "agent" && (
      item.id === agentId || item.nativeRef === agentId || item.nativeRef?.endsWith(`/${agentId}`)
    ));
    return node
      ? send(200, { agent: discoveredAgent(node, graph, view.reportedAt), ...relatedAgentGraph(graph, node.id) })
      : send(404, { error: "not_found" });
  }
  if (route === "POST /api/v1/enrollments") {
    state.enrollment = { createdAt: Date.now(), expiresAt: Date.now() + 60 * 60_000 };
    return send(201, { enrollmentId, code: `${enrollmentId}.Zml4dHVyZS1jb2RlLW9ubHk`, expiresAt: new Date(state.enrollment.expiresAt).toISOString() });
  }
  if (route === `GET /api/v1/enrollments/${enrollmentId}`) return send(200, enrollmentView());
  if (route === "GET /api/v1/runs") {
    const filters = {
      agent: url.searchParams.get("agent"),
      backend: url.searchParams.get("backend"),
      status: url.searchParams.get("status"),
      role: url.searchParams.get("role"),
    };
    const items = runSummaries.filter((run) =>
      (filters.agent === null || run.agentId === filters.agent) &&
      (filters.backend === null || run.backendId === filters.backend) &&
      (filters.status === null || run.status === filters.status) &&
      (filters.role === null || run.roleRef === filters.role));
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const offset = Number(url.searchParams.get("cursor") ?? 0);
    const page = items.slice(offset, offset + limit);
    return send(200, {
      items: page,
      ...(items.length > offset + limit ? { nextCursor: String(offset + limit) } : {}),
    });
  }
  const recordedRun = url.pathname.match(/^\/api\/v1\/runs\/([^/]+)(\/events)?$/u);
  if (recordedRun && request.method === "GET") {
    const runId = decodeURIComponent(recordedRun[1]);
    const run = runDetails.get(runId);
    if (run === undefined) return send(404, { error: "not_found" });
    return recordedRun[2]
      ? send(200, { items: runEvents.get(runId) ?? [] })
      : send(200, run);
  }
  const stopRun = url.pathname.match(/^\/api\/v1\/runs\/([^/]+)\/stop$/u);
  if (stopRun && request.method === "POST") {
    const runId = decodeURIComponent(stopRun[1]);
    const run = runDetails.get(runId);
    if (run === undefined) return send(404, { error: "not_found" });
    const reason = JSON.parse(await body(request) || "{}").reason?.trim();
    if (!reason) return send(400, { error: "invalid_request" });
    run.canStop = false;
    run.stop = {
      state: "stopping",
      requestedBy: { id: user.id },
      reason,
      requestedAt: ago(0),
    };
    response.writeHead(204, { "cache-control": "no-store" });
    return response.end();
  }
  if (route === "GET /api/v1/held-runs") return send(200, { items: [...heldRuns.values()].filter((run) => run.state === "held") });
  const held = url.pathname.match(/^\/api\/v1\/held-runs\/([^/]+)(\/decision)?$/u);
  if (held) {
    const run = heldRuns.get(decodeURIComponent(held[1]));
    if (!run) return send(404, { error: "not_found" });
    if (held[2] && request.method === "POST") {
      const { decision } = JSON.parse(await body(request) || "{}");
      Object.assign(run, { state: decision, decision, decidedAt: new Date().toISOString() });
    }
    return send(200, run);
  }
  return send(404, { error: "not_found" });
}

for (let waited = 0; !(existsSync(keyPath) && existsSync(certPath)); waited += 1) {
  if (waited === 240) throw new Error(`no TLS certificate at ${certPath}`);
  await new Promise((resolve) => setTimeout(resolve, 500));
}
const tls = { key: readFileSync(keyPath), cert: readFileSync(certPath) };
createServer(tls, (request, response) => {
  handle(request, response).catch(() => {
    response.writeHead(500);
    response.end();
  });
}).listen(port, host, () => console.log(`fixture API and sign-in on ${issuer}`));

if (jiraPort > 0) {
  createServer(tls, (request, response) => {
    if (request.method === "GET" && request.url === "/_edge/tenant_info") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({ cloudId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" }));
      return;
    }
    response.writeHead(404).end();
  }).listen(jiraPort, host, () => console.log(`fixture Jira discovery on ${jiraPort}`));
}
