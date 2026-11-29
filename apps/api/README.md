# HyperShell API

This first API slice registers a Governor backend and reads the resulting
`Backend` resource through the routes defined in
`contract/governor/v0/openapi.json`.

The server uses `DATABASE_URL`, defaulting to a local PostgreSQL database at
`postgres://postgres:postgres@127.0.0.1:5432/hypershell`. It uses `PORT`,
defaulting to `3000`.

Apply the plain SQL migration:

```sh
pnpm api:migrate
```

Create a one-use enrollment token:

```sh
pnpm --silent api:enroll
```

The command stores only the token's SHA-256 digest and prints the token once.
`ENROLLMENT_TOKEN_TTL_SECONDS` controls its lifetime and defaults to 600
seconds.

Start the API:

```sh
pnpm api:start
```

Regenerate the TypeScript contract types with `pnpm api:generate`. The
`pnpm api:generate:check` command fails when the committed output is stale.
