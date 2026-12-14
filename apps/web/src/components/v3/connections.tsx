"use client";

import { useEffect, useId, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useNotifications } from "@/components/notifications";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { encryptConnectionValue } from "@/lib/connection-value.ts";
import { DELEGATED_AUTHORIZATION_STORAGE_KEY, serializeDelegatedAuthorizationState } from "@/lib/delegated-authorization.ts";
import {
  IDENTITY_CHECKS_ON,
  connectionName,
  parseScopes,
  suggestedScopes,
  systemName,
  type ConnectionBackend,
  type ConnectionKindDeclaration,
  type ConnectionList,
  type ConnectionSummary,
  type CreateConnectionInput,
  type IdentityChecks,
} from "@/lib/connections.ts";
import { CopyButton } from "./copy-button.tsx";
import styles from "./connections.module.css";

export type CreateConnectionResult = { kind: "created"; name: string; phase?: string } | { kind: "refused"; message: string };
export type DeleteConnectionResult = { kind: "accepted"; phase?: string } | { kind: "refused"; message: string };
export type StartAuthorizationResult =
  | { kind: "accepted"; connectionId: string; authorizationRequestId: string }
  | { kind: "refused"; message: string };
interface ConnectionsProps {
  backends: ConnectionBackend[];
  selectedBackendId?: string;
  connections: ConnectionList;
  createConnection(input: CreateConnectionInput): Promise<CreateConnectionResult>;
  deleteConnection(id: string): Promise<DeleteConnectionResult>;
  startAuthorization?(connectionId: string): Promise<StartAuthorizationResult>;
  delegatedConnectionsEnabled?: boolean;
  canManageConnections?: boolean;
  currentUserId?: string;
  currentUserLabel?: string;
  pollMs?: number;
}

const fieldLabel = (name: string) => {
  const words = name
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/[-_]+/gu, " ")
    .toLowerCase()
    .replace(/\bid\b/gu, "ID");
  return `${words[0]?.toUpperCase() ?? ""}${words.slice(1)}`;
};
const phaseStatus = (phase?: string) =>
  phase === "Active"
    ? { label: "Ready", tone: "success" as const }
    : phase === "Failed"
      ? { label: "Failed", tone: "danger" as const }
      : phase === "Revoking"
        ? { label: "Deleting", tone: "neutral" as const }
        : phase === "Revoked"
          ? { label: "Deleted", tone: "neutral" as const }
          : phase === "AwaitingAuthorization"
            ? { label: "Ready to connect", tone: "neutral" as const }
          : phase === "Provisioning" || phase === "Unverified"
            ? { label: "Pending", tone: "neutral" as const }
            : { label: phase || "Pending", tone: "neutral" as const };
const isPendingPhase = (phase?: string) => phase === undefined || phase === "Provisioning" || phase === "Unverified";
const isDeletingPhase = (phase?: string) => phase === "Revoking" || phase === "Revoked";
const isInProgressPhase = (phase?: string) => isPendingPhase(phase) || phase === "Revoking";
const reason = (connection: ConnectionSummary) => {
  const conditions = connection.status.conditions ?? [];
  for (let index = conditions.length - 1; index >= 0; index -= 1) {
    const condition = conditions[index];
    if (condition?.message || condition?.reason) return condition.message ?? condition.reason;
  }
  return undefined;
};
const failureReason = (connection: ConnectionSummary) => {
  const detail = reason(connection);
  if (!detail) return undefined;
  const normalized = detail.toLowerCase();
  const label = normalized.includes("different account")
    ? "Different account"
    : normalized.includes("not allowed") && normalized.includes("backend")
      ? "Backend lacks permission"
      : normalized.includes("cannot set up connections to this system")
        ? "System unsupported"
        : normalized.includes("refus")
          ? "Account refused"
          : normalized.includes("email")
            ? "Email unavailable"
            : "Setup failed";
  return { detail, label };
};

