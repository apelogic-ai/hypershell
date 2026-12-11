"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { encryptConnectionValue } from "@/lib/connection-value.ts";
import {
  connectionName,
  systemName,
  type ConnectionBackend,
  type ConnectionKindDeclaration,
  type ConnectionList,
  type ConnectionSummary,
  type CreateConnectionInput,
} from "@/lib/connections.ts";
import { ToneChip } from "./tone-chip";

export type CreateConnectionResult = { kind: "created"; name: string; phase?: string } | { kind: "refused"; message: string };
export type DeleteConnectionResult = { kind: "accepted"; phase?: string } | { kind: "refused"; message: string };
interface ConnectionsProps {
  backends: ConnectionBackend[];
  selectedBackendId?: string;
  connections: ConnectionList;
  createConnection(input: CreateConnectionInput): Promise<CreateConnectionResult>;
  deleteConnection(id: string): Promise<DeleteConnectionResult>;
}

const fieldLabel = (name: string) => {
  const words = name
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/[-_]+/gu, " ")
    .toLowerCase();
  return `${words[0]?.toUpperCase() ?? ""}${words.slice(1)}`;
};
const phaseChip = (phase?: string) =>
  phase === "Active"
    ? { label: "Ready", tone: "good" as const }
    : phase === "Failed"
      ? { label: "Failed", tone: "bad" as const }
      : phase === "Revoking"
        ? { label: "Deleting", tone: "warn" as const }
        : phase === "Revoked"
          ? { label: "Deleted", tone: "mute" as const }
          : phase === "Provisioning" || phase === "Unverified"
            ? { label: "Setting up", tone: "info" as const }
            : { label: phase || "Not reported", tone: "mute" as const };
const reason = (connection: ConnectionSummary) => {
  const conditions = connection.status.conditions ?? [];
  for (let index = conditions.length - 1; index >= 0; index -= 1) {
    const condition = conditions[index];
    if (condition?.message || condition?.reason) return condition.message ?? condition.reason;
  }
  return undefined;
};

