import assert from "node:assert/strict";
import { test } from "node:test";

import { governorRouteTemplate } from "../src/api.ts";

test("maps each Governor route to a template without its identifiers", () => {
  const cases: Array<[string, string]> = [
    ["/api/v1/governor/registration", "/api/v1/governor/registration"],
    ["/api/v1/governor/heartbeat", "/api/v1/governor/heartbeat"],
    ["/api/v1/governor/inventory", "/api/v1/governor/inventory"],
    ["/api/v1/governor/resources", "/api/v1/governor/resources"],
    ["/api/v1/governor/authority:renew", "/api/v1/governor/authority:renew"],
    ["/api/v1/governor/authority/flow-grants", "/api/v1/governor/authority/flow-grants"],
    ["/api/v1/governor/runs/run-123/hold", "/api/v1/governor/runs/:id/hold"],
    ["/api/v1/governor/runs/run-123/events", "/api/v1/governor/runs/:id/events"],
    [
      "/api/v1/governor/connections/0b0f6c4e-1111-2222-3333-444455556666/authorization-code:resolve",
      "/api/v1/governor/connections/:id/authorization-code:resolve",
    ],
    [
      "/api/v1/governor/resources/DiscoveryRequest/0b0f6c4e-1111-2222-3333-444455556666",
      "/api/v1/governor/resources/DiscoveryRequest/:id",
    ],
    [
      "/api/v1/governor/resources/DiscoveryRequest/0b0f6c4e-1111-2222-3333-444455556666/status",
      "/api/v1/governor/resources/DiscoveryRequest/:id/status",
    ],
  ];
  for (const [pathname, template] of cases) {
    assert.equal(governorRouteTemplate(pathname), template, pathname);
  }
});

test("never copies an unrecognised path or kind into the template", () => {
  const injected = "/api/v1/governor/resources/Bad%22kind%0A/abc/status";
  assert.equal(governorRouteTemplate(injected), "/api/v1/governor/resources/:kind/:id/status");
  assert.equal(
    governorRouteTemplate("/api/v1/governor/secret-looking-segment-gov_abc.def"),
    "/api/v1/governor/(unmatched)",
  );
  assert.equal(governorRouteTemplate("/api/v1/governor"), "/api/v1/governor/(unmatched)");
});

test("ignores requests outside the Governor API", () => {
  assert.equal(governorRouteTemplate("/api/v1/backends"), undefined);
  assert.equal(governorRouteTemplate("/health"), undefined);
  assert.equal(governorRouteTemplate("/api/v1/governorish"), undefined);
});
