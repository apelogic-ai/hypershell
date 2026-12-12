"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { useNotifications } from "@/components/notifications.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";

export type StopRunResult = { kind: "accepted" } | { kind: "refused"; message: string };
export type StopRunAction = (formData: FormData) => Promise<StopRunResult>;

export function RunStop({ runId, stop }: { runId: string; stop: StopRunAction }) {
  const router = useRouter();
  const { notify } = useNotifications();
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    const result = await stop(new FormData(event.currentTarget)).catch((): StopRunResult => ({
      kind: "refused",
      message: "The run could not be stopped. Try again.",
    }));
    setPending(false);
    if (result.kind === "refused") {
      notify({ tone: "error", title: result.message });
      return;
    }
    notify({ id: `run:${runId}:stopping`, tone: "info", title: "Run stopping." });
    router.refresh();
  }

  return (
    <section aria-labelledby="stop-run" className="grid max-w-xl gap-3">
      <h2 id="stop-run">Stop run</h2>
      <form className="grid gap-3" onSubmit={(event) => void submit(event)}>
        <input type="hidden" name="runId" value={runId} />
        <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
          Reason
          <Input required name="reason" disabled={pending} />
        </label>
        <div><Button type="submit" variant="destructive" disabled={pending}>Stop</Button></div>
      </form>
    </section>
  );
}
