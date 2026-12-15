"use client";

import { useEffect, useState } from "react";
import Link from "@/components/link.tsx";
import { useRouter } from "next/navigation";

import { useNotifications } from "@/components/notifications.tsx";
import {
  DELEGATED_AUTHORIZATION_STORAGE_KEY,
  delegatedAuthorizationState,
  readReturnedSessionId,
} from "@/lib/delegated-authorization.ts";

type ReadAuthorizationResult =
  | { kind: "waiting" }
  | { kind: "redirect"; authorizationUrl: string }
  | { kind: "refused"; message: string };
type ConfirmAuthorizationResult = { kind: "confirmed" } | { kind: "refused"; message: string };
type ConnectionAuthorizationOutcome =
  | { kind: "waiting" }
  | { kind: "connected" }
  | { kind: "refused"; message: string; system?: string };

const sentence = (message: string) => /[.!?]$/u.test(message) ? message : `${message}.`;
const resultRefusal = (message: string, system?: string) =>
  system
    ? `${sentence(message)} Sign in to ${system} with the same work email you use for HyperShell, then try again.`
    : `${sentence(message)} Return to Connections and try again.`;

export function AuthorizationWaiting({
  readAuthorization,
  pollMs = 1_000,
}: {
  readAuthorization(connectionId: string, requestId: string): Promise<ReadAuthorizationResult>;
  pollMs?: number;
}) {
  const [message, setMessage] = useState("Preparing the secure sign-in link…");

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const state = delegatedAuthorizationState(sessionStorage.getItem(DELEGATED_AUTHORIZATION_STORAGE_KEY));
    if (state === undefined) {
      setMessage("This authorization request is missing or invalid. Return to Connections and try again.");
      return () => { active = false; };
    }
    const check = async () => {
      const result = await readAuthorization(state.connectionId, state.authorizationRequestId);
      if (!active) return;
      if (result.kind === "redirect") {
        globalThis.location.assign(result.authorizationUrl);
      } else if (result.kind === "waiting") {
        timer = setTimeout(() => void check(), pollMs);
      } else {
        setMessage(result.message);
      }
    };
    void check();
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [pollMs, readAuthorization]);

  return <p aria-live="polite" className="m-0 text-sm text-muted-foreground">{message}</p>;
}

export function AuthorizationResult({
  confirmAuthorization,
  readConnectionOutcome,
  pollMs = 1_000,
  returnMs = 1_500,
}: {
  confirmAuthorization(connectionId: string, requestId: string, sessionUri: string): Promise<ConfirmAuthorizationResult>;
  readConnectionOutcome(connectionId: string): Promise<ConnectionAuthorizationOutcome>;
  pollMs?: number;
  returnMs?: number;
}) {
  const { replace } = useRouter();
  const { notify } = useNotifications();
  const [message, setMessage] = useState("Finishing the connection…");
  const [returnPath, setReturnPath] = useState<string>();

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const state = delegatedAuthorizationState(sessionStorage.getItem(DELEGATED_AUTHORIZATION_STORAGE_KEY));
    const sessionUri = readReturnedSessionId(new URLSearchParams(globalThis.location.search));
    if (state === undefined || sessionUri === undefined) {
      setMessage("This authorization return is missing or invalid. Return to Connections and try again.");
      setReturnPath("/connections");
      return () => { active = false; };
    }
    const connectionsPath = `/connections?backend=${encodeURIComponent(state.backendId)}`;
    const checkOutcome = async () => {
      const outcome = await readConnectionOutcome(state.connectionId);
      if (!active) return;
      if (outcome.kind === "waiting") {
        timer = setTimeout(() => void checkOutcome(), pollMs);
        return;
      }
      if (outcome.kind === "refused") {
        setMessage(resultRefusal(outcome.message, outcome.system));
        setReturnPath(connectionsPath);
        return;
      }
      notify({
        id: `connection:${state.connectionId}:connected`,
        tone: "success",
        title: "Account connected.",
      });
      setMessage("Returning to Connections…");
      timer = setTimeout(
        () => {
          sessionStorage.removeItem(DELEGATED_AUTHORIZATION_STORAGE_KEY);
          replace(connectionsPath);
        },
        returnMs,
      );
    };
    const finish = async () => {
      const result = await confirmAuthorization(state.connectionId, state.authorizationRequestId, sessionUri);
      if (!active) return;
      if (result.kind === "refused") {
        setMessage(resultRefusal(result.message));
        setReturnPath(connectionsPath);
        return;
      }
      setMessage("Checking the connected account…");
      await checkOutcome();
    };
    void finish();
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [confirmAuthorization, notify, pollMs, readConnectionOutcome, replace, returnMs]);

  return (
    <div className="grid gap-3">
      <p aria-live="polite" className="m-0 text-sm text-muted-foreground">{message}</p>
      {returnPath ? (
        <Link
          className="self-start text-sm font-semibold underline decoration-link-underline underline-offset-[3px] hover:bg-link-hover hover:decoration-tangerine"
          href={returnPath}
        >
          Return to Connections
        </Link>
      ) : null}
    </div>
  );
}
