import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { ConnectionList, CreateJiraConnectionInput } from "@/lib/connections.ts";

import { Connections } from "./connections";

vi.mock("@/lib/connection-value.ts", () => ({
  encryptConnectionValue: vi.fn(async () => ({
    format: "encrypted",
    version: 2,
    issuedAt: 1_796_817_600,
    suite: "RSA-OAEP-256+A256GCM",
    recipients: [{ keyId: "connection-key-v1", algorithm: "RSA-OAEP-256", encapsulation: "wrapped" }],
    nonce: "nonce",
    ciphertext: "ciphertext",
  })),
}));

const provider = {
  backendId: "backend-1",
  backendName: "Production",
  encryptionKeys: [{
    keyId: "connection-key-v1",
    algorithm: "RSA-OAEP-256",
    suites: ["RSA-OAEP-256+A256GCM"],
    publicKeyJwk: { kty: "RSA", n: "public", e: "AQAB" },
  }],
};

const existing: ConnectionList = {
  items: [
    {
      metadata: { id: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" },
      spec: { displayName: "Work items", connectionKind: "jira", backendRef: { id: "backend-1" } },
      status: { phase: "Active" },
    },
    {
      metadata: { id: "4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" },
      spec: { displayName: "Release notes", connectionKind: "jira", backendRef: { id: "backend-1" } },
      status: { phase: "Active" },
    },
  ],
  inUseConnectionIds: ["4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b"],
};

describe("Connections", () => {
  it("confirms once and keeps the deletion result in place", async () => {
    const user = userEvent.setup();
    const deleteConnection = vi.fn(async () => ({ kind: "accepted" as const, phase: "Revoking" }));
    render(<Connections
      providers={[provider]}
      connections={existing}
      resolveSite={vi.fn()}
      createConnection={vi.fn()}
      deleteConnection={deleteConnection}
    />);

    const card = screen.getByText("Work items").closest("div[data-slot='card']") as HTMLElement;
    await user.click(within(card).getByRole("button", { name: "Delete" }));
    expect(within(card).getByText("Delete Work items?")).toBeInTheDocument();
    expect(deleteConnection).not.toHaveBeenCalled();
    await user.click(within(card).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleteConnection).toHaveBeenCalledWith("3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b"));
    expect(within(card).getByText("Connection deletion started.")).toBeInTheDocument();
  });

  it("disables deletion with one reason when agents use the connection", () => {
    const deleteConnection = vi.fn();
    render(<Connections
      providers={[provider]}
      connections={existing}
      resolveSite={vi.fn()}
      createConnection={vi.fn()}
      deleteConnection={deleteConnection}
    />);

    const card = screen.getByText("Release notes").closest("div[data-slot='card']") as HTMLElement;
    expect(within(card).getByRole("button", { name: "Delete" })).toBeDisabled();
    expect(within(card).getByText("Agents are using this connection.")).toBeInTheDocument();
    expect(deleteConnection).not.toHaveBeenCalled();
  });

  it("adds Jira in place without passing plaintext to the server action", async () => {
    const user = userEvent.setup();
    const resolveSite = vi.fn(async () => ({ kind: "resolved" as const, cloudId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" }));
    const createConnection = vi.fn(async (_input: CreateJiraConnectionInput) => ({
      kind: "created" as const,
      name: "Work items",
      phase: "Unverified",
    }));
    render(<Connections
      providers={[provider]}
      connections={{ items: [] }}
      resolveSite={resolveSite}
      createConnection={createConnection}
      deleteConnection={vi.fn()}
    />);

    expect(screen.getByRole("heading", { name: "Jira" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add" }));
    await user.type(screen.getByLabelText("Name"), "Work items");
    await user.type(screen.getByLabelText("Jira site address"), "https://example-team.atlassian.net");
    await user.type(screen.getByLabelText("Client ID"), "browser-client-id");
    await user.type(screen.getByLabelText("Client secret"), "browser-client-secret");
    await user.click(screen.getByRole("button", { name: "Add connection" }));

    await waitFor(() => expect(createConnection).toHaveBeenCalledTimes(1));
    expect(resolveSite).toHaveBeenCalledWith("https://example-team.atlassian.net");
    const sent = createConnection.mock.calls[0]![0];
    expect(sent).toMatchObject({
      backendId: "backend-1",
      name: "work-items",
      displayName: "Work items",
      cloudId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b",
      encryptedValue: { ciphertext: "ciphertext" },
    });
    expect(JSON.stringify(sent)).not.toContain("browser-client-id");
    expect(JSON.stringify(sent)).not.toContain("browser-client-secret");
    expect(screen.getByText("Jira connection added.")).toBeInTheDocument();
    expect(screen.getByText("Work items · Setting up")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Jira" })).toBeInTheDocument();
  });

  it("keeps a plain refusal in the form", async () => {
    const user = userEvent.setup();
    render(<Connections
      providers={[provider]}
      connections={{ items: [] }}
      resolveSite={async () => ({ kind: "refused", message: "Enter a Jira site address such as https://example.atlassian.net." })}
      createConnection={vi.fn()}
      deleteConnection={vi.fn()}
    />);
    await user.click(screen.getByRole("button", { name: "Add" }));
    await user.type(screen.getByLabelText("Name"), "Work items");
    await user.type(screen.getByLabelText("Jira site address"), "https://wrong.example");
    await user.type(screen.getByLabelText("Client ID"), "id");
    await user.type(screen.getByLabelText("Client secret"), "secret");
    await user.click(screen.getByRole("button", { name: "Add connection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a Jira site address");
    expect(screen.getByLabelText("Jira site address")).toHaveValue("https://wrong.example");
  });
});
