import assert from "node:assert/strict";
import { test } from "node:test";

import { readGovernorPackage } from "./config.ts";

const sha256 = "be3649e9420f05ab7383b5f9ac1cb1a11a9da27276f8a8de3f1bdd104744b365";

test("the Governor package is optional and read from its version and SHA-256", () => {
  assert.equal(readGovernorPackage({}), undefined);
  assert.deepEqual(
    readGovernorPackage({ WEB_GOVERNOR_PACKAGE_VERSION: "v0.1.3", WEB_GOVERNOR_PACKAGE_SHA256: sha256 }),
    { version: "v0.1.3", sha256 },
  );
  assert.deepEqual(
    readGovernorPackage({ WEB_GOVERNOR_PACKAGE_VERSION: "v0.10.0", WEB_GOVERNOR_PACKAGE_SHA256: sha256 }),
    { version: "v0.10.0", sha256 },
  );
});

// The snippet's module ref is the package version, so it needs the first release whose module registers during
// apply and has the region-only defaults: v0.1.3. Earlier tags plan without registering or need more inputs.
test("the Governor package is refused unless both values are set, well formed and from v0.1.3 on", () => {
  for (const environment of [
    { WEB_GOVERNOR_PACKAGE_VERSION: "v0.1.3" },
    { WEB_GOVERNOR_PACKAGE_SHA256: sha256 },
    { WEB_GOVERNOR_PACKAGE_VERSION: "0.1.2", WEB_GOVERNOR_PACKAGE_SHA256: sha256 },
    { WEB_GOVERNOR_PACKAGE_VERSION: "v0.1", WEB_GOVERNOR_PACKAGE_SHA256: sha256 },
    { WEB_GOVERNOR_PACKAGE_VERSION: "v0.1.0", WEB_GOVERNOR_PACKAGE_SHA256: sha256 },
    { WEB_GOVERNOR_PACKAGE_VERSION: "v0.1.1", WEB_GOVERNOR_PACKAGE_SHA256: sha256 },
    { WEB_GOVERNOR_PACKAGE_VERSION: "v0.1.2", WEB_GOVERNOR_PACKAGE_SHA256: sha256 },
    { WEB_GOVERNOR_PACKAGE_VERSION: "v0.1.3", WEB_GOVERNOR_PACKAGE_SHA256: sha256.toUpperCase() },
    { WEB_GOVERNOR_PACKAGE_VERSION: "v0.1.3", WEB_GOVERNOR_PACKAGE_SHA256: sha256.slice(1) },
  ]) {
    assert.throws(() => readGovernorPackage(environment), /WEB_GOVERNOR_PACKAGE/, JSON.stringify(environment));
  }
});
