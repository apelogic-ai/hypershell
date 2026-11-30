import assert from "node:assert/strict";
import test from "node:test";

import type { components } from "../src/generated/governor.ts";

type RunEventBatch = components["schemas"]["RunEventBatch"];

const batch: RunEventBatch = {
  attemptId: "attempt-1",
  events: [
    {
      apiVersion: "v0",
      kind: "RunEvent",
      eventId: "event-1",
      sequence: 1,
      eventType: "step",
      runRef: { id: "run-1" },
      attemptId: "attempt-1",
      occurredAt: "2026-01-01T00:00:00Z",
      payload: {
        stepId: "step-1",
        name: "Example step",
        phase: "completed",
      },
    },
  ],
};

const eventWithUnknownField = {
  ...batch.events[0],
  // @ts-expect-error RunEvent is a strict request type.
  futureField: true,
} satisfies RunEventBatch["events"][number];

test("the generated client constructs a strict RunEventBatch", () => {
  assert.equal(batch.events.length, 1);
  assert.equal(eventWithUnknownField.futureField, true);
});
