"use client";

import { useId, useState, type ReactNode } from "react";

import { inventoryText, type FixDetail, type FixEntry, type NeutralFinding } from "@/lib/backend-detail.ts";

import { CopyButton } from "./copy-button.tsx";
import { ToneChip } from "./tone-chip.tsx";

const KIND_LABELS: Record<string, string> = {
  cli: "CLI",
  terraform: "Terraform",
  policy: "Policy",
  console: "Console",
  note: "Note",
};

// Plain words are shown as a paragraph; everything else is text to paste, in a code block with a copy button.
const PROSE_KINDS = new Set(["console", "note"]);

export function findingTone(severity: string): "high" | "warn" | "mute" {
  if (severity === "critical" || severity === "high") return "high";
  if (severity === "medium") return "warn";
  return "mute";
}

function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}

function Label({ children }: { children: ReactNode }) {
  return <div className="text-xs font-semibold tracking-[.06em] text-sidebar-heading uppercase">{children}</div>;
}

function EntryText({ entry }: { entry: FixEntry }) {
  if (PROSE_KINDS.has(entry.kind)) return <p className="m-0 text-sm">{entry.text}</p>;
  return (
    <div className="relative rounded-card bg-code">
      <pre className="m-0 overflow-x-auto px-3 py-2.5 pr-10 font-mono text-xs leading-[1.6] whitespace-pre-wrap text-code-foreground [overflow-wrap:anywhere]">
        {entry.text}
      </pre>
      <CopyButton
        label="Copy"
        value={entry.text}
        className="absolute top-1.5 right-1.5 text-code-foreground hover:bg-code-foreground/15 hover:text-code-foreground"
      />
    </div>
  );
}

// One numbered step: its title, then a tab per form (CLI, Terraform, Policy, Console) when there is more than one.
function Step({ title, forms }: { title: string; forms: FixEntry[] }) {
  const [selected, setSelected] = useState(0);
  const id = useId();
  const shown = forms[selected] ?? forms[0]!;
  return (
    // A list item keeps display: list-item so its number shows; the grid sits inside it.
    <li className="pl-1">
      <div className="grid gap-2">
        <strong className="text-sm">{title}</strong>
        <div role="tablist" aria-label={title} className="flex flex-wrap gap-1.5">
          {forms.map((form, index) => (
            <button
              key={`${form.kind}-${index}`}
              id={`${id}-tab-${index}`}
              type="button"
              role="tab"
              aria-selected={index === selected}
              aria-controls={`${id}-panel`}
              onClick={() => setSelected(index)}
              className={`rounded-[6px] border px-2 py-px text-xs ${
                index === selected ? "border-border bg-mute font-semibold text-foreground" : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              {kindLabel(form.kind)}
            </button>
          ))}
        </div>
        <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${selected}`}>
          <EntryText entry={shown} />
        </div>
      </div>
    </li>
  );
}

// Consecutive entries with the same title are the forms of one step.
function steps(detail: FixDetail): Array<{ title: string; forms: FixEntry[] }> {
  const grouped: Array<{ title: string; forms: FixEntry[] }> = [];
  for (const { title, kind, text } of detail.playbook) {
    const last = grouped.at(-1);
    if (last?.title === title) last.forms.push({ kind, text });
    else grouped.push({ title, forms: [{ kind, text }] });
  }
  return grouped;
}

// A finding with the steps to fix it: who makes the change, what to know first, the numbered steps with real
// values, how to check, and how to undo. A backend that sends no steps gets its one-line fix shown instead.
export function FindingFix({ finding, scan }: { finding: NeutralFinding; scan?: ReactNode }) {
  const titleId = useId();
  const detail = finding.fixDetail;
  return (
    <article aria-labelledby={titleId} className="grid gap-3 rounded-card border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <strong id={titleId} className="text-[15px]">{finding.summary}</strong>
        <ToneChip chip={{ label: inventoryText(finding.severity), tone: findingTone(finding.severity) }} />
      </div>
      {detail === undefined ? <p className="m-0 text-sm">{finding.fix}</p> : (
        <>
          <p className="m-0 text-sm font-semibold text-warn-foreground">{detail.actor.text}</p>
          {detail.before === undefined ? null : (
            <div className="grid gap-1">
              <Label>Before you start</Label>
              <p className="m-0 text-sm">{detail.before}</p>
            </div>
          )}
          <div className="grid gap-1">
            <Label>Steps</Label>
            <ol aria-label="Steps" className="m-0 grid list-decimal gap-3 pl-5 marker:text-sm marker:font-bold">
              {steps(detail).map((step, index) => <Step key={`${index}-${step.title}`} title={step.title} forms={step.forms} />)}
            </ol>
          </div>
          {detail.verify === undefined ? null : (
            <div className="grid gap-1">
              <Label>Check</Label>
              <EntryText entry={detail.verify} />
            </div>
          )}
          {detail.undo === undefined ? null : (
            <details className="rounded-card border border-dashed border-border px-3.5 py-2.5">
              <summary className="cursor-pointer text-sm font-medium">Undo</summary>
              <div className="mt-2"><EntryText entry={detail.undo} /></div>
            </details>
          )}
        </>
      )}
      <p className="m-0 text-sm leading-9 text-muted-foreground">
        {scan === undefined ? "Then scan the backend again. The finding closes when it's fixed." : (
          <>Then {scan}. The finding closes when it&apos;s fixed.</>
        )}
      </p>
    </article>
  );
}
