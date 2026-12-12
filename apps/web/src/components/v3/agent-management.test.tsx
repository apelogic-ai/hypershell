import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import { NotificationsProvider } from "@/components/notifications.tsx";
import { AgentManagement } from "./agent-management.tsx";

function renderManagement(props: ComponentProps<typeof AgentManagement>) {
  return render(<NotificationsProvider><AgentManagement {...props} /></NotificationsProvider>);
}

describe("agent management", () => {
  it("replaces the selected envelope and confirms unregistering", async () => {
    const edit = vi.fn(async () => ({ kind: "saved" as const, agentId: "review-agent" }));
    const remove = vi.fn(async () => ({ kind: "removed" as const }));
    renderManagement({
      agentId: "review-agent",
      availableTools: [
        { name: "readItem", action: "read" },
        { name: "editItem", action: "write" },
      ],
      selectedTools: ["readItem"],
      edit,
      remove,
    });

    fireEvent.click(screen.getByRole("checkbox", { name: "readItem" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "editItem" }));
    fireEvent.click(screen.getByRole("button", { name: "Save envelope" }));
    await waitFor(() => expect(edit).toHaveBeenCalledWith("review-agent", ["editItem"]));
    expect(screen.getByRole("region", { name: "Notifications" })).toHaveTextContent("Envelope saved.");

    fireEvent.click(screen.getByRole("button", { name: "Unregister" }));
    expect(screen.getByText("Unregister this agent?")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Unregister agent" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("review-agent"));
  });

  it("keeps an empty envelope closed until its owner chooses to edit it", () => {
    renderManagement({
      agentId: "review-agent",
      availableTools: [{ name: "readItem", action: "read" }],
      selectedTools: [],
      edit: vi.fn(),
      remove: vi.fn(),
    });

    expect(screen.getByRole("button", { name: "Edit envelope" })).toBeVisible();
    expect(screen.queryByRole("checkbox", { name: "readItem" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit envelope" }));
    expect(screen.getByRole("checkbox", { name: "readItem" })).toBeVisible();
    expect(screen.getByText("Read")).toBeVisible();
  });
});
