import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { BackendInventoryView } from "@/lib/backend-detail.ts";

import { BackendGovernorFacts, BackendInventoryTables, BackendScans, BackendTabs } from "./backend-detail";

const runtimeArn = "arn:example:runtime/support";
const view: BackendInventoryView = {
  backendId: "b1",
  reportedAt: "2026-12-07T21:10:00Z",
  source: "scheduled",
  inventory: {
    runtimes: [{
      agentRuntimeArn: runtimeArn,
      agentRuntimeId: "support-a1",
      agentRuntimeName: "Support agent",
      status: "READY",
      endpoints: [],
      governanceState: "ungoverned",
      governanceGaps: [{ summary: "One." }, { summary: "Two." }],
    }],
    gateways: [{
      gatewayArn: "arn:example:gateway/entry",
      gatewayId: "entry-1",
      name: "entry",
      status: "READY",
      authorizerType: "CUSTOM_JWT",
      targets: [{ targetId: "t1", name: "support", status: "READY", targetType: "AGENTCORE_RUNTIME", detail: { kind: "AGENTCORE_RUNTIME", runtimeArn } }],
      interceptors: [],
    }],
    findings: [{ topic: "entry", code: "runtime-public", resourceRef: runtimeArn, evidence: {} }],
  },
};

const cells = (row: HTMLElement) => within(row).getAllByRole("cell").map((cell) => cell.textContent);

describe("backend detail", () => {
  it("links the Inventory and Governor tabs, marking the current one, with the inventory count", () => {
    render(<BackendTabs backendId="b 1" current="governor" inventoryCount={3} />);
    const tabs = screen.getByRole("navigation", { name: "Backend sections" });
    expect(within(tabs).getByRole("link", { name: "Inventory 3" })).toHaveAttribute("href", "/backends/b%201?tab=inventory");
    expect(within(tabs).getByRole("link", { name: "Governor" })).toHaveAttribute("aria-current", "page");
    expect(within(tabs).queryByRole("link", { name: /Map|Findings/u })).toBeNull();
  });

  it("shows where each agent's model calls go: the route, the endpoint and the Bedrock models its role may call", () => {
    const roleArn = "arn:example:role/support";
    const runtime = view.inventory.runtimes[0]!;
    const withInference: BackendInventoryView = {
      ...view,
      inventory: {
        ...view.inventory,
        runtimes: [
          {
            ...runtime,
            executionRoleArn: roleArn,
            inference: { endpoints: [{ variableName: "MODEL_URL", host: "litellm.example.test" }], route: "HyperShell LiteLLM" },
          },
          { ...runtime, agentRuntimeId: "older-a1", agentRuntimeName: "Older agent" },
        ],
        inferenceAccess: [{
          executionRoleArn: roleArn,
          resources: [{ effect: "ALLOW", resourceType: "FOUNDATION_MODEL", resourceId: "model-a", resourceArn: "arn:example:model-a" }],
        }],
      },
    };
    render(<BackendInventoryTables view={withInference} backendName="example-account" />);
    const table = screen.getByRole("table", { name: "Inference" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent))
      .toEqual(["Agent", "Route", "Model endpoint", "Bedrock access"]);
    const [current, older] = within(table).getAllByRole("row").slice(1);
    expect(cells(current!)).toEqual(["SASupport agentsupport-a1", "HyperShell LiteLLM", "litellm.example.test", "1 model"]);
    expect(within(current!).getByText("1 model")).toHaveAttribute("title", "model-a");
    expect(cells(older!)).toEqual(["OAOlder agentolder-a1", "Not reported", "Not reported", "None"]);
  });

  it("lists agents, gateways and tool targets with only the columns the inventory reports", () => {
    render(<BackendInventoryTables view={view} backendName="example-account" />);
    const agents = screen.getByRole("table", { name: "Agents" });
    expect(within(agents).getAllByRole("columnheader").map((cell) => cell.textContent))
      .toEqual(["Agent", "Backend", "Coverage", "Open findings"]);
    const agent = within(agents).getAllByRole("row")[1]!;
    expect(within(agent).getByRole("link", { name: "Support agent" })).toHaveAttribute("href", "/agents/support-a1");
    expect(cells(agent)).toEqual(["SASupport agentsupport-a1", "example-account", "Not governed2 gaps", "1"]);

    const gateways = screen.getByRole("table", { name: "Gateways" });
    expect(within(gateways).getAllByRole("columnheader").map((cell) => cell.textContent))
      .toEqual(["Gateway", "Role", "Configuration", "State"]);
    expect(cells(within(gateways).getAllByRole("row")[1]!))
      .toEqual(["Eentryentry-1", "Entry", "Token sign-in · 1 target · no interceptor", "Ready"]);
    expect(within(gateways).getByText("Token sign-in · 1 target · no interceptor"))
      .toHaveAttribute("title", "Authorizer type: CUSTOM_JWT");

    const targets = screen.getByRole("table", { name: "Tool targets" });
    expect(within(targets).getAllByRole("columnheader").map((cell) => cell.textContent))
      .toEqual(["Target", "Behind gateway", "State"]);
    expect(cells(within(targets).getAllByRole("row")[1]!)).toEqual(["SsupportAgent runtime", "entry", "Ready"]);

    for (const absent of ["Owner", "Envelope", "Tools"]) expect(screen.queryByRole("columnheader", { name: absent })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says plainly when a section has nothing to list", () => {
    render(<BackendInventoryTables view={{ ...view, inventory: { runtimes: [], gateways: [], findings: [] } }} backendName="example-account" />);
    expect(screen.getByText("No agents were found in this backend.")).toBeInTheDocument();
    expect(screen.getByText("No agents, so no model calls to show.")).toBeInTheDocument();
    expect(screen.getByText("No gateways were found in this backend.")).toBeInTheDocument();
    expect(screen.getByText("No tool targets were found in this backend.")).toBeInTheDocument();
  });

  it("summarizes the Governor with only the facts the control plane has", () => {
    render(<BackendGovernorFacts
      now={Date.parse("2026-12-07T21:10:12Z")}
      apiVersion="v0"
      lastHeartbeatAt="2026-12-07T21:10:00Z"
      registeredAt="2026-12-04T09:00:00Z"
    />);
    expect(screen.getByText("Contract").nextSibling).toHaveTextContent("governor/v0");
    expect(screen.getByText("Connection").nextSibling).toHaveTextContent("Outbound only");
    expect(screen.getByText("Heartbeat").nextSibling).toHaveTextContent("12 s ago");
    expect(screen.getByText("Enrolled").nextSibling).toHaveTextContent("Dec 4");
    for (const absent of ["Governor", "Profile"]) expect(screen.queryByText(absent, { exact: true })).toBeNull();
  });

  it("lists scans newest first, and says when there are none", () => {
    render(<BackendScans latest={view} requests={[{ requestId: "r1", status: "failed", createdAt: "2026-12-07T22:00:00Z", failureReason: "The account could not be read." }]} />);
    const scans = screen.getByRole("table", { name: "Scans" });
    expect(within(scans).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["When", "Trigger", "Result", "Detail"]);
    const rows = within(scans).getAllByRole("row").slice(1).map(cells);
    expect(rows).toEqual([
      ["Dec 7 22:00", "Requested", "Failed", "The account could not be read."],
      ["Dec 7 21:10", "Schedule", "Completed", "1 runtime, 1 gateway"],
    ]);
  });

  it("says plainly when there are no scans yet", () => {
    render(<BackendScans latest={undefined} requests={[]} />);
    expect(screen.getByText("No scans yet. Use Scan now to ask the Governor for one.")).toBeInTheDocument();
  });
});
