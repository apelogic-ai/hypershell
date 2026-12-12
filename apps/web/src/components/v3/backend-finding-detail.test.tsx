import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { BackendInventoryView } from "@/lib/backend-detail.ts";

import { BackendFindingDetail, findingDetailHref } from "./backend-finding-detail";
import { BackendFindings } from "./backend-findings";

const view: BackendInventoryView = {
  backendId: "backend one",
  reportedAt: "2026-12-12T18:30:00Z",
  source: "scheduled",
  inventory: {
    graphStatus: { status: "reported" },
    graph: {
      backend: { type: "future-backend", name: "Future backend" },
      capabilities: [{ name: "toolRequests", status: "supported" }],
      nodes: [
        {
          id: "agent:review",
          role: "agent",
          displayName: "Review agent",
          nativeKind: "Agent template",
          nativeRef: "arn:example:runtime/review",
        },
        {
          id: "gateway:tools",
          role: "toolGateway",
          displayName: "Tool gateway",
          nativeKind: "Gateway",
        },
      ],
      edges: [],
      findings: [{
        code: "future_finding",
        severity: "futureSeverity",
        summary: "The driver reported a future condition.",
        capability: "toolRequests",
        nodeIds: ["agent:review", "gateway:tools"],
        fix: "Apply the driver's exact remediation.",
        evidence: {
          policyMode: "LOG_ONLY",
          attempts: 3,
          checked: true,
          affectedTools: ["jira.search", "jira.edit"],
          detail: { source: "driver" },
        },
      }],
    },
    runtimes: [],
    gateways: [],
    findings: [],
  },
};

describe("backend finding detail", () => {
  it("links a finding to its exact report", () => {
    expect(findingDetailHref(view, 0)).toBe(
      "/backends/backend%20one/findings/0?report=2026-12-12T18%3A30%3A00Z",
    );
  });

  it("opens the selected list item from the report that rendered it", () => {
    render(<BackendFindings view={view} />);

    expect(screen.getByRole("link", { name: "The driver reported a future condition." })).toHaveAttribute(
      "href", "/backends/backend%20one/findings/0?report=2026-12-12T18%3A30%3A00Z",
    );
  });

  it("shows neutral resources, evidence, topic and the driver's exact fix without mock actions", () => {
    render(<BackendFindingDetail view={view} findingIndex={0} expectedReportedAt={view.reportedAt} />);

    expect(screen.getByRole("heading", { level: 1, name: "The driver reported a future condition." })).toBeInTheDocument();
    expect(screen.getByText("Future severity")).toBeInTheDocument();
    expect(screen.getByText("Unknown")).toBeInTheDocument();
    expect(screen.getByText("future_finding")).toBeInTheDocument();
    expect(screen.getByText("Tool requests")).toBeInTheDocument();

    const resources = screen.getByRole("list", { name: "Affected resources" });
    expect(within(resources).getByRole("link", { name: "Review agent" })).toHaveAttribute(
      "href", "/agents/arn%3Aexample%3Aruntime%2Freview",
    );
    expect(within(resources).getAllByRole("listitem")).toHaveLength(2);
    expect(within(within(resources).getAllByRole("listitem")[1]!).getAllByText("Tool gateway")).toHaveLength(2);

    const evidence = screen.getByRole("table", { name: "Evidence" });
    expect(within(evidence).getByText("Policy mode")).toBeInTheDocument();
    expect(within(evidence).getByText("LOG_ONLY")).toBeInTheDocument();
    expect(within(evidence).getByText("3")).toBeInTheDocument();
    expect(within(evidence).getByText("Yes")).toBeInTheDocument();
    expect(within(evidence).getByText("jira.search, jira.edit")).toBeInTheDocument();
    expect(within(evidence).getByText('{"source":"driver"}')).toBeInTheDocument();

    expect(screen.getByRole("heading", { level: 2, name: "Proposed fix" })).toBeInTheDocument();
    expect(screen.getByText("Apply the driver's exact remediation.")).toBeInTheDocument();
    expect(screen.queryByText("Observe first")).toBeNull();
    expect(screen.queryByText("Enforce now")).toBeNull();
    expect(screen.queryByText("Governor applies")).toBeNull();
  });

  it("does not silently select a different finding after a new report", () => {
    render(<BackendFindingDetail view={view} findingIndex={0} expectedReportedAt="2026-12-12T18:00:00Z" />);

    expect(screen.getByText("This finding came from an older inventory report.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to current findings" })).toHaveAttribute(
      "href", "/backends/backend%20one?tab=findings",
    );
    expect(screen.queryByText("Apply the driver's exact remediation.")).toBeNull();
  });

  it("says plainly when the selected finding is absent", () => {
    render(<BackendFindingDetail view={view} findingIndex={9} expectedReportedAt={view.reportedAt} />);

    expect(screen.getByText("This finding is no longer in the current inventory report.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to current findings" })).toBeInTheDocument();
  });
});
