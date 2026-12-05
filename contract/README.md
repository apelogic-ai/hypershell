# Contracts

This directory is the canonical source for HyperShell protocols.

`governor/v0/openapi.json` describes the Governor HTTP protocol. The adjacent
JSON Schemas define the resources exchanged through that protocol. Examples
live under `governor/v0/examples/` and include both accepted and rejected
documents.

`run-api/v0/openapi.json` describes the in-account governance API for reading
run status and requesting cancellation. A run starts through the AgentCore
entry gateway, and its returned session id becomes the run id. Callers use AWS
IAM Signature Version 4 on every governance operation. Entry admission delivers
the run token directly to the agent runtime; caller responses never contain
that credential. Examples live under `run-api/v0/examples/`.

After installing the pinned development dependencies with `bun install --frozen-lockfile`, run the local
contract check with:

```sh
bun run contract:check
```

The check uses Ajv to resolve the draft 2020-12 schemas and validate every
example. It uses Swagger Parser to validate the OpenAPI 3.x document and
resolve its local references. These two pinned development dependencies cover
different formats. The pinned `canonicalize` package implements RFC 8785 JCS
for signed-authority examples and is tested against the RFC sample. Together,
the checks remain self-contained after installation.

Every OpenAPI operation declares `x-hypershell-stability` as `stable` or
`internal`. Contract CI checks all operations for breaking changes against the
pull request's merge base. Internal operations may use the narrow pre-release
exception list. Stable operations are compatibility promises with no
exceptions, and Governor operations must remain internal.

The stability promise starts at the first `contract-v*` release tag. Before
that tag exists, CI reports that it skipped the stable layer. Afterward, the
stable layer compares against the latest matching release tag while the full
layer continues to compare against the merge base.

## Evolvability

Response and shared read models are open objects. Clients ignore unknown fields.
Value sets expected to grow are strings that document their known values;
clients also handle unknown values.

Schemas remain closed only when unknown fields would change signed canonical
authority, credentials, token requests, or meaning-sensitive Governor control
inputs. Each closed schema states that reason. When one concept is both a
strict input and an evolvable output, split it into separate schemas instead of
reusing one shape for both purposes.
