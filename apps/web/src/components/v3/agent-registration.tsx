"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AgentLauncher, AgentSaveResult, RegisterAgentInput } from "@/lib/agent-registration.ts";

interface AgentRegistrationProps {
  launchers: AgentLauncher[];
  initialLauncherArn?: string;
  register(input: RegisterAgentInput): Promise<AgentSaveResult>;
}

export function AgentRegistration({ launchers, initialLauncherArn, register }: AgentRegistrationProps) {
  const router = useRouter();
  const initialLauncher = launchers.some((item) => item.launcherArn === initialLauncherArn)
    ? initialLauncherArn!
    : launchers[0]?.launcherArn ?? "";
  const [launcherArn, setLauncherArn] = useState(initialLauncher);
  const [tools, setTools] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string>();
  const launcher = launchers.find((item) => item.launcherArn === launcherArn);

  if (launcher === undefined) {
    return <p className="notice">No discovered launcher is available yet.</p>;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    setMessage(undefined);
    const result = await register({
      agentId: String(data.get("agentId") ?? "").trim(),
      displayName: String(data.get("displayName") ?? "").trim(),
      launcherArn,
      owner: String(data.get("owner") ?? "").trim(),
      tools,
    });
    setPending(false);
    if (result.kind === "saved") {
      router.push(`/agents/${encodeURIComponent(result.agentId)}`);
      router.refresh();
      return;
    }
    setMessage(result.message);
  }

  return (
    <form className="grid max-w-xl gap-5" onSubmit={(event) => void submit(event)}>
      <label className="grid gap-1.5 text-sm font-semibold">
        Launcher
        <select
          className="h-10 rounded-control border border-input bg-background px-3 text-sm"
          value={launcherArn}
          onChange={(event) => {
            setLauncherArn(event.target.value);
            setTools([]);
          }}
        >
          {launchers.map((item) => (
            <option key={item.launcherArn} value={item.launcherArn}>
              {item.name} · {item.backendName}
            </option>
          ))}
        </select>
      </label>
      <Field label="Agent ID" name="agentId" />
      <Field label="Name" name="displayName" />
      <Field label="Owner" name="owner" />
      <fieldset className="grid gap-2">
        <legend className="text-sm font-semibold">Tools</legend>
        {launcher.tools.length === 0 ? (
          <p className="m-0 text-sm text-muted-foreground">This backend has not declared any tools.</p>
        ) : launcher.tools.map((tool) => (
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
      {message ? <p className="m-0 text-sm text-destructive" role="alert">{message}</p> : null}
      <div><Button disabled={pending} type="submit">{pending ? "Registering…" : "Register agent"}</Button></div>
    </form>
  );
}

function Field({ label, name }: { label: string; name: string }) {
  return (
    <label className="grid gap-1.5 text-sm font-semibold">
      {label}
      <Input name={name} required />
    </label>
  );
}
