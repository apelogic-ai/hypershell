import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import { AgentRegistration } from "./agent-registration.tsx";

describe("agent registration", () => {
  it("submits the selected launcher, owner and exact tool envelope", async () => {
    const register = vi.fn(async () => ({ kind: "saved" as const, agentId: "review-agent" }));
    render(<AgentRegistration
      launchers={[
        {
          launcherArn: "arn:example:runtime/shared",
          name: "Shared launcher",
          backendName: "Primary backend",
          tools: [
            { name: "readItem", action: "read" },
            { name: "editItem", action: "write" },
          ],
        },
      ]}
      register={register}
    />);

    fireEvent.change(screen.getByLabelText("Agent ID"), { target: { value: "review-agent" } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Review agent" } });
    fireEvent.change(screen.getByLabelText("Owner"), { target: { value: "Platform team" } });
    expect(screen.getByText("Read")).toBeVisible();
    expect(screen.getByText("Write")).toBeVisible();
    fireEvent.click(screen.getByRole("checkbox", { name: "editItem" }));
    fireEvent.click(screen.getByRole("button", { name: "Register agent" }));

    await waitFor(() => expect(register).toHaveBeenCalledWith({
      agentId: "review-agent",
      displayName: "Review agent",
      launcherArn: "arn:example:runtime/shared",
      owner: "Platform team",
      tools: ["editItem"],
    }));
  });

  it("explains when no discovered launcher is available", () => {
    render(<AgentRegistration launchers={[]} register={vi.fn()} />);
    expect(screen.getByText("No discovered launcher is available yet.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Register agent" })).not.toBeInTheDocument();
  });
});
