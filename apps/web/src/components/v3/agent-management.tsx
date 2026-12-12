"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import type { AgentRemoveResult, AgentSaveResult } from "@/lib/agent-registration.ts";

interface AgentManagementProps {
  agentId: string;
  availableTools: string[];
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
  const [tools, setTools] = useState(selectedTools);
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<string>();

  async function save() {
    setPending(true);
    setMessage(undefined);
    const result = await edit(agentId, tools);
    setPending(false);
    setMessage(result.kind === "saved" ? "Envelope saved." : result.message);
    if (result.kind === "saved") router.refresh();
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
      <fieldset className="grid gap-2">
        <legend className="text-sm font-semibold">Envelope tools</legend>
        {availableTools.length === 0 ? (
          <p className="m-0 text-sm text-muted-foreground">This backend has not declared any tools.</p>
        ) : availableTools.map((tool) => (
          <label className="flex items-center gap-2 text-sm" key={tool}>
            <input
              checked={tools.includes(tool)}
              type="checkbox"
              onChange={(event) => setTools((current) =>
                event.target.checked ? [...current, tool] : current.filter((item) => item !== tool)
              )}
            />
            <span className="font-mono">{tool}</span>
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button disabled={pending} onClick={() => void save()}>Save envelope</Button>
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
