# Authority test vectors

These vectors use the fixed Ed25519 key in `test-only-private-key.pem` so the
TypeScript producer and Rust verifier can check identical canonical bytes,
signatures, and digests. The private key is test-only and must never be used
outside automated tests.

`digests.json` contains the SHA-256 digest of each resource's RFC 8785
canonical `spec.signed` bytes. `renewal-freshness.json` intentionally includes
an empty `flowGrants` array to cover the distinction between an omitted field
and an explicitly signed empty array.
