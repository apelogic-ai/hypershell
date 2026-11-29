# Contracts

This directory is the canonical source for HyperShell protocols.

`governor/v0/openapi.json` describes the Governor HTTP protocol. The adjacent
JSON Schemas define the resources exchanged through that protocol. Examples
live under `governor/v0/examples/` and include both accepted and rejected
documents.

After installing the pinned development dependency with pnpm, run the local
contract check with:

```sh
pnpm contract:check
```

The check uses Ajv to resolve the draft 2020-12 schemas and validate every
example. It uses Swagger Parser to validate the OpenAPI 3.x document and
resolve its local references. These two pinned development dependencies cover
different formats and keep the check self-contained after installation.
