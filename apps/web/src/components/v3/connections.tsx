"use client";

import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { encryptConnectionValue } from "@/lib/connection-value.ts";
import {
  connectionName,
  type ConnectionList,
  type ConnectionSummary,
  type CreateJiraConnectionInput,
  type JiraProvider,
} from "@/lib/connections.ts";

export type ResolveJiraSiteResult =
  | { kind: "resolved"; cloudId: string }
  | { kind: "refused"; message: string };

export type CreateJiraConnectionResult =
  | { kind: "created"; name: string; phase?: string }
  | { kind: "refused"; message: string };

export type DeleteConnectionResult =
  | { kind: "accepted"; phase?: string }
  | { kind: "refused"; message: string };

interface ConnectionsProps {
  providers: JiraProvider[];
  connections: ConnectionList;
  resolveSite: (address: string) => Promise<ResolveJiraSiteResult>;
  createConnection: (input: CreateJiraConnectionInput) => Promise<CreateJiraConnectionResult>;
  deleteConnection: (connectionId: string) => Promise<DeleteConnectionResult>;
}

function Field({ label, name, type = "text", placeholder, autoComplete }: {
  label: string;
  name: string;
  type?: string;
  placeholder?: string;
  autoComplete?: string;
}) {
  return (
    <label className="grid gap-1.5 text-sm font-semibold text-foreground">
      {label}
      <Input name={name} type={type} placeholder={placeholder} autoComplete={autoComplete} required />
    </label>
  );
}

function phaseText(phase: string | undefined): string {
  if (phase === "Active") return "Ready";
  if (phase === "Revoking") return "Deleting";
  if (phase === "Revoked") return "Deleted";
  return "Setting up";
}

