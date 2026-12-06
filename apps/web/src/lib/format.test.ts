import assert from "node:assert/strict";
import { test } from "node:test";

import { relativeAge, shortDate, shortDateTime } from "./format.ts";

const now = Date.parse("2026-12-04T12:00:00Z");

test("heartbeat ages read like the prototype's '12 s ago'", () => {
  assert.equal(relativeAge("2026-12-04T11:59:48Z", now), "12 s ago");
  assert.equal(relativeAge("2026-12-04T11:57:00Z", now), "3 min ago");
  assert.equal(relativeAge("2026-12-04T09:00:00Z", now), "3 h ago");
  assert.equal(relativeAge("2026-12-02T09:00:00Z", now), "Dec 2 09:00");
  assert.equal(relativeAge("2026-12-04T12:00:05Z", now), "just now", "a clock ahead of ours is not 'in the future'");
});

test("scan and registration times read like the prototype's 'Dec 2 17:40' and 'Dec 1', in UTC", () => {
  assert.equal(shortDateTime("2026-12-02T17:40:09Z"), "Dec 2 17:40");
  assert.equal(shortDate("2026-12-01T23:59:00Z"), "Dec 1");
});

test("an unreadable time is shown as it came", () => {
  assert.equal(shortDateTime("not a time"), "not a time");
  assert.equal(relativeAge("not a time", now), "not a time");
});
