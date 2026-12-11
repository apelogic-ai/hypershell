import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ConnectionBackend, ConnectionList, CreateConnectionInput } from "@/lib/connections.ts";
import { Connections } from "./connections";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/connection-value.ts", () => ({
  encryptConnectionValue: vi.fn(async () => ({
    format: "encrypted",
    version: 2,
    issuedAt: 1_796_817_600,
    suite: "RSA-OAEP-256+A256GCM",
    recipients: [
      {
        keyId: "connection-key-v1",
        algorithm: "RSA-OAEP-256",
        encapsulation: "wrapped",
      },
    ],
    nonce: "nonce",
    ciphertext: "ciphertext",
  })),
}));
const backend: ConnectionBackend = {
  id: "backend-1",
  name: "Production",
  encryptionKeys: [
    {
      keyId: "connection-key-v1",
      algorithm: "RSA-OAEP-256",
      suites: ["RSA-OAEP-256+A256GCM"],
      publicKeyJwk: { kty: "RSA", n: "public", e: "AQAB" },
    },
  ],
  kinds: [
    {
      kind: "work-tracker",
      modes: ["service"],
      secretFields: ["clientId", "clientSecret"],
      parameters: [{ name: "siteId", description: "Site ID", format: "uuid" }],
    },
    {
      kind: "source-code",
      modes: ["delegated"],
      secretFields: [],
      parameters: [],
    },
  ],
};
const connections: ConnectionList = {
  items: [
    {
      metadata: { id: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" },
      spec: {
        name: "work",
        displayName: "Work items",
        connectionKind: "work-tracker",
        backendRef: { id: "backend-1" },
        authorization: { mode: "service" },
      },
      status: {
        phase: "Failed",
        conditions: [{ message: "The account was refused." }],
      },
    },
  ],
};

describe("Connections", () => {
  it("shows backend-scoped user and service account tables with delegated Connect coming soon", () => {
    render(<Connections backends={[backend]} selectedBackendId="backend-1" connections={connections} createConnection={vi.fn()} deleteConnection={vi.fn()} />);
    expect(screen.getByLabelText("Backend")).toHaveValue("backend-1");
    expect(screen.getByRole("region", { name: "User accounts" })).toHaveTextContent("Source code");
    expect(within(screen.getByRole("region", { name: "User accounts" })).getByRole("button", { name: "Connect Source code" })).toBeDisabled();
    expect(screen.getByText("Coming soon")).toBeVisible();
    const service = screen.getByRole("region", { name: "Service accounts" });
    expect(service).toHaveTextContent("Work items");
    expect(service).toHaveTextContent("Failed");
    expect(service).toHaveTextContent("The account was refused.");
  });

  it("adds a declared service account through a write-only generated form", async () => {
    const user = userEvent.setup();
    const createConnection = vi.fn(async (_input: CreateConnectionInput) => ({
      kind: "created" as const,
      name: "Work items",
      phase: "Provisioning",
    }));
    render(<Connections backends={[backend]} selectedBackendId="backend-1" connections={{ items: [] }} createConnection={createConnection} deleteConnection={vi.fn()} />);
    await user.click(within(screen.getByRole("region", { name: "Service accounts" })).getByRole("button", { name: "Add account" }));
    await user.click(screen.getByRole("button", { name: "Work tracker" }));
    await user.type(screen.getByLabelText("Name"), "Work items");
    await user.type(screen.getByLabelText("Site ID"), "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b");
    await user.type(screen.getByLabelText("Client id"), "browser-id");
    await user.type(screen.getByLabelText("Client secret"), "browser-secret");
    expect(screen.getByLabelText("Client secret")).toHaveAttribute("type", "password");
    await user.click(within(screen.getByRole("dialog", { name: "Add Work tracker account" })).getByRole("button", { name: "Add account" }));
    await waitFor(() => expect(createConnection).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(createConnection.mock.calls[0]![0])).not.toContain("browser-secret");
    expect(screen.queryByDisplayValue("browser-secret")).toBeNull();
  });

  it("does not offer an add action for an empty backend", () => {
    render(
      <Connections
        backends={[{ ...backend, id: "empty", kinds: [], encryptionKeys: [] }]}
        selectedBackendId="empty"
        connections={{ items: [] }}
        createConnection={vi.fn()}
        deleteConnection={vi.fn()}
      />,
    );
    expect(screen.getByText("This backend has not declared any connection systems.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Add account" })).toBeNull();
  });

  it("refuses a backend outside the fetched list instead of falling back to another backend", () => {
    render(<Connections backends={[backend]} selectedBackendId="foreign" connections={{ items: [] }} createConnection={vi.fn()} deleteConnection={vi.fn()} />);
    expect(screen.getByText("This backend is not connected to your organization.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Add account" })).toBeNull();
  });

  it("does not offer an incomplete service declaration without a secret or encryption key", () => {
    const incomplete = {
      ...backend,
      kinds: [
        {
          kind: "work-tracker",
          modes: ["service"],
          secretFields: [],
          parameters: [],
        },
      ],
      encryptionKeys: [],
    };
    render(<Connections backends={[incomplete]} connections={{ items: [] }} createConnection={vi.fn()} deleteConnection={vi.fn()} />);
    expect(screen.getByRole("region", { name: "Service accounts" })).not.toHaveTextContent("Add account");
  });

  it("shows an unknown backend phase as neutral plain text", () => {
    const future = {
      ...connections,
      items: [
        {
          ...connections.items[0]!,
          status: { phase: "AwaitingProvider", conditions: [] },
        },
      ],
    };
    render(<Connections backends={[backend]} connections={future} createConnection={vi.fn()} deleteConnection={vi.fn()} />);
    expect(screen.getByText("AwaitingProvider")).toBeVisible();
  });

  it("explains why an account in use cannot be deleted", () => {
    render(
      <Connections
        backends={[backend]}
        connections={{
          ...connections,
          inUseConnectionIds: [connections.items[0]!.metadata.id],
        }}
        createConnection={vi.fn()}
        deleteConnection={vi.fn()}
      />,
    );
    expect(screen.getByText("Agents are using this connection.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
  });

  it("confirms once and keeps a deletion refusal on the page", async () => {
    const user = userEvent.setup();
    const deleteConnection = vi.fn(async () => ({
      kind: "refused" as const,
      message: "Agents are using this connection.",
    }));
    render(<Connections backends={[backend]} connections={connections} createConnection={vi.fn()} deleteConnection={deleteConnection} />);
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByText("Delete Work items?")).toBeVisible();
    expect(deleteConnection).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleteConnection).toHaveBeenCalledWith(connections.items[0]!.metadata.id));
    expect(screen.getByText("Agents are using this connection.")).toBeVisible();
  });

  it("keeps a plain add refusal in the generated form", async () => {
    const user = userEvent.setup();
    render(
      <Connections
        backends={[backend]}
        connections={{ items: [] }}
        createConnection={async () => ({
          kind: "refused",
          message: "Check the connection details and try again.",
        })}
        deleteConnection={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Add account" }));
    await user.click(screen.getByRole("button", { name: "Work tracker" }));
    await user.type(screen.getByLabelText("Name"), "Work items");
    await user.type(screen.getByLabelText("Site ID"), "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b");
    await user.type(screen.getByLabelText("Client id"), "browser-id");
    await user.type(screen.getByLabelText("Client secret"), "browser-secret");
    await user.click(within(screen.getByRole("dialog", { name: "Add Work tracker account" })).getByRole("button", { name: "Add account" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check the connection details and try again.");
    expect(screen.getByLabelText("Name")).toHaveValue("Work items");
  });
});
