import { act, render as renderView, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationsProvider } from "@/components/notifications.tsx";
import type { ConnectionBackend, ConnectionList, CreateConnectionInput } from "@/lib/connections.ts";
import { encryptConnectionValue } from "@/lib/connection-value.ts";
import { Connections } from "./connections";

const refresh = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push }) }));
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
const render = (view: ReactElement) => renderView(<NotificationsProvider>{view}</NotificationsProvider>);
const notifications = () => within(screen.getByRole("region", { name: "Notifications" }));
const backend: ConnectionBackend = {
  id: "backend-1",
  name: "Production",
  lastHeartbeat: { at: "2026-12-10T11:57:00Z", ago: "3 min ago" },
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
      defaultScopes: { service: ["items:read", "items:write"] },
    },
    {
      kind: "source-code",
      modes: ["delegated"],
      secretFields: ["clientId", "clientSecret"],
      parameters: [],
      delegatedAuthorization: { owner: "backend", scopes: ["repo:read"] },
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
  beforeEach(() => {
    refresh.mockClear();
    push.mockClear();
    sessionStorage.clear();
  });
  afterEach(() => vi.useRealTimers());

  it("matches the account-card tables for declared user and service systems", async () => {
    const user = userEvent.setup();
    render(<Connections
      backends={[backend]}
      selectedBackendId="backend-1"
      connections={connections}
      delegatedConnectionsEnabled
      createConnection={vi.fn()}
      deleteConnection={vi.fn()}
    />);
    expect(screen.getByRole("combobox", { name: "Backend" })).toHaveTextContent("Production");
    const users = screen.getByRole("region", { name: "User accounts" });
    expect(within(users).getByRole("columnheader", { name: "System" })).toBeVisible();
    expect(within(users).getByRole("columnheader", { name: "Signed in as" })).toBeVisible();
    expect(within(users).queryByRole("columnheader", { name: "Agent" })).toBeNull();
    const delegated = within(users).getByRole("row", { name: /Source code/u });
    expect(delegated).toHaveTextContent("Not connected");
    expect(delegated).not.toHaveTextContent("Pending");
    expect(within(users).queryByRole("button", { name: "Set up Source code OAuth app" })).toBeNull();
    expect(within(users).getByText("S", { selector: "span" })).toBeVisible();
    const service = screen.getByRole("region", { name: "Service accounts" });
    expect(service).toHaveTextContent("Tenant admins");
    expect(within(service).getByRole("columnheader", { name: "Signs in as" })).toBeVisible();
    expect(within(service).getByRole("columnheader", { name: "Used by" })).toBeVisible();
    const row = within(service).getByRole("row", { name: /Work items/u });
    expect(row).toHaveTextContent("Failed (account refused)");
    expect(row).not.toHaveTextContent("The account was refused.");
    expect(within(row).getByText("W", { selector: "span" })).toBeVisible();
    expect(within(row).getByRole("button", { name: "Delete" })).toHaveAttribute("data-variant", "destructiveOutline");
    await user.click(within(users).getByRole("button", { name: "User accounts" }));
    expect(within(users).queryByRole("table")).toBeNull();
  });

  it("lets an admin enter a delegated OAuth app through the shared write-only encryption path", async () => {
    const user = userEvent.setup();
    const createConnection = vi.fn(async (_input: CreateConnectionInput) => ({
      kind: "created" as const,
      name: "Source code OAuth",
      phase: "Provisioning",
    }));
    render(
      <Connections
        backends={[backend]}
        connections={{ items: [] }}
        canManageConnections
        delegatedConnectionsEnabled
        currentUserId="person-1"
        createConnection={createConnection}
        deleteConnection={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Set up Source code OAuth app" }));
    expect(screen.getByText("A label for this OAuth app on the Connections page.")).toBeVisible();
    expect(screen.getByLabelText("Client ID")).toBeVisible();
    expect(screen.getByLabelText("Client secret")).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("Client secret")).toHaveAttribute("autocomplete", "off");
    await user.type(screen.getByLabelText("Name"), "Source code OAuth");
    await user.type(screen.getByLabelText("Client ID"), "browser-id");
    await user.type(screen.getByLabelText("Client secret"), "browser-secret");
    // Prefilled from the backend's suggestion for this mode; the admin may change it.
    expect(screen.getByLabelText("Scopes")).toHaveValue("repo:read");
    await user.type(screen.getByLabelText("Scopes"), " offline_access");
    await user.click(screen.getByRole("button", { name: "Save OAuth app" }));
    await waitFor(() => expect(createConnection).toHaveBeenCalledTimes(1));
    expect(createConnection.mock.calls[0]![0].mode).toBe("delegated");
    expect(createConnection.mock.calls[0]![0].scopes).toEqual(["repo:read", "offline_access"]);
    // The value is bound to the person it's for and to the scopes the admin chose.
    expect(vi.mocked(encryptConnectionValue).mock.lastCall![0]).toMatchObject({
      mode: "delegated",
      subjectRef: "person-1",
      scopes: ["repo:read", "offline_access"],
    });
    expect(JSON.stringify(createConnection.mock.calls[0]![0])).not.toContain("browser-secret");
    expect(screen.queryByDisplayValue("browser-secret")).toBeNull();
    expect(notifications().getByRole("status")).toHaveTextContent("Source code OAuth added.");
  });

  it("lets an admin relax each delegated identity check, saying what it allows", async () => {
    const user = userEvent.setup();
    const createConnection = vi.fn(async (_input: CreateConnectionInput) => ({
      kind: "created" as const,
      name: "Source code OAuth",
      phase: "Provisioning",
    }));
    render(
      <Connections
        backends={[backend]}
        connections={{ items: [] }}
        canManageConnections
        delegatedConnectionsEnabled
        currentUserId="person-1"
        createConnection={createConnection}
        deleteConnection={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Set up Source code OAuth app" }));
    const accountEmail = screen.getByRole("checkbox", { name: "Require an email on the account" });
    const verified = screen.getByRole("checkbox", { name: "Require a verified sign-in email" });
    const same = screen.getByRole("checkbox", { name: "Require the account's email to match the sign-in email" });
    for (const check of [accountEmail, verified, same]) expect(check).toBeChecked();
    expect(screen.getByText("Off: anyone who signs in here can approve with any account, and the agent then acts as that account.")).toBeVisible();

    // Matching needs the account's email, so turning that off turns matching off too; turning matching on again
    // turns it back on.
    await user.click(accountEmail);
    expect(same).not.toBeChecked();
    await user.click(same);
    expect(accountEmail).toBeChecked();
    await user.click(same);
    await user.click(accountEmail);

    await user.type(screen.getByLabelText("Name"), "Source code OAuth");
    await user.type(screen.getByLabelText("Client ID"), "browser-id");
    await user.type(screen.getByLabelText("Client secret"), "browser-secret");
    await user.click(screen.getByRole("button", { name: "Save OAuth app" }));
    await waitFor(() => expect(createConnection).toHaveBeenCalledTimes(1));
    expect(createConnection.mock.calls[0]![0].identityChecks).toEqual({
      accountEmail: false,
      sameAsSignIn: false,
      verifiedSignInEmail: true,
    });
  });

  it("shows no identity checks for a service account", async () => {
    const user = userEvent.setup();
    render(<Connections backends={[backend]} selectedBackendId="backend-1" connections={{ items: [] }} createConnection={vi.fn()} deleteConnection={vi.fn()} />);
    await user.click(within(screen.getByRole("region", { name: "Service accounts" })).getByRole("button", { name: "Add account" }));
    await user.click(screen.getByRole("button", { name: "Work tracker" }));
    expect(screen.queryByRole("checkbox", { name: "Require an email on the account" })).toBeNull();
  });

  it("hides delegated setup while the feature flag is off", () => {
    render(
      <Connections
        backends={[backend]}
        connections={{ items: [] }}
        canManageConnections
        delegatedConnectionsEnabled={false}
        createConnection={vi.fn()}
        deleteConnection={vi.fn()}
      />,
    );
    expect(screen.queryByRole("region", { name: "User accounts" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Set up Source code OAuth app" })).toBeNull();
  });

  it("keeps Connect disabled until the feature flag is enabled", () => {
    const delegated = {
      metadata: { id: "4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5c" },
      spec: {
        name: "source-code-oauth",
        displayName: "Source code OAuth",
        connectionKind: "source-code",
        backendRef: { id: "backend-1" },
        authorization: { mode: "delegated", subjectRef: "person-one" },
      },
      status: { phase: "AwaitingAuthorization", conditions: [] },
    };
    render(
      <Connections
        backends={[backend]}
        connections={{ items: [delegated] }}
        createConnection={vi.fn()}
        deleteConnection={vi.fn()}
        delegatedConnectionsEnabled={false}
        currentUserId="person-one"
        startAuthorization={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Connect Source code OAuth" })).toBeDisabled();
    expect(screen.getByText("Connect is not enabled yet.")).toBeVisible();
    const row = screen.getByRole("row", { name: /Source code OAuth/u });
    expect(row.querySelector('td[data-label="Signed in as"]')).toHaveTextContent("-");
    expect(within(row).queryByText("Not connected")).toBeNull();
    expect(screen.queryByText("Not connected yet")).toBeNull();
    expect(screen.queryByText("person-one")).toBeNull();
  });

  it("stores only opaque IDs and opens the fixed waiting route", async () => {
    const user = userEvent.setup();
    const backendId = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
    const connectionId = "4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5c";
    const authorizationRequestId = "5f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5d";
    const delegated = {
      metadata: { id: connectionId },
      spec: {
        name: "source-code-oauth",
        displayName: "Source code OAuth",
        connectionKind: "source-code",
        backendRef: { id: backendId },
        authorization: { mode: "delegated", subjectRef: "person-one" },
      },
      status: { phase: "AwaitingAuthorization", conditions: [] },
    };
    const startAuthorization = vi.fn(async () => ({ kind: "accepted" as const, connectionId, authorizationRequestId }));
    render(
      <Connections
        backends={[{ ...backend, id: backendId }]}
        connections={{ items: [delegated] }}
        createConnection={vi.fn()}
        deleteConnection={vi.fn()}
        delegatedConnectionsEnabled
        currentUserId="person-one"
        startAuthorization={startAuthorization}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Connect Source code OAuth" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/connections/authorize"));
    const stored = JSON.stringify(sessionStorage);
    expect(stored).toContain(connectionId);
    expect(stored).toContain(authorizationRequestId);
    expect(stored).not.toMatch(/token|secret|sessionUri/u);
  });

  it("shows and copies the provider callback, and disconnects an assigned delegated account", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const deleteConnection = vi.fn(async () => ({ kind: "accepted" as const, phase: "Revoking" }));
    const delegated = {
      metadata: { id: "4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5c" },
      spec: {
        name: "source-code-oauth", displayName: "Source code OAuth", connectionKind: "source-code",
        backendRef: { id: "backend-1" }, authorization: { mode: "delegated", subjectRef: "person-one" },
      },
      status: {
        phase: "AwaitingAuthorization", conditions: [],
        authorizationCallbackUrl: "https://identity.example.test/oauth/callback/provider-1",
      },
    };
    render(<Connections
      backends={[backend]}
      connections={{ items: [delegated] }}
      currentUserId="person-one"
      delegatedConnectionsEnabled
      createConnection={vi.fn()}
      deleteConnection={deleteConnection}
      startAuthorization={vi.fn()}
    />);
    expect(screen.getByText(delegated.status.authorizationCallbackUrl)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Copy Source code OAuth callback URL" }));
    expect(writeText).toHaveBeenCalledWith(delegated.status.authorizationCallbackUrl);
    expect(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Disconnect Source code OAuth" }));
    expect(screen.queryByText("Disconnect Source code OAuth?")).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel disconnect Source code OAuth" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Confirm disconnect Source code OAuth" }));
    await waitFor(() => expect(deleteConnection).toHaveBeenCalledWith(delegated.metadata.id));
    expect(notifications().getByText("Deleting Source code OAuth.")).toBeVisible();
  });

  it("shows every delegated account to an owner with owner disconnect controls", () => {
    const account = (id: string, displayName: string, subjectRef: string) => ({
      metadata: { id },
      spec: {
        name: displayName.toLowerCase().replaceAll(" ", "-"), displayName, connectionKind: "source-code",
        backendRef: { id: "backend-1" }, authorization: { mode: "delegated", subjectRef },
      },
      status: { phase: "Active", conditions: [] },
    });
    render(<Connections
      backends={[backend]}
      connections={{ items: [
        account("4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5c", "Own OAuth", "person-one"),
        account("5f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5c", "Team OAuth", "person-two"),
      ] }}
      currentUserId="person-one"
      currentUserLabel="Current person"
      canManageConnections
      delegatedConnectionsEnabled
      createConnection={vi.fn()}
      deleteConnection={vi.fn()}
      startAuthorization={vi.fn()}
    />);
    expect(screen.getByRole("cell", { name: /Own OAuth/u })).toBeVisible();
    expect(screen.getByRole("cell", { name: /Team OAuth/u })).toBeVisible();
    expect(screen.getByRole("button", { name: "Disconnect Own OAuth" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Disconnect Team OAuth" })).toBeVisible();
  });

  it("reopens the encrypted OAuth app form for the assigned failed row", async () => {
    const user = userEvent.setup();
    const failed = {
      metadata: { id: "4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5c" },
      spec: {
        name: "source-code-oauth", displayName: "Source code OAuth", connectionKind: "source-code",
        backendRef: { id: "backend-1" }, authorization: { mode: "delegated", subjectRef: "person-one" },
      },
      status: { phase: "Failed", conditions: [{ message: "A different account was used." }] },
    };
    render(<Connections
      backends={[backend]}
      connections={{ items: [failed] }}
      currentUserId="person-one"
      canManageConnections
      delegatedConnectionsEnabled
      createConnection={vi.fn()}
      deleteConnection={vi.fn()}
    />);
    expect(screen.getByText("Failed (different account)")).toBeVisible();
    expect(screen.queryByText("A different account was used.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Reconnect Source code OAuth" }));
    expect(screen.getByRole("dialog", { name: "Set up Source code OAuth app" })).toBeVisible();
    expect(screen.getByLabelText("Name")).toHaveValue("Source code OAuth");
    expect(screen.getByLabelText("Client secret")).toHaveValue("");
  });

  it("shortens backend permission failures and keeps the detail in a tooltip", () => {
    const failed = {
      ...connections.items[0]!,
      status: {
        phase: "Failed",
        conditions: [{ message: "This backend is not allowed to set up connections. Ask the backend's operator." }],
      },
    };
    render(<Connections backends={[backend]} connections={{ items: [failed] }} createConnection={vi.fn()} deleteConnection={vi.fn()} />);
    expect(screen.getByText("Failed (backend lacks permission)")).toHaveAttribute(
      "title",
      "This backend is not allowed to set up connections. Ask the backend's operator.",
    );
    expect(screen.queryByText(/Ask the backend's operator/u)).toBeNull();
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
    await user.type(screen.getByLabelText("Client ID"), "browser-id");
    await user.type(screen.getByLabelText("Client secret"), "browser-secret");
    expect(screen.getByLabelText("Client secret")).toHaveAttribute("type", "password");
    const dialog = within(screen.getByRole("dialog", { name: "Add Work tracker account" }));
    expect(dialog.getByLabelText("Scopes")).toHaveValue("items:read items:write");
    // Refused in the form: a scope listed twice.
    await user.type(dialog.getByLabelText("Scopes"), " items:read");
    await user.click(dialog.getByRole("button", { name: "Add account" }));
    expect(dialog.getByRole("alert")).toHaveTextContent("List each scope once, separated by spaces.");
    expect(createConnection).not.toHaveBeenCalled();
    await user.clear(dialog.getByLabelText("Scopes"));
    await user.type(dialog.getByLabelText("Scopes"), "items:read");
    await user.click(dialog.getByRole("button", { name: "Add account" }));
    await waitFor(() => expect(createConnection).toHaveBeenCalledTimes(1));
    expect(createConnection.mock.calls[0]![0].scopes).toEqual(["items:read"]);
    expect(JSON.stringify(createConnection.mock.calls[0]![0])).not.toContain("browser-secret");
    expect(screen.queryByDisplayValue("browser-secret")).toBeNull();
    expect(notifications().getByRole("status")).toHaveTextContent("Work items added.");
  });

  it("renders a Ready row as only its chip even when the backend reports a message", () => {
    const ready = {
      ...connections.items[0]!,
      status: { phase: "Active", conditions: [{ message: "The connection is set up." }] },
    };
    render(<Connections backends={[backend]} connections={{ items: [ready] }} createConnection={vi.fn()} deleteConnection={vi.fn()} />);
    const row = screen.getByRole("row", { name: /Work items/u });
    const status = row.querySelector('td[data-label="Status"]');
    expect(status).toHaveTextContent(/^Ready$/u);
    expect(status).not.toHaveTextContent("The connection is set up.");
    expect(status?.querySelector(".text-red-700")).toBeNull();
  });

  it("refreshes in place while an account is pending, then stops when it settles", async () => {
    vi.useFakeTimers();
    const recentBackend = { ...backend, lastHeartbeat: { ...backend.lastHeartbeat!, ago: "12 s ago" } };
    const pending = {
      ...connections,
      items: [{ ...connections.items[0]!, status: { phase: "Provisioning", conditions: [] } }],
    };
    const settled = {
      ...pending,
      items: [{ ...pending.items[0]!, status: { phase: "Active", conditions: [] } }],
    };
    const { rerender } = render(
      <Connections backends={[recentBackend]} connections={pending} createConnection={vi.fn()} deleteConnection={vi.fn()} pollMs={1_000} />,
    );
    expect(screen.getByText("Pending (12s ago)")).toBeVisible();
    expect(screen.queryByText(/Waiting for the backend/u)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(refresh).toHaveBeenCalledTimes(1);

    rerender(
      <NotificationsProvider>
        <Connections backends={[recentBackend]} connections={settled} createConnection={vi.fn()} deleteConnection={vi.fn()} pollMs={1_000} />
      </NotificationsProvider>,
    );
    expect(notifications().getByText("Work items ready.")).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not poll when every account is settled", async () => {
    vi.useFakeTimers();
    render(<Connections backends={[backend]} connections={connections} createConnection={vi.fn()} deleteConnection={vi.fn()} pollMs={1_000} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("polls a deleting row while hiding its stale failure and delete action", async () => {
    vi.useFakeTimers();
    const deleting = {
      ...connections,
      items: [{
        ...connections.items[0]!,
        status: { phase: "Revoking", conditions: [{ message: "An earlier setup failed." }] },
      }],
    };
    render(<Connections backends={[backend]} connections={deleting} createConnection={vi.fn()} deleteConnection={vi.fn()} pollMs={1_000} />);
    const row = screen.getByRole("row", { name: /Work items/u });
    expect(row).toHaveTextContent("Deleting");
    expect(row).not.toHaveTextContent("An earlier setup failed.");
    expect(within(row).queryByRole("button", { name: "Delete" })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(refresh).toHaveBeenCalledTimes(1);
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

  it("confirms once and reports a deletion refusal in a persistent error toast", async () => {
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
    expect(notifications().getByRole("alert")).toHaveTextContent("Agents are using this connection.");
  });

  it("reports Pending to Failed once, but does not announce a failed row on initial load", () => {
    const pending = {
      ...connections,
      items: [{ ...connections.items[0]!, status: { phase: "Provisioning", conditions: [] } }],
    };
    const failed = {
      ...pending,
      items: [{
        ...pending.items[0]!,
        status: { phase: "Failed", conditions: [{ message: "The backend is not allowed to set up connections." }] },
      }],
    };
    const initial = render(
      <Connections backends={[backend]} connections={failed} createConnection={vi.fn()} deleteConnection={vi.fn()} />,
    );
    expect(notifications().queryByRole("alert")).toBeNull();
    initial.unmount();
    const watched = render(
      <Connections backends={[backend]} connections={pending} createConnection={vi.fn()} deleteConnection={vi.fn()} />,
    );
    watched.rerender(
      <NotificationsProvider>
        <Connections backends={[backend]} connections={failed} createConnection={vi.fn()} deleteConnection={vi.fn()} />
      </NotificationsProvider>,
    );
    expect(notifications().getByRole("alert")).toHaveTextContent("Work items failed.");
    expect(notifications().getByRole("alert")).toHaveTextContent("Backend lacks permission.");
  });

  it("reports a second failure after the same connection is reconfigured", async () => {
    const user = userEvent.setup();
    const attempt = (generation: number, phase: "Provisioning" | "Failed") => ({
      ...connections,
      items: [{
        ...connections.items[0]!,
        metadata: { ...connections.items[0]!.metadata, generation },
        status: {
          phase,
          conditions: phase === "Failed" ? [{ message: `Attempt ${generation} failed.` }] : [],
        },
      }],
    });
    const watched = render(
      <Connections backends={[backend]} connections={attempt(1, "Provisioning")} createConnection={vi.fn()} deleteConnection={vi.fn()} />,
    );
    watched.rerender(
      <NotificationsProvider>
        <Connections backends={[backend]} connections={attempt(1, "Failed")} createConnection={vi.fn()} deleteConnection={vi.fn()} />
      </NotificationsProvider>,
    );
    expect(notifications().getByRole("alert")).toHaveTextContent("Work items failed.");
    await user.click(notifications().getByRole("button", { name: "Close notification" }));

    watched.rerender(
      <NotificationsProvider>
        <Connections backends={[backend]} connections={attempt(2, "Provisioning")} createConnection={vi.fn()} deleteConnection={vi.fn()} />
      </NotificationsProvider>,
    );
    watched.rerender(
      <NotificationsProvider>
        <Connections backends={[backend]} connections={attempt(2, "Failed")} createConnection={vi.fn()} deleteConnection={vi.fn()} />
      </NotificationsProvider>,
    );
    expect(notifications().getByRole("alert")).toHaveTextContent("Work items failed.");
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
    await user.type(screen.getByLabelText("Client ID"), "browser-id");
    await user.type(screen.getByLabelText("Client secret"), "browser-secret");
    await user.click(within(screen.getByRole("dialog", { name: "Add Work tracker account" })).getByRole("button", { name: "Add account" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check the connection details and try again.");
    expect(screen.getByLabelText("Name")).toHaveValue("Work items");
  });
});
