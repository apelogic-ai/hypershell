"use client";

import { useState, type FormEvent } from "react";

import { useNotifications } from "@/components/notifications.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { AgentTestRunInput, AgentTestRunResult } from "@/lib/agent-registration.ts";

interface AgentTestRunProps {
  agentId: string;
  envelopeTools: string[];
  start(agentId: string, input: AgentTestRunInput): Promise<AgentTestRunResult>;
}

export function AgentTestRun({ agentId, envelopeTools, start }: AgentTestRunProps) {
  const { notify } = useNotifications();
  const [tools, setTools] = useState<string[]>([]);
  const [prompt, setPrompt] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("");
  const [pending, setPending] = useState(false);
  const ready = tools.length > 0
    && prompt.trim().length > 0
    && /^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(amount.trim())
    && /^[A-Z]{3}$/.test(currency.trim());

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || pending) return;
    setPending(true);
    const result = await start(agentId, {
      tools,
      prompt: prompt.trim(),
      spendCap: { amount: amount.trim(), currency: currency.trim() },
    });
    setPending(false);
    if (result.kind === "started") {
      notify({
        tone: "info",
        title: "Waiting for the backend…",
        detail: `Status: ${result.status}.`,
        action: { label: "View run", href: `/runs/${encodeURIComponent(result.requestId)}` },
        duration: null,
      });
      return;
    }
    notify({ tone: "error", title: result.message });
  }

  return (
    <section className="grid max-w-xl gap-4">
      <h2 className="m-0">Test run</h2>
      <p className="m-0 text-sm text-muted-foreground">
        Choose the tools this run may use, then set its prompt and spend cap.
      </p>
      <form className="grid gap-5" onSubmit={(event) => void submit(event)}>
        <fieldset className="grid gap-2">
          <legend className="text-sm font-semibold">Tools</legend>
          {envelopeTools.length === 0 ? (
            <p className="m-0 text-sm text-muted-foreground">This agent has no envelope tools.</p>
          ) : envelopeTools.map((tool) => (
            <label className="flex items-center gap-2 text-sm" key={tool}>
              <input
                aria-label={tool}
                checked={tools.includes(tool)}
                type="checkbox"
                onChange={(event) => setTools((current) => event.target.checked
                  ? [...current, tool]
                  : current.filter((item) => item !== tool))}
              />
              <span className="break-all font-mono">{tool}</span>
            </label>
          ))}
        </fieldset>
        <label className="grid gap-1.5 text-sm font-semibold">
          Prompt
          <textarea
            className="min-h-28 rounded-control border border-input bg-background px-3 py-2 text-sm font-normal"
            name="prompt"
            required
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </label>
        <div className="grid grid-cols-[minmax(0,1fr)_8rem] gap-3">
          <label className="grid min-w-0 gap-1.5 text-sm font-semibold">
            Spend cap
            <Input
              inputMode="decimal"
              name="amount"
              placeholder="1.00"
              required
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
          <label className="grid min-w-0 gap-1.5 text-sm font-semibold">
            Currency
            <Input
              autoCapitalize="characters"
              maxLength={3}
              name="currency"
              placeholder="USD"
              required
              value={currency}
              onChange={(event) => setCurrency(event.target.value.toUpperCase())}
            />
          </label>
        </div>
        <div><Button disabled={!ready || pending} type="submit">{pending ? "Starting…" : "Run"}</Button></div>
      </form>
    </section>
  );
}