export function Connections({ providers, connections, resolveSite, createConnection, deleteConnection }: ConnectionsProps) {
  const [selected, setSelected] = useState<string>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string>();
  const [created, setCreated] = useState<{ backendId: string; name: string; phase?: string }>();
  const [confirmingDelete, setConfirmingDelete] = useState<string>();
  const [deleting, setDeleting] = useState<string>();
  const [deleteResults, setDeleteResults] = useState<Record<string, DeleteConnectionResult>>({});
  const inUse = new Set(connections.inUseConnectionIds ?? []);

  async function submit(provider: JiraProvider, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage(undefined);
    const form = new FormData(event.currentTarget);
    const displayName = String(form.get("displayName") ?? "").trim();
    const siteAddress = String(form.get("siteAddress") ?? "");
    const clientId = String(form.get("clientId") ?? "");
    const clientSecret = String(form.get("clientSecret") ?? "");
    try {
      const name = connectionName(displayName);
      const site = await resolveSite(siteAddress);
      if (site.kind === "refused") {
        setMessage(site.message);
        return;
      }
      const parameters = { cloudId: site.cloudId };
      const encryptedValue = await encryptConnectionValue({
        backendId: provider.backendId,
        connectionKind: "jira",
        name,
        mode: "service",
        parameters,
        value: { clientId, clientSecret },
        encryptionKeys: provider.encryptionKeys,
      });
      const result = await createConnection({
        backendId: provider.backendId,
        name,
        displayName,
        cloudId: site.cloudId,
        encryptedValue,
      });
      if (result.kind === "refused") {
        setMessage(result.message);
        return;
      }
      setCreated({ backendId: provider.backendId, name: result.name, phase: result.phase });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Jira connection could not be added. Try again.");
    } finally {
      setPending(false);
    }
  }

  async function remove(connection: ConnectionSummary) {
    setDeleting(connection.metadata.id);
    const result = await deleteConnection(connection.metadata.id);
    setDeleteResults((current) => ({ ...current, [connection.metadata.id]: result }));
    setConfirmingDelete(undefined);
    setDeleting(undefined);
  }

  if (providers.length === 0 && connections.items.length === 0) {
    return <p className="m-0 text-sm text-muted-foreground">Jira is not available on a connected backend.</p>;
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {connections.items.map((connection) => {
        const id = connection.metadata.id;
        const used = inUse.has(id);
        const confirming = confirmingDelete === id;
        const result = deleteResults[id];
        const removing = deleting === id;
        const canDelete = !used && connection.status.phase !== "Revoking" && connection.status.phase !== "Revoked";
        return (
          <Card key={id}>
            <CardHeader className="grid-cols-[1fr_auto]">
              <div className="grid gap-2">
                <CardTitle><h2>{connection.spec.displayName}</h2></CardTitle>
                <CardDescription>Jira · {phaseText(result?.kind === "accepted" ? result.phase : connection.status.phase)}</CardDescription>
              </div>
              {confirming || result !== undefined ? null : (
                <div className="grid justify-items-end gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!canDelete}
                    onClick={() => setConfirmingDelete(id)}
                  >Delete</Button>
                  {used ? <p className="m-0 text-right text-xs text-muted-foreground">Agents are using this connection.</p> : null}
                </div>
              )}
            </CardHeader>
            {confirming ? (
              <CardContent className="grid gap-3">
                <p className="m-0 text-sm font-semibold">Delete {connection.spec.displayName}?</p>
                <div className="flex gap-2">
                  <Button type="button" variant="destructive" disabled={removing} onClick={() => void remove(connection)}>
                    {removing ? "Deleting…" : "Delete"}
                  </Button>
                  <Button type="button" variant="outline" disabled={removing} onClick={() => setConfirmingDelete(undefined)}>Cancel</Button>
                </div>
              </CardContent>
            ) : result !== undefined ? (
              <CardContent aria-live="polite">
                {result.kind === "accepted" ? (
                  <p className="m-0 text-sm font-semibold text-hunter">Connection deletion started.</p>
                ) : (
                  <p role="alert" className="m-0 text-sm text-destructive">{result.message}</p>
                )}
              </CardContent>
            ) : null}
          </Card>
        );
      })}
      {providers.map((provider) => {
        const open = selected === provider.backendId;
        const result = created?.backendId === provider.backendId ? created : undefined;
        return (
          <Card key={provider.backendId} className={open || result ? "sm:col-span-2" : undefined}>
            <CardHeader className="grid-cols-[1fr_auto]">
              <div className="grid gap-2">
                <CardTitle><h2>Jira</h2></CardTitle>
                <CardDescription>{provider.backendName}</CardDescription>
              </div>
              {open || result ? null : <Button type="button" onClick={() => { setSelected(provider.backendId); setMessage(undefined); }}>Add</Button>}
            </CardHeader>
            {result ? (
              <CardContent className="grid gap-1" aria-live="polite">
                <p className="m-0 text-sm font-semibold text-hunter">Jira connection added.</p>
                <p className="m-0 text-sm text-muted-foreground">{result.name} · {phaseText(result.phase)}</p>
              </CardContent>
            ) : open ? (
              <CardContent>
                <form className="grid gap-4 sm:grid-cols-2" onSubmit={(event) => void submit(provider, event)}>
                  <Field label="Name" name="displayName" autoComplete="off" />
                  <Field label="Jira site address" name="siteAddress" type="url" placeholder="https://example.atlassian.net" autoComplete="url" />
                  <Field label="Client ID" name="clientId" autoComplete="off" />
                  <Field label="Client secret" name="clientSecret" type="password" autoComplete="new-password" />
                  {message === undefined ? null : <p role="alert" className="m-0 text-sm text-destructive sm:col-span-2">{message}</p>}
                  <div className="flex gap-2 sm:col-span-2">
                    <Button type="submit" disabled={pending}>{pending ? "Adding…" : "Add connection"}</Button>
                    <Button type="button" variant="outline" disabled={pending} onClick={() => { setSelected(undefined); setMessage(undefined); }}>Cancel</Button>
                  </div>
                </form>
              </CardContent>
            ) : null}
          </Card>
        );
      })}
    </div>
  );
}
