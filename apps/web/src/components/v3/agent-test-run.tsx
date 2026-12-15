"use client";

import Link from "@/components/link.tsx";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button.tsx";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { AgentTestRunInput, AgentTestRunResult } from "@/lib/agent-registration.ts";

const CURRENCIES = ["USD", "EUR", "GBP"];

interface AgentTestRunProps {
  agentId: string;
  agentName: string;
  // Names of the entries that start this agent and of the places its tools come from, as the backend reports them.
  entries: string[];
  toolSources: string[];
  tools: string[];
  start(agentId: string, input: AgentTestRunInput): Promise<AgentTestRunResult>;
}

// The spend cap is a decimal amount above zero.
export function inputProblem(prompt: string, amount: string): string | undefined {
  if (prompt.trim().length === 0) return "Enter a prompt.";
  const cap = amount.trim();
  if (!/^(0|[1-9][0-9]*)(\.[0-9]+)?$/u.test(cap) || Number(cap) <= 0) return "Enter a spend cap above 0.";
  return undefined;
}

function toolNote(tools: string[], toolSources: string[]): string | undefined {
  if (tools.length === 0) return "No tools";
  return toolSources.length === 0 ? undefined : `From ${toolSources.join(", ")}.`;
}

// The Test run button and its dialog. Run starts the run and opens its run page; nothing runs on the agent page.
export function AgentTestRun({ agentId, agentName, entries, toolSources, tools, start }: AgentTestRunProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [prompt, setPrompt] = useState("");
  // Filled in, as in the design: a placeholder would read as a value the run doesn't have.
  const [amount, setAmount] = useState("1.00");
  const [currency, setCurrency] = useState(CURRENCIES[0]!);
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<{ message: string; findings?: true }>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const problem = inputProblem(prompt, amount);
    if (problem !== undefined) {
      setRefusal({ message: problem });
      return;
    }
    setPending(true);
    setRefusal(undefined);
    const result = await start(agentId, {
      tools: tools.filter((tool) => chosen.includes(tool)),
      prompt: prompt.trim(),
      spendCap: { amount: amount.trim(), currency },
    });
    if (result.kind === "started") {
      router.push(`/runs/${encodeURIComponent(result.requestId)}`);
      return;
    }
    setPending(false);
    setRefusal({ message: result.message, ...(result.findings ? { findings: true as const } : {}) });
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) setOpen(next); }}>
      <DialogTrigger asChild><Button>Test run</Button></DialogTrigger>
      <DialogContent className="max-h-dvh content-start gap-5 overflow-y-auto max-sm:h-dvh max-sm:max-w-none max-sm:rounded-none max-sm:border-0 sm:max-w-xl">
        <div className="grid gap-1 pr-8">
          <DialogTitle className="text-lg font-bold text-hunter">Test run</DialogTitle>
          <DialogDescription>
            {entries.length === 0 ? agentName : `${agentName} · through ${entries.join(", ")}`}
          </DialogDescription>
        </div>
        <form className="grid content-start gap-5" noValidate onSubmit={(event) => void submit(event)}>
          <label className="grid gap-1.5 text-sm font-semibold">
            Prompt
            <textarea
              className="min-h-28 rounded-control border border-input bg-background px-3 py-2 text-sm font-normal placeholder:text-muted-foreground/50"
              name="prompt"
              required
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </label>
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-semibold">Tools</legend>
            {tools.map((tool) => (
              <label className="flex items-center gap-2 text-sm" key={tool}>
                <input
                  aria-label={tool}
                  checked={chosen.includes(tool)}
                  type="checkbox"
                  onChange={(event) => setChosen((current) => event.target.checked
                    ? [...current, tool]
                    : current.filter((item) => item !== tool))}
                />
                <span className="break-all font-mono">{tool}</span>
              </label>
            ))}
            {toolNote(tools, toolSources) === undefined ? null
              : <p className="m-0 text-xs text-muted-foreground">{toolNote(tools, toolSources)}</p>}
          </fieldset>
          <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-3">
            <label className="grid min-w-0 gap-1.5 text-sm font-semibold">
              Spend cap
              <Input
                inputMode="decimal"
                name="amount"
                className="placeholder:text-muted-foreground/50"
                placeholder="1.00"
                required
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
              />
            </label>
            <label className="grid min-w-0 gap-1.5 text-sm font-semibold">
              Currency
              <select
                className="h-10 rounded-control border border-input bg-background px-2 text-sm font-normal"
                name="currency"
                required
                value={currency}
                onChange={(event) => setCurrency(event.target.value)}
              >
                {CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
              </select>
            </label>
          </div>
          {refusal === undefined ? null : (
            <p className="notice m-0" role="alert">
              {refusal.message}
              {refusal.findings ? <> <Link href={`/agents/${encodeURIComponent(agentId)}?tab=findings`}>Findings</Link></> : null}
            </p>
          )}
          <div className="grid gap-2 border-t border-border pt-4">
            <div className="flex justify-end gap-2">
              <DialogClose asChild><Button disabled={pending} type="button" variant="outline">Cancel</Button></DialogClose>
              <Button disabled={pending} type="submit">{pending ? "Starting…" : "Run"}</Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
