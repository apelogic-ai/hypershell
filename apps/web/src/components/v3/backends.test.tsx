import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { BackendsTable } from "./backends-table";

const now = Date.parse("2026-12-04T12:00:00Z");

describe("BackendsTable", () => {
  it("lists each backend with only the columns the API provides today", () => {
    render(<BackendsTable now={now} rows={[{
      id: "7f3c2a10-4b8e",
      name: "Production",
      registeredAt: "2026-12-01T09:00:00Z",
      lastHeartbeatAt: "2026-12-04T11:59:48Z",
      lastDiscoveryAt: "2026-12-02T17:40:00Z",
    }]} />);
    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent);
    expect(headers).toEqual(["Backend", "Heartbeat", "Last scan", "Registered"]);
    for (const absent of ["Location", "Governor", "Agents"]) {
      expect(screen.queryByRole("columnheader", { name: absent })).toBeNull();
    }
    const row = screen.getAllByRole("row")[1]!;
    expect(within(row).getByRole("link", { name: "Production" })).toHaveAttribute("href", "/backends/7f3c2a10-4b8e");
    expect(within(row).getByText("7f3c2a10-4b8e")).toBeInTheDocument();
    expect(within(row).getByText("12 s ago")).toBeInTheDocument();
    expect(within(row).getByText("Dec 2 17:40")).toBeInTheDocument();
    expect(within(row).getByText("Dec 1")).toBeInTheDocument();
  });

  it("says plainly when there is no heartbeat or scan yet", () => {
    render(<BackendsTable now={now} rows={[{ id: "b2", name: "b2", registeredAt: undefined, lastHeartbeatAt: undefined, lastDiscoveryAt: undefined }]} />);
    expect(screen.getByText("Never")).toBeInTheDocument();
    expect(screen.getByText("Not yet")).toBeInTheDocument();
  });

  it("shows the first-run state when nothing is registered", () => {
    render(<BackendsTable now={now} rows={[]} />);
    expect(screen.getByText("No backends registered. Register one to start discovery.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
