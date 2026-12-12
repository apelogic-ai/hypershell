"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { useNotifications } from "@/components/notifications.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { AgentRemoveResult, AgentSaveResult, AgentTool } from "@/lib/agent-registration.ts";

interface AgentManagementProps {
  agentId: string;
  availableTools: AgentTool[];
  selectedTools: string[];
  edit(agentId: string, tools: string[]): Promise<AgentSaveResult>;
  remove(agentId: string): Promise<AgentRemoveResult>;
}

export function AgentManagement({
  agentId,
  availableTools,
  selectedTools,
  edit,
  remove,
}: AgentManagementProps) {
  const router = useRouter();
  const { notify } = useNotifications();
  const [tools, setTools] = useState(selectedTools);
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState(selectedTools.length > 0);
  const [message, setMessage] = useState<string>();

  async function save() {
    setPending(true);
    setMessage(undefined);
    const result = await edit(agentId, tools);
    setPending(false);
    if (result.kind === "saved") {
      notify({ tone: "success", title: "Envelope saved." });
      router.refresh();
    } else {
      setMessage(result.message);
    }
  }

  async function unregister() {
    setPending(true);
    setMessage(undefined);
    const result = await remove(agentId);
    setPending(false);
    if (result.kind === "removed") {
      router.push("/agents");
      router.refresh();
      return;
    }
    setConfirming(false);
    setMessage(result.message);
  }

  return (
    <section className="grid max-w-xl gap-4">
      <h2 className="m-0">Manage agent</h2>
      {editing ? (
        <fieldset className="grid gap-2">
          <legend className="text-sm font-semibold">Envelope tools</legend>
          {availableTools.length === 0 ? (
            <p className="m-0 text-sm text-muted-foreground">This backend has not declared any tools.</p>
          ) : availableTools.map((tool) => (
            <label className="flex items-center gap-2 text-sm" key={tool.name}>
              <input
                aria-label={tool.name}
                checked={tools.includes(tool.name)}
                type="checkbox"
                onChange={(event) => setTools((current) =>
                  event.target.checked ? [...current, tool.name] : current.filter((item) => item !== tool.name)
                )}
              />
              <span className="font-mono">{tool.name}</span>
              {tool.action === undefined ? null : (
                <span className="rounded-control border border-input px-1.5 py-0.5 text-xs text-muted-foreground">
                  {tool.action[0]!.toUpperCase()}{tool.action.slice(1)}
                </span>
              )}
            </label>
          ))}
        </fieldset>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {editing ? (
          <Button disabled={pending} onClick={() => void save()}>Save envelope</Button>
        ) : (
          <Button disabled={pending} onClick={() => setEditing(true)}>Edit envelope</Button>
        )}
        <Button disabled={pending} variant="outline" onClick={() => setConfirming(true)}>Unregister</Button>
      </div>
      {confirming ? (
        <div className="grid gap-3 rounded-card border border-input p-4">
          <strong>Unregister this agent?</strong>
          <p className="m-0 text-sm">The agent identity and envelope will be removed.</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={pending} variant="destructive" onClick={() => void unregister()}>Unregister agent</Button>
            <Button disabled={pending} variant="outline" onClick={() => setConfirming(false)}>Cancel</Button>
          </div>
        </div>
      ) : null}
      {message ? <p aria-live="polite" className="m-0 text-sm">{message}</p> : null}
    </section>
  );
}
