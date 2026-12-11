"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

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
}: {
  confirmAuthorization(connectionId: string, requestId: string, sessionUri: string): Promise<ConfirmAuthorizationResult>;
}) {
  const router = useRouter();
  const [message, setMessage] = useState("Finishing the connection…");

  useEffect(() => {
    let active = true;
    const state = delegatedAuthorizationState(sessionStorage.getItem(DELEGATED_AUTHORIZATION_STORAGE_KEY));
    const sessionUri = readReturnedSessionId(new URLSearchParams(globalThis.location.search));
    if (state === undefined || sessionUri === undefined) {
      setMessage("This authorization return is missing or invalid. Return to Connections and try again.");
      return () => { active = false; };
    }
    void confirmAuthorization(state.connectionId, state.authorizationRequestId, sessionUri).then((result) => {
      if (!active) return;
      if (result.kind === "refused") {
        setMessage(result.message);
        return;
      }
      sessionStorage.removeItem(DELEGATED_AUTHORIZATION_STORAGE_KEY);
      router.replace(`/connections?backend=${encodeURIComponent(state.backendId)}`);
    });
    return () => { active = false; };
  }, [confirmAuthorization, router]);

  return <p aria-live="polite" className="m-0 text-sm text-muted-foreground">{message}</p>;
}
