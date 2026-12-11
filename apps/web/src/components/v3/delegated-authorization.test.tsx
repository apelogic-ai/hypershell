import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DELEGATED_AUTHORIZATION_STORAGE_KEY,
  serializeDelegatedAuthorizationState,
} from "@/lib/delegated-authorization.ts";

import { AuthorizationResult, AuthorizationWaiting } from "./delegated-authorization";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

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

  it("confirms only the returned session_id and clears browser state after success", async () => {
    sessionStorage.setItem(DELEGATED_AUTHORIZATION_STORAGE_KEY, serializeDelegatedAuthorizationState(state));
    history.replaceState({}, "", "/connections/result?session_id=urn%3Aexample%3Areturned");
    const confirmAuthorization = vi.fn(async () => ({ kind: "confirmed" as const }));
    render(<AuthorizationResult confirmAuthorization={confirmAuthorization} />);
    await waitFor(() => expect(confirmAuthorization).toHaveBeenCalledWith(
      state.connectionId,
      state.authorizationRequestId,
      "urn:example:returned",
    ));
    await waitFor(() => expect(replace).toHaveBeenCalledWith(`/connections?backend=${state.backendId}`));
    expect(sessionStorage.getItem(DELEGATED_AUTHORIZATION_STORAGE_KEY)).toBeNull();
  });

  it("keeps the request non-active when confirmation is refused", async () => {
    sessionStorage.setItem(DELEGATED_AUTHORIZATION_STORAGE_KEY, serializeDelegatedAuthorizationState(state));
    history.replaceState({}, "", "/connections/result?session_id=urn%3Aexample%3Awrong");
    render(<AuthorizationResult confirmAuthorization={async () => ({
      kind: "refused",
      message: "This authorization return does not match the active request.",
    })} />);
    expect(await screen.findByText("This authorization return does not match the active request.")).toBeVisible();
    expect(replace).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(DELEGATED_AUTHORIZATION_STORAGE_KEY)).not.toBeNull();
  });
});
