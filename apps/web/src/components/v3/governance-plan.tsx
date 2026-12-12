import type { GovernancePlan, GovernanceStep } from "@/lib/backend-detail.ts";

import { CodeFragment } from "./code-fragment";

function Steps({ steps }: { steps: readonly GovernanceStep[] }) {
  return (
    <ol className="m-0 flex flex-col gap-2 pl-5 text-xs">
      {steps.map((step) => (
        <li key={step.instruction} className="pl-0.5 [overflow-wrap:anywhere]">
          <p className="m-0">{step.instruction}</p>
          {step.command === undefined ? null : <div className="mt-2"><CodeFragment label="Copy command" text={step.command.text} /></div>}
        </li>
      ))}
    </ol>
  );
}

export function GovernancePlanDetails({ plan }: { plan: GovernancePlan }) {
  return (
    <details className="rounded-control border border-border bg-background px-3 py-2 [overflow-wrap:anywhere]">
      <summary className="cursor-pointer text-sm font-semibold text-hunter">Govern this</summary>
      <div className="mt-3 flex flex-col gap-4">
        <section className="flex flex-col gap-1.5">
          <h4 className="m-0 text-xs font-bold text-foreground">What HyperShell does</h4>
          <p className="m-0 text-xs text-muted-foreground">{plan.controlPlane}</p>
        </section>
        <section className="flex flex-col gap-1.5">
          <h4 className="m-0 text-xs font-bold text-foreground">What you do</h4>
          <Steps steps={plan.customer} />
        </section>
        <section className="flex flex-col gap-1.5">
          <h4 className="m-0 text-xs font-bold text-foreground">How to check</h4>
          <Steps steps={plan.test} />
        </section>
      </div>
    </details>
  );
}
