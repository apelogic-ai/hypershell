"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { useNotifications } from "@/components/notifications.tsx";

import type { HeldRunDecisionResult } from "./actions.ts";

type Decide = (formData: FormData) => Promise<HeldRunDecisionResult>;

export function HeldRunDecisions({ runId, decide }: { runId: string; decide: Decide }) {
  const router = useRouter();
  const { notify } = useNotifications();
  const [pending, setPending] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const decision = submitter instanceof HTMLButtonElement ? submitter.value : "";
    const formData = new FormData(event.currentTarget);
    formData.set("decision", decision);
    setPending(true);
    const result = await decide(formData).catch((): HeldRunDecisionResult => ({
      kind: "refused",
      message: "The run decision could not be saved. Try again.",
    }));
    setPending(false);
    if (result.kind === "refused") {
      notify({ tone: "error", title: result.message });
      return;
    }
    notify({
      id: `held-run:${runId}:${result.decision}`,
      tone: "success",
      title: result.decision === "approved" ? "Run approved." : "Run denied.",
    });
    router.refresh();
  };

  return (
    <form className="decisions" onSubmit={(event) => void submit(event)}>
      <input type="hidden" name="runId" value={runId} />
      <button disabled={pending} type="submit" name="decision" value="approved">Approve</button>
      <button disabled={pending} type="submit" name="decision" value="denied">Deny</button>
    </form>
  );
}
