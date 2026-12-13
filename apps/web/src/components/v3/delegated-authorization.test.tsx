import { render as renderView, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NotificationsProvider } from "@/components/notifications.tsx";
import {
  DELEGATED_AUTHORIZATION_STORAGE_KEY,
  serializeDelegatedAuthorizationState,
} from "@/lib/delegated-authorization.ts";

import { AuthorizationResult, AuthorizationWaiting } from "./delegated-authorization";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
const render = (view: ReactNode) => renderView(view, { wrapper: NotificationsProvider });
const notifications = () => within(screen.getByRole("region", { name: "Notifications" }));

const state = {
  backendId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b",
  connectionId: "4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5c",
  authorizationRequestId: "5f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5d",
};

describe("delegated authorization pages", () => {
  beforeEach(() => {
    replace.mockClear();
    sessionStorage.clear();
    history.replaceState({}, "", "/connections/result");
  });

  it("refuses a waiting page without the opaque request IDs", () => {
    const readAuthorization = vi.fn();
    render(<AuthorizationWaiting readAuthorization={readAuthorization} />);
    expect(screen.getByText("This authorization request is missing or invalid. Return to Connections and try again.")).toBeVisible();
    expect(readAuthorization).not.toHaveBeenCalled();
  });

  it("confirms only the returned session_id, shows success, then clears browser state", async () => {
    sessionStorage.setItem(DELEGATED_AUTHORIZATION_STORAGE_KEY, serializeDelegatedAuthorizationState(state));
    history.replaceState({}, "", "/connections/result?session_id=urn%3Aexample%3Areturned");
    const confirmAuthorization = vi.fn(async () => ({ kind: "confirmed" as const }));
    const readConnectionOutcome = vi.fn(async () => ({ kind: "connected" as const }));
    render(<AuthorizationResult confirmAuthorization={confirmAuthorization} readConnectionOutcome={readConnectionOutcome} returnMs={0} />);
    await waitFor(() => expect(confirmAuthorization).toHaveBeenCalledWith(
      state.connectionId,
      state.authorizationRequestId,
      "urn:example:returned",
    ));
    expect(await notifications().findByText("Account connected.")).toBeVisible();
    expect(screen.queryByText(/Account connected/u, { selector: "p" })).toBeNull();
    expect(screen.getByText("Returning to Connections…")).toBeVisible();
    await waitFor(() => expect(replace).toHaveBeenCalledWith(`/connections?backend=${state.backendId}`));
    expect(readConnectionOutcome).toHaveBeenCalledWith(state.connectionId);
    expect(sessionStorage.getItem(DELEGATED_AUTHORIZATION_STORAGE_KEY)).toBeNull();
  });

  it("shows the terminal different-account reason and does not return", async () => {
    sessionStorage.setItem(DELEGATED_AUTHORIZATION_STORAGE_KEY, serializeDelegatedAuthorizationState(state));
    history.replaceState({}, "", "/connections/result?session_id=urn%3Aexample%3Areturned");
    render(<AuthorizationResult
      confirmAuthorization={async () => ({ kind: "confirmed" })}
      readConnectionOutcome={async () => ({
        kind: "refused",
        message: "You approved with a different account than the one you signed in with",
        system: "Tracker",
      })}
      returnMs={0}
    />);
    expect(await screen.findByText(
      "You approved with a different account than the one you signed in with. Sign in to Tracker with the same work email you use for HyperShell, then try again.",
    )).toBeVisible();
    expect(screen.getByRole("link", { name: "Return to Connections" })).toHaveAttribute(
      "href",
      `/connections?backend=${state.backendId}`,
    );
    expect(replace).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(DELEGATED_AUTHORIZATION_STORAGE_KEY)).not.toBeNull();
  });

  it("keeps the request non-active when confirmation is refused", async () => {
    sessionStorage.setItem(DELEGATED_AUTHORIZATION_STORAGE_KEY, serializeDelegatedAuthorizationState(state));
    history.replaceState({}, "", "/connections/result?session_id=urn%3Aexample%3Awrong");
    render(<AuthorizationResult
      confirmAuthorization={async () => ({
        kind: "refused",
        message: "This authorization return does not match the active request.",
      })}
      readConnectionOutcome={vi.fn()}
    />);
    expect(await screen.findByText(
      "This authorization return does not match the active request. Return to Connections and try again.",
    )).toBeVisible();
    expect(screen.getByRole("link", { name: "Return to Connections" })).toBeVisible();
    expect(replace).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(DELEGATED_AUTHORIZATION_STORAGE_KEY)).not.toBeNull();
  });
});
