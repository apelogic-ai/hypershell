# HyperShell API

This first API slice registers a Governor backend and reads the resulting
`Backend` resource through the routes defined in
`contract/governor/v0/openapi.json`.

Copy `.env.example` values into the environment before running a command.
`DATABASE_URL`, `ENROLLMENT_TOKEN_TTL_SECONDS`, and
`GOVERNOR_LEASE_DURATION_SECONDS` are required where used. `PORT` is optional
and defaults to `3000`.

Apply the plain SQL migration:

```sh
pnpm api:migrate
```

Create a one-use enrollment token:

```sh
pnpm --silent api:enroll
```

The command stores only the token's SHA-256 digest and prints the token once.
`ENROLLMENT_TOKEN_TTL_SECONDS` controls its lifetime.

Start the API:

```sh
pnpm api:start
```

Regenerate the TypeScript contract types with `pnpm api:generate`. The
`pnpm api:generate:check` command fails when the committed output is stale.