export function Connections({
  backends,
  selectedBackendId,
  connections,
  createConnection,
  deleteConnection,
  startAuthorization,
  delegatedConnectionsEnabled = false,
  canManageConnections = false,
  currentUserId,
  currentUserLabel,
  pollMs = 3_000,
}: ConnectionsProps) {
  const router = useRouter();
  const { notify } = useNotifications();
  const selected = selectedBackendId === undefined ? backends[0] : backends.find(({ id }) => id === selectedBackendId);
  const [, startRefresh] = useTransition();
  const hasInProgressConnection = selected !== undefined && connections.items.some(
    ({ spec, status }) => spec.backendRef.id === selected.id && isInProgressPhase(status.phase),
  );
  const [picker, setPicker] = useState(false);
  const [kind, setKind] = useState<ConnectionKindDeclaration>();
  const [authorizationMode, setAuthorizationMode] = useState<"service" | "delegated">("service");
  const [values, setValues] = useState<Record<string, string>>({});
  const [scopesText, setScopesText] = useState("");
  const [checks, setChecks] = useState<IdentityChecks>(IDENTITY_CHECKS_ON);
  const [pending, setPending] = useState(false);
  const [formMessage, setFormMessage] = useState<string>();
  const [confirming, setConfirming] = useState<string>();
  const phases = useRef(new Map(connections.items.map((connection) => [connection.metadata.id, connection.status.phase])));
  useEffect(() => {
    if (!hasInProgressConnection) return;
    const timer = setInterval(() => startRefresh(() => router.refresh()), pollMs);
    return () => clearInterval(timer);
  }, [hasInProgressConnection, pollMs, router, startRefresh]);
  useEffect(() => {
    const next = new Map<string, string | undefined>();
    for (const connection of connections.items) {
      const id = connection.metadata.id;
      const attempt = connection.metadata.generation ?? 0;
      const previous = phases.current.get(id);
      const phase = connection.status.phase;
      next.set(id, phase);
      if (!isPendingPhase(previous) || (phase !== "Active" && phase !== "Failed")) continue;
      if (phase === "Active") {
        notify({
          id: `connection:${id}:${attempt}:Active`,
          tone: "success",
          title: `${connection.spec.displayName} ready.`,
        });
      } else {
        const failure = failureReason(connection);
        notify({
          id: `connection:${id}:${attempt}:Failed`,
          tone: "error",
          title: `${connection.spec.displayName} failed.`,
          ...(failure ? { detail: `${failure.label}.` } : {}),
        });
      }
    }
    phases.current = next;
  }, [connections.items, notify]);
  if (!selected)
    return <p className="m-0 text-sm text-muted-foreground">{backends.length === 0 ? "No backends are connected." : "This backend is not connected to your organization."}</p>;
  const backend = selected;
  const scoped = connections.items.filter(({ spec }) => spec.backendRef.id === backend.id);
  const delegatedKinds = backend.kinds.filter(({ modes }) => modes.includes("delegated"));
  const serviceKinds = backend.kinds.filter(({ modes, secretFields }) => modes.includes("service") && secretFields.length > 0 && backend.encryptionKeys.length > 0);
  const userRows = scoped.filter(({ spec }) => spec.authorization.mode === "delegated");
  const shownDelegatedKinds = delegatedConnectionsEnabled || userRows.length > 0 ? delegatedKinds : [];
  const serviceRows = scoped.filter(({ spec }) => spec.authorization.mode === "service");
  const close = () => {
    if (!pending) {
      setPicker(false);
      setKind(undefined);
      setAuthorizationMode("service");
      setValues({});
      setScopesText("");
      setChecks(IDENTITY_CHECKS_ON);
      setFormMessage(undefined);
    }
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!kind) return;
    const scopes = parseScopes(scopesText);
    if (scopes === undefined) {
      setFormMessage("List each scope once, separated by spaces.");
      return;
    }
    setPending(true);
    setFormMessage(undefined);
    try {
      const displayName = values.displayName?.trim() ?? "";
      const name = connectionName(displayName);
      const parameters = Object.fromEntries(kind.parameters.map(({ name }) => [name, values[`parameter:${name}`] ?? ""]));
      const secret = Object.fromEntries(kind.secretFields.map((name) => [name, values[`secret:${name}`] ?? ""]));
      const encryptedValue = await encryptConnectionValue({
        backendId: backend.id,
        connectionKind: kind.kind,
        name,
        mode: authorizationMode,
        ...(authorizationMode === "delegated" && currentUserId !== undefined ? { subjectRef: currentUserId } : {}),
        parameters,
        scopes,
        value: secret,
        encryptionKeys: backend.encryptionKeys,
      });
      const result = await createConnection({
        backendId: backend.id,
        connectionKind: kind.kind,
        mode: authorizationMode,
        name,
        displayName,
        parameters,
        scopes,
        ...(authorizationMode === "delegated" ? { identityChecks: checks } : {}),
        encryptedValue,
      });
      if (result.kind === "refused") {
        setFormMessage(result.message);
        return;
      }
      setValues({});
      setKind(undefined);
      setPicker(false);
      notify({ tone: "info", title: `${result.name} added.` });
      router.refresh();
    } catch (error) {
      setFormMessage(error instanceof Error ? error.message : "The account could not be added. Try again.");
    } finally {
      setPending(false);
    }
  }

  async function remove(connection: ConnectionSummary) {
    setPending(true);
    const result = await deleteConnection(connection.metadata.id);
    setPending(false);
    setConfirming(undefined);
    notify(result.kind === "accepted"
      ? { tone: "info", title: `Deleting ${connection.spec.displayName}.` }
      : { tone: "error", title: result.message });
    router.refresh();
  }

  async function connect(connection: ConnectionSummary) {
    if (!delegatedConnectionsEnabled || startAuthorization === undefined) return;
    setPending(true);
    const result = await startAuthorization(connection.metadata.id);
    setPending(false);
    if (result.kind === "refused") {
      notify({ tone: "error", title: result.message });
      return;
    }
    try {
      sessionStorage.setItem(DELEGATED_AUTHORIZATION_STORAGE_KEY, serializeDelegatedAuthorizationState({
        backendId: backend.id,
        connectionId: result.connectionId,
        authorizationRequestId: result.authorizationRequestId,
      }));
      router.push("/connections/authorize");
    } catch {
      notify({ tone: "error", title: "That authorization request could not be opened. Try again." });
    }
  }

  return (
    <div className="grid w-full min-w-0 gap-6">
      <label className="grid max-w-sm gap-1.5 text-sm font-semibold">
        Backend
        <Select
          value={backend.id}
          onValueChange={(value) => globalThis.location.assign(`/connections?backend=${encodeURIComponent(value)}`)}
        >
          <SelectTrigger aria-label="Backend"><SelectValue /></SelectTrigger>
          <SelectContent>{backends.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}</SelectContent>
        </Select>
      </label>
      {backend.kinds.length === 0 ? (
        <p className="m-0 rounded-card border border-dashed border-input px-6 py-8 text-center text-sm text-muted-foreground">
          This backend has not declared any connection systems.
        </p>
      ) : (
        <>
          {shownDelegatedKinds.length > 0 ? (
            <AccountsSection title="User accounts" count={userRows.length}>
              <UserAccountsTable
                kinds={shownDelegatedKinds}
                rows={userRows}
                canManageConnections={canManageConnections}
                connectEnabled={delegatedConnectionsEnabled}
                currentUserId={currentUserId}
                currentUserLabel={currentUserLabel}
                confirming={confirming}
                pending={pending}
                onConnect={(connection) => void connect(connection)}
                onCancel={() => setConfirming(undefined)}
                onConfirm={setConfirming}
                onRemove={(connection) => void remove(connection)}
                onSetup={(item, connection) => {
                  setAuthorizationMode("delegated");
                  setKind(item);
                  setScopesText((connection?.spec.authorization.requestedScopes ?? suggestedScopes(item, "delegated")).join(" "));
                  setChecks({ ...IDENTITY_CHECKS_ON, ...connection?.spec.authorization.identityChecks });
                  if (connection !== undefined) {
                    setValues({
                      displayName: connection.spec.displayName,
                      ...Object.fromEntries(item.parameters.map(({ name }) => [
                        `parameter:${name}`,
                        connection.spec.parameters?.[name] ?? "",
                      ])),
                    });
                  }
                }}
              />
            </AccountsSection>
          ) : null}
          <AccountsSection
            title="Service accounts"
            count={serviceRows.length}
            badge="Tenant admins"
            add={
              serviceKinds.length ? (
                <Button aria-label="Add account" onClick={() => setPicker(true)}>
                  <PlusIcon /> Add account
                </Button>
              ) : undefined
            }
          >
            <ServiceAccountsTable
              rows={serviceRows}
              inUseConnectionIds={connections.inUseConnectionIds ?? []}
              confirming={confirming}
              pending={pending}
              lastHeartbeat={backend.lastHeartbeat}
              onCancel={() => setConfirming(undefined)}
              onConfirm={setConfirming}
              onRemove={(connection) => void remove(connection)}
            />
          </AccountsSection>
        </>
      )}
      <Dialog open={picker} onOpenChange={(open) => (open ? setPicker(true) : close())}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Add a service account</DialogTitle>
            <DialogDescription>Choose a system.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 sm:grid-cols-2">
            {serviceKinds.map((item) => (
              <Button
                key={item.kind}
                variant="outline"
                onClick={() => {
                  setPicker(false);
                  setAuthorizationMode("service");
                  setKind(item);
                  setScopesText(suggestedScopes(item, "service").join(" "));
                }}
              >
                {systemName(item.kind)}
              </Button>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={kind !== undefined}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent showCloseButton={false}>
          {kind ? (
            <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
              <DialogHeader>
                <DialogTitle>
                  {authorizationMode === "delegated" ? `Set up ${systemName(kind.kind)} OAuth app` : `Add ${systemName(kind.kind)} account`}
                </DialogTitle>
                <DialogDescription>
                  The secret is encrypted in this browser and cannot be read back.
                </DialogDescription>
              </DialogHeader>
              <Field
                hint={authorizationMode === "delegated" ? "A label for this OAuth app on the Connections page." : undefined}
                label="Name"
                value={values.displayName ?? ""}
                onChange={(value) => setValues((current) => ({ ...current, displayName: value }))}
              />
              {kind.parameters.map((item) => (
                <Field
                  key={item.name}
                  label={
                    authorizationMode === "delegated" && item.name === "cloudId"
                      ? `${systemName(kind.kind)} cloud ID`
                      : item.description || fieldLabel(item.name)
                  }
                  value={values[`parameter:${item.name}`] ?? ""}
                  onChange={(value) =>
                    setValues((current) => ({
                      ...current,
                      [`parameter:${item.name}`]: value,
                    }))
                  }
                />
              ))}
              {kind.secretFields.map((name) => (
                <Field
                  secret
                  key={name}
                  label={fieldLabel(name)}
                  value={values[`secret:${name}`] ?? ""}
                  onChange={(value) =>
                    setValues((current) => ({
                      ...current,
                      [`secret:${name}`]: value,
                    }))
                  }
                />
              ))}
              {authorizationMode === "delegated" ? <IdentityCheckFields checks={checks} onChange={setChecks} /> : null}
              <Field
                optional
                hint="The scopes this connection asks for, separated by spaces. Filled in with the backend's suggestion; change them to match your app."
                label="Scopes"
                value={scopesText}
                onChange={setScopesText}
              />
              {formMessage ? (
                <p role="alert" className="m-0 text-sm text-destructive">
                  {formMessage}
                </p>
              ) : null}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={close}>
                  Cancel
                </Button>
                <Button disabled={pending} type="submit">
                  {pending ? "Saving…" : authorizationMode === "delegated" ? "Save OAuth app" : "Add account"}
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AccountsSection({
  title,
  count,
  badge,
  add,
  children,
}: {
  title: string;
  count: number;
  badge?: string;
  add?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const contentId = useId();
  return (
    <section aria-label={title} className="w-full min-w-0 overflow-hidden rounded-card border bg-card" role="region">
      <header className="flex min-h-16 flex-wrap items-center gap-3 px-4 py-3">
        <h2 className="m-0">
          <button
            aria-controls={contentId}
            aria-expanded={open}
            className="flex cursor-pointer items-center gap-3 border-0 bg-transparent p-0 text-left text-lg font-semibold text-inherit"
            onClick={() => setOpen((current) => !current)}
            type="button"
          >
            <ChevronIcon open={open} />
            {title}
          </button>
        </h2>
        <span aria-label={`${count} ${count === 1 ? "account" : "accounts"}`} className="text-xs text-muted-foreground">{count}</span>
        {badge ? <span className="rounded-full bg-mute px-2 py-1 text-xs font-semibold text-muted-foreground">{badge}</span> : null}
        {add ? <span className="ml-auto">{add}</span> : null}
      </header>
      <div hidden={!open} id={contentId}>
        {children}
      </div>
    </section>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg aria-hidden="true" className={`size-4 transition-transform ${open ? "rotate-90" : ""}`} fill="none" viewBox="0 0 16 16">
      <path d="m6 3 5 5-5 5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg aria-hidden="true" className="size-4" fill="none" viewBox="0 0 16 16">
      <path d="M8 3v10M3 8h10" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5" />
    </svg>
  );
}

function SystemCell({ system, name }: { system: string; name?: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span aria-hidden="true" className="inline-flex size-7 shrink-0 items-center justify-center rounded-control bg-primary text-xs font-bold text-primary-foreground">
        {system.slice(0, 1).toUpperCase()}
      </span>
      <span className="min-w-0 break-words">
        <strong>{system}</strong>
        {name ? <> · {name}</> : null}
      </span>
    </span>
  );
}

function StatusBadge({
  phase,
  empty = false,
  age,
  failure,
}: {
  phase?: string;
  empty?: boolean;
  age?: string;
  failure?: { detail: string; label: string };
}) {
  const status = empty ? { label: "Not connected", tone: "neutral" as const } : phaseStatus(phase);
  const context = failure?.label.toLowerCase() ?? age?.replace(/^(\d+) s ago$/u, "$1s ago");
  const palette =
    status.tone === "success"
      ? "bg-green-50 text-green-800"
      : status.tone === "danger"
        ? "bg-red-50 text-red-700"
        : "bg-mute text-muted-foreground";
  const dot = status.tone === "success" ? "bg-green-600" : status.tone === "danger" ? "bg-red-600" : "bg-muted-foreground";
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-1 text-xs font-semibold ${palette}`} title={failure?.detail}>
      <span aria-hidden="true" className={`size-1.5 rounded-full ${dot}`} />
      {status.label}{context ? ` (${context})` : ""}
    </span>
  );
}

function UserAccountsTable({
  kinds,
  rows,
  canManageConnections,
  connectEnabled,
  currentUserId,
  currentUserLabel,
  confirming,
  pending,
  onConnect,
  onCancel,
  onConfirm,
  onRemove,
  onSetup,
}: {
  kinds: ConnectionKindDeclaration[];
  rows: ConnectionSummary[];
  canManageConnections: boolean;
  connectEnabled: boolean;
  currentUserId?: string;
  currentUserLabel?: string;
  confirming?: string;
  pending: boolean;
  onConnect(connection: ConnectionSummary): void;
  onCancel(): void;
  onConfirm(id: string): void;
  onRemove(connection: ConnectionSummary): void;
  onSetup(kind: ConnectionKindDeclaration, connection?: ConnectionSummary): void;
}) {
  const declaredKinds = new Map(kinds.map((kind) => [kind.kind, kind]));
  const items: Array<{ kind: ConnectionKindDeclaration; connection?: ConnectionSummary }> = [];
  for (const kind of kinds) {
    const connections = rows.filter(({ spec }) => spec.connectionKind === kind.kind);
    if (connections.length === 0) items.push({ kind });
    else items.push(...connections.map((connection) => ({ kind, connection })));
  }
  for (const connection of rows.filter(({ spec }) => !declaredKinds.has(spec.connectionKind))) {
    items.push({
      connection,
      kind: {
        kind: connection.spec.connectionKind,
        modes: ["delegated"],
        secretFields: [],
        parameters: [],
      },
    });
  }
  return (
    <table aria-label="User accounts" className={`${styles.table} ${styles.userTable}`}>
      <thead>
        <tr>
          <th>System</th>
          <th>Signed in as</th>
          <th>Status</th>
          <th>OAuth callback</th>
          <th><span className="sr-only">Action</span></th>
        </tr>
      </thead>
      <tbody>
        {items.map(({ kind, connection }) => {
          const system = systemName(kind.kind);
          const account = connection?.spec.displayName ?? system;
          const canSetUp = connectEnabled && canManageConnections && kind.secretFields.length > 0 && kind.delegatedAuthorization?.owner === "backend";
          const own = connection?.spec.authorization.subjectRef === currentUserId;
          const canConnect = own && (connection?.status.phase === "AwaitingAuthorization" || connection?.status.phase === "Active");
          const canDisconnect = connection !== undefined && (own || canManageConnections);
          const failedReconnect = connection?.status.phase === "Failed" && own && canSetUp;
          const rowFailureReason = connection?.status.phase === "Failed" ? failureReason(connection) : undefined;
          return (
            <tr key={connection?.metadata.id ?? `empty:${kind.kind}`}>
              <td data-label="System"><SystemCell system={system} name={connection?.spec.displayName} /></td>
              <td data-label="Signed in as">
                {connection?.status.phase === "Active" ? (own ? currentUserLabel : undefined) ?? "Connected account" : "-"}
              </td>
              <td data-label="Status">
                <span className="grid justify-items-start gap-1">
                  <StatusBadge empty={!connection} phase={connection?.status.phase} failure={rowFailureReason} />
                </span>
              </td>
              <td data-label="OAuth callback">
                {connection?.status.authorizationCallbackUrl ? (
                  <span className="flex max-w-md min-w-0 items-start gap-1">
                    <code id={`callback-${connection.metadata.id}`} className="min-w-0 break-all text-xs">
                      {connection.status.authorizationCallbackUrl}
                    </code>
                    <CopyButton
                      label={`Copy ${account} callback URL`}
                      value={connection.status.authorizationCallbackUrl}
                      selectTargetId={`callback-${connection.metadata.id}`}
                    />
                  </span>
                ) : <span className="text-xs text-muted-foreground">-</span>}
              </td>
              <td className={styles.rowActions}>
                {connection ? (
                  <span className="inline-grid justify-items-end gap-1">
                    {failedReconnect ? (
                      <Button aria-label={`Reconnect ${account}`} disabled={pending} onClick={() => onSetup(kind, connection)}>Reconnect</Button>
                    ) : (
                      <Button
                        aria-label={`${connection.status.phase === "Active" ? "Reconnect" : "Connect"} ${account}`}
                        disabled={!connectEnabled || !canConnect || pending}
                        onClick={() => onConnect(connection)}
                      >
                        {connection.status.phase === "Active" ? "Reconnect" : "Connect"}
                      </Button>
                    )}
                    {canDisconnect ? confirming === connection.metadata.id ? (
                      <span className="inline-flex flex-nowrap items-center justify-end gap-2">
                        <Button aria-label={`Confirm disconnect ${account}`} variant="destructiveOutline" size="sm" disabled={pending} onClick={() => onRemove(connection)}>Disconnect</Button>
                        <Button aria-label={`Cancel disconnect ${account}`} variant="outline" size="sm" onClick={onCancel}>Cancel</Button>
                      </span>
                    ) : (
                      <Button aria-label={`Disconnect ${account}`} variant="destructiveOutline" disabled={pending} onClick={() => onConfirm(connection.metadata.id)}>Disconnect</Button>
                    ) : null}
                    {!connectEnabled ? <span className="text-xs text-muted-foreground">Connect is not enabled yet.</span> : null}
                  </span>
                ) : canSetUp ? (
                  <Button aria-label={`Set up ${system} OAuth app`} onClick={() => onSetup(kind)}>Set up OAuth app</Button>
                ) : (
                  <span className="text-xs text-muted-foreground">Owner setup required.</span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ServiceAccountsTable({
  rows,
  inUseConnectionIds,
  confirming,
  pending,
  lastHeartbeat,
  onCancel,
  onConfirm,
  onRemove,
}: {
  rows: ConnectionSummary[];
  inUseConnectionIds: string[];
  confirming?: string;
  pending: boolean;
  lastHeartbeat?: { at: string; ago: string };
  onCancel(): void;
  onConfirm(id: string): void;
  onRemove(connection: ConnectionSummary): void;
}) {
  if (!rows.length) return <p className="m-0 border-t px-4 py-6 text-sm text-muted-foreground">No service accounts yet.</p>;
  return (
    <table aria-label="Service accounts" className={styles.table}>
      <thead>
        <tr>
          <th>System / Name</th>
          <th>Signs in as</th>
          <th>Used by</th>
          <th>Status</th>
          <th><span className="sr-only">Action</span></th>
        </tr>
      </thead>
      <tbody>
        {rows.map((connection) => {
          const inUse = inUseConnectionIds.includes(connection.metadata.id);
          const deleting = isDeletingPhase(connection.status.phase);
          const waiting = isPendingPhase(connection.status.phase);
          const rowFailureReason = connection.status.phase === "Failed" ? failureReason(connection) : undefined;
          return (
            <tr key={connection.metadata.id}>
              <td data-label="System / Name">
                <SystemCell system={systemName(connection.spec.connectionKind)} name={connection.spec.displayName} />
              </td>
              <td data-label="Signs in as">-</td>
              <td data-label="Used by">{inUse ? "Agents" : "-"}</td>
              <td data-label="Status">
                <span className="grid justify-items-start gap-1">
                  <StatusBadge phase={connection.status.phase} age={waiting ? lastHeartbeat?.ago : undefined} failure={rowFailureReason} />
                </span>
              </td>
              <td className={styles.rowActions}>
                {deleting ? null : confirming === connection.metadata.id ? (
                  <span className="inline-flex flex-wrap items-center justify-end gap-2">
                    <span className="text-sm">Delete {connection.spec.displayName}?</span>
                    <Button variant="destructiveOutline" disabled={pending} onClick={() => onRemove(connection)}>Delete</Button>
                    <Button variant="outline" onClick={onCancel}>Cancel</Button>
                  </span>
                ) : (
                  <span className="inline-grid justify-items-end gap-1">
                    <Button variant="destructiveOutline" disabled={inUse} onClick={() => onConfirm(connection.metadata.id)}>Delete</Button>
                    {inUse ? <span className="text-xs text-muted-foreground">Agents are using this connection.</span> : null}
                  </span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
const IDENTITY_CHECK_FIELDS: Array<{ name: keyof IdentityChecks; label: string; off: string }> = [
  {
    name: "accountEmail",
    label: "Require an email on the account",
    off: "Off: people can connect an account that hides its email.",
  },
  {
    name: "verifiedSignInEmail",
    label: "Require a verified sign-in email",
    off: "Off: people whose sign-in email isn't verified can connect.",
  },
  {
    name: "sameAsSignIn",
    label: "Require the account's email to match the sign-in email",
    off: "Off: anyone who signs in here can approve with any account, and the agent then acts as that account.",
  },
];

// Each check is on unless the admin turns it off. Matching emails needs the other two, so turning either off
// turns matching off, and turning matching on turns both back on.
function IdentityCheckFields({ checks, onChange }: { checks: IdentityChecks; onChange(checks: IdentityChecks): void }) {
  function set(name: keyof IdentityChecks, on: boolean) {
    if (name === "sameAsSignIn") {
      onChange(on ? { accountEmail: true, sameAsSignIn: true, verifiedSignInEmail: true } : { ...checks, sameAsSignIn: false });
      return;
    }
    onChange({ ...checks, [name]: on, sameAsSignIn: on && checks.sameAsSignIn });
  }
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1 text-sm font-semibold">Account checks</legend>
      {IDENTITY_CHECK_FIELDS.map(({ name, label, off }) => (
        <div key={name} className="grid gap-0.5">
          <label className="flex items-center gap-2 text-sm">
            <input checked={checks[name]} type="checkbox" onChange={(event) => set(name, event.target.checked)} />
            {label}
          </label>
          <span className="pl-6 text-xs text-muted-foreground">{off}</span>
        </div>
      ))}
    </fieldset>
  );
}

function Field({
  label,
  value,
  onChange,
  hint,
  secret = false,
  optional = false,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  hint?: string;
  secret?: boolean;
  optional?: boolean;
}) {
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  return (
    <div className="grid gap-1.5 text-sm">
      <label className="font-semibold" htmlFor={inputId}>{label}</label>
      {hint ? <span className="text-xs text-muted-foreground" id={hintId}>{hint}</span> : null}
      <Input
        required={!optional}
        aria-describedby={hint ? hintId : undefined}
        autoComplete="off"
        id={inputId}
        type={secret ? "password" : "text"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