export function Connections({ backends, selectedBackendId, connections, createConnection, deleteConnection }: ConnectionsProps) {
  const router = useRouter();
  const selected = selectedBackendId === undefined ? backends[0] : backends.find(({ id }) => id === selectedBackendId);
  const [picker, setPicker] = useState(false);
  const [kind, setKind] = useState<ConnectionKindDeclaration>();
  const [values, setValues] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string>();
  const [confirming, setConfirming] = useState<string>();
  if (!selected)
    return <p className="m-0 text-sm text-muted-foreground">{backends.length === 0 ? "No backends are connected." : "This backend is not connected to your organization."}</p>;
  const backend = selected;
  const scoped = connections.items.filter(({ spec }) => spec.backendRef.id === backend.id);
  const delegatedKinds = backend.kinds.filter(({ modes }) => modes.includes("delegated"));
  const serviceKinds = backend.kinds.filter(({ modes, secretFields }) => modes.includes("service") && secretFields.length > 0 && backend.encryptionKeys.length > 0);
  const userRows = scoped.filter(({ spec }) => spec.authorization.mode === "delegated");
  const serviceRows = scoped.filter(({ spec }) => spec.authorization.mode === "service");
  const close = () => {
    if (!pending) {
      setPicker(false);
      setKind(undefined);
      setValues({});
      setMessage(undefined);
    }
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!kind) return;
    setPending(true);
    setMessage(undefined);
    try {
      const displayName = values.displayName?.trim() ?? "";
      const name = connectionName(displayName);
      const parameters = Object.fromEntries(kind.parameters.map(({ name }) => [name, values[`parameter:${name}`] ?? ""]));
      const secret = Object.fromEntries(kind.secretFields.map((name) => [name, values[`secret:${name}`] ?? ""]));
      const encryptedValue = await encryptConnectionValue({
        backendId: backend.id,
        connectionKind: kind.kind,
        name,
        mode: "service",
        parameters,
        value: secret,
        encryptionKeys: backend.encryptionKeys,
      });
      const result = await createConnection({
        backendId: backend.id,
        connectionKind: kind.kind,
        mode: "service",
        name,
        displayName,
        parameters,
        encryptedValue,
      });
      if (result.kind === "refused") {
        setMessage(result.message);
        return;
      }
      setValues({});
      setKind(undefined);
      setPicker(false);
      setMessage(`${result.name} added · ${phaseChip(result.phase).label}`);
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The account could not be added. Try again.");
    } finally {
      setPending(false);
    }
  }

  async function remove(connection: ConnectionSummary) {
    setPending(true);
    const result = await deleteConnection(connection.metadata.id);
    setPending(false);
    setConfirming(undefined);
    setMessage(result.kind === "accepted" ? "Connection deletion started." : result.message);
    router.refresh();
  }

  return (
    <div className="grid w-full min-w-0 gap-6">
      <label className="grid max-w-sm gap-1.5 text-sm font-semibold">
        Backend
        <select
          aria-label="Backend"
          className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          value={backend.id}
          onChange={(event) => globalThis.location.assign(`/connections?backend=${encodeURIComponent(event.target.value)}`)}
        >
          {backends.map((backend) => (
            <option key={backend.id} value={backend.id}>
              {backend.name}
            </option>
          ))}
        </select>
      </label>
      {backend.kinds.length === 0 ? (
        <p className="m-0 rounded-card border border-dashed border-input px-6 py-8 text-center text-sm text-muted-foreground">
          This backend has not declared any connection systems.
        </p>
      ) : (
        <>
          {delegatedKinds.length > 0 || userRows.length > 0 ? (
            <AccountsSection title="User accounts" count={userRows.length}>
              <AccountsTable label="User accounts" rows={userRows} empty="No user accounts yet." action={() => null} />
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {delegatedKinds.map((item) => (
                  <div className="flex items-center justify-between rounded-md border px-3 py-2" key={item.kind}>
                    <span className="font-semibold">{systemName(item.kind)}</span>
                    <span className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground">Coming soon</span>
                      <Button aria-label={`Connect ${systemName(item.kind)}`} disabled>
                        Connect
                      </Button>
                    </span>
                  </div>
                ))}
              </div>
            </AccountsSection>
          ) : null}
          <AccountsSection
            title="Service accounts"
            count={serviceRows.length}
            add={
              serviceKinds.length ? (
                <Button aria-label="Add account" onClick={() => setPicker(true)}>
                  + Add account
                </Button>
              ) : undefined
            }
          >
            <AccountsTable
              label="Service accounts"
              rows={serviceRows}
              empty="No service accounts yet."
              detail={(connection) => ((connections.inUseConnectionIds ?? []).includes(connection.metadata.id) ? "Agents are using this connection." : reason(connection))}
              action={(connection) =>
                confirming === connection.metadata.id ? (
                  <span className="flex flex-wrap items-center justify-end gap-2">
                    <span>Delete {connection.spec.displayName}?</span>
                    <Button variant="destructive" disabled={pending} onClick={() => void remove(connection)}>
                      Delete
                    </Button>
                    <Button variant="outline" onClick={() => setConfirming(undefined)}>
                      Cancel
                    </Button>
                  </span>
                ) : (
                  <Button
                    variant="outline"
                    disabled={(connections.inUseConnectionIds ?? []).includes(connection.metadata.id)}
                    onClick={() => setConfirming(connection.metadata.id)}
                  >
                    Delete
                  </Button>
                )
              }
            />
          </AccountsSection>
        </>
      )}
      {message ? (
        <p aria-live="polite" className="m-0 text-sm">
          {message}
        </p>
      ) : null}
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
                  setKind(item);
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
                <DialogTitle>Add {systemName(kind.kind)} account</DialogTitle>
                <DialogDescription>The secret is encrypted in this browser and cannot be read back.</DialogDescription>
              </DialogHeader>
              <Field label="Name" value={values.displayName ?? ""} onChange={(value) => setValues((current) => ({ ...current, displayName: value }))} />
              {kind.parameters.map((item) => (
                <Field
                  key={item.name}
                  label={item.description || fieldLabel(item.name)}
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
              {message ? (
                <p role="alert" className="m-0 text-sm text-destructive">
                  {message}
                </p>
              ) : null}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={close}>
                  Cancel
                </Button>
                <Button disabled={pending} type="submit">
                  {pending ? "Adding…" : "Add account"}
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AccountsSection({ title, count, add, children }: { title: string; count: number; add?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="grid w-full min-w-0 gap-3" role="region">
      <header className="flex items-center gap-3">
        <h2 className="m-0 text-lg font-semibold">{title}</h2>
        <span className="rounded-full bg-mute px-2 py-0.5 text-xs font-semibold">{count}</span>
        <span className="ml-auto">{add}</span>
      </header>
      {children}
    </section>
  );
}
function AccountsTable({
  label,
  rows,
  empty,
  detail = reason,
  action,
}: {
  label: string;
  rows: ConnectionSummary[];
  empty: string;
  detail?(connection: ConnectionSummary): string | undefined;
  action(connection: ConnectionSummary): React.ReactNode;
}) {
  if (!rows.length) return <p className="m-0 rounded-card border border-dashed border-input px-6 py-8 text-center text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="w-full min-w-0 rounded-card border">
      <table aria-label={label} className="w-full table-fixed text-left text-sm">
        <thead className="bg-table-head text-xs text-muted-foreground">
          <tr>
            <th className="w-[30%] px-2 py-2 sm:px-4">System / Name</th>
            <th className="w-[18%] px-2 py-2 sm:px-4">Status</th>
            <th className="w-[27%] px-2 py-2 sm:px-4">Detail</th>
            <th className="w-[25%] px-2 py-2 sm:px-4">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((connection) => (
            <tr className="border-t" key={connection.metadata.id}>
              <td className="break-words px-2 py-3 sm:px-4">
                <strong>{systemName(connection.spec.connectionKind)}</strong> · {connection.spec.displayName}
              </td>
              <td className="px-2 py-3 sm:px-4">
                <ToneChip chip={phaseChip(connection.status.phase)} />
              </td>
              <td className="break-words px-2 py-3 text-muted-foreground sm:px-4">{detail(connection) ?? "-"}</td>
              <td className="px-2 py-3 text-right sm:px-4">{action(connection)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function Field({ label, value, onChange, secret = false }: { label: string; value: string; onChange(value: string): void; secret?: boolean }) {
  return (
    <label className="grid gap-1.5 text-sm font-semibold">
      {label}
      <Input required autoComplete={secret ? "new-password" : "off"} type={secret ? "password" : "text"} value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}
