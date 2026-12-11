import assert from "node:assert/strict";
import test from "node:test";

import {
  delegatedAuthorizationReadResult,
  delegatedAuthorizationState,
  readReturnedSessionId,
  serializeDelegatedAuthorizationState,
} from "./delegated-authorization.ts";

const state = {
  backendId: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b",
  connectionId: "4f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5c",
  authorizationRequestId: "5f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5d",
};

test("delegated browser state contains only validated opaque IDs", () => {
  const serialized = serializeDelegatedAuthorizationState(state);
  assert.deepEqual(delegatedAuthorizationState(serialized), state);
  assert.equal(delegatedAuthorizationState(JSON.stringify({ ...state, sessionUri: "secret" })), undefined);
  assert.equal(delegatedAuthorizationState(JSON.stringify({ ...state, connectionId: "not-a-uuid" })), undefined);
});

test("the result accepts only one non-empty session_id", () => {
  assert.equal(readReturnedSessionId(new URLSearchParams("session_id=urn%3Aexample%3Areturned")), "urn:example:returned");
  assert.equal(readReturnedSessionId(new URLSearchParams("session_id=")), undefined);
  assert.equal(readReturnedSessionId(new URLSearchParams("session_id=one&session_id=two")), undefined);
  assert.equal(readReturnedSessionId(new URLSearchParams("session_uri=wrong-name")), undefined);
});

test("authorization polling redirects only to HTTPS and stops on terminal states", () => {
  assert.deepEqual(delegatedAuthorizationReadResult({ phase: "Pending" }), { kind: "waiting" });
  assert.deepEqual(delegatedAuthorizationReadResult({ phase: "AwaitingConfirmation", authorizationUrl: "https://provider.example.test/consent" }), {
    kind: "redirect",
    authorizationUrl: "https://provider.example.test/consent",
  });
  assert.deepEqual(delegatedAuthorizationReadResult({ phase: "AwaitingConfirmation", authorizationUrl: "http://provider.example.test/consent" }), {
    kind: "refused",
    message: "The authorization link is invalid.",
  });
  assert.deepEqual(delegatedAuthorizationReadResult({ phase: "Failed" }), {
    kind: "refused",
    message: "This authorization request is no longer active.",
  });
});
