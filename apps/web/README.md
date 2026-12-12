# HyperShell web

A minimal sign-in page for HyperShell. The web app is a first-party portal client of the API:

1. A person chooses an identity provider on the sign-in page.
2. The web server runs an OpenID Connect authorization code flow with PKCE, a state and a nonce.
3. It redeems the code at the provider.
4. It exchanges the person's ID token for a HyperShell user token through the API's RFC 8693 token exchange on `/api/v1/auth/token`.

The web app keeps the user id, tenant, provider, display names, and short-lived HyperShell user token in an encrypted, authenticated, Secure, HTTP-only session cookie. The user token is used only by server-side calls to public API routes. It is never rendered into a page, exposed to browser JavaScript, or logged. When that token expires, signed-in pages require sign-in again without ending the rest of the portal session.

## Pages

- **Connected accounts** (`/backends`): the organization's connected AWS accounts, with a link to connect another.
- **Connect an AWS account** (`/backends/connect`): the organization's owner creates a one-time code, then follows three steps: store the code in a secret in their account, apply the registration module, and install HyperShell. The page then follows progress live, through a same-origin route that relays the enrollment status.
- **Connected account** (`/backends/<id>`): registration and discovery times, a "Run discovery" button, and its result.
- **Agents** (`/agents`, `/agents/<id>`): discovered agents, whether each is governed, and why not.
- **Held runs** (`/held-runs`): runs waiting for the signed-in user's decision.
- **Runs** (`/runs`): tenant runs, admission details, recorded token claims, tool-call verdicts and outputs.

Each page checks the session first. Each data section loads in its own Suspense boundary and error boundary, so one failing section leaves the rest of the page working.

## Configuration

| Variable | Meaning |
| --- | --- |
| `WEB_APP_ORIGIN` | The HTTPS origin the site is served from. `proxy.ts` also reports its host to Next as the forwarded host, so Server Actions work behind a CDN that forwards to the app under another host. Next still refuses actions from any other origin. |
| `WEB_API_BASE_URL` | The HTTPS origin of the HyperShell API. |
| `WEB_PORTAL_CLIENT_ID`, `WEB_PORTAL_CLIENT_SECRET` | The web app's portal service client at the API. The client's tenant is the tenant people sign in to. |
| `WEB_SESSION_SECRET` | At least 32 random bytes, base64-encoded, used to seal cookies. |
| `WEB_SESSION_TTL_SECONDS` | Session lifetime, from 60 through 86400. Defaults to 3600. |
| `WEB_IDENTITY_PROVIDERS_JSON` | The sign-in providers, in button order. |
| `WEB_GOVERNOR_PACKAGE_VERSION`, `WEB_GOVERNOR_PACKAGE_SHA256` | Optional, set together: the published Governor release the Register page's install snippet uses (`v0.1.3` or later: the first release whose deploy module installs from the region alone), and its package's SHA-256 from the release's `SHA256SUMS`. The version is also the snippet's module source ref, so the module and the package always match. |

Each provider has:
- `id`: lowercase letters, digits and hyphens. It forms the callback path `/auth/<id>/callback`.
- `label`;
- `issuer`: HTTPS. Its OpenID configuration supplies the authorization and token endpoints.
- `clientId`, and `clientSecret` for confidential clients;
- optional `scopes` (default `openid email profile`) and `authorizationParams`, for example a hosted-domain hint.

The JSON can carry client secrets, so treat it as a secret.

**Secrets from Secrets Manager.** In a deployment, give secrets by AWS Secrets Manager ARN instead of value:
- `WEB_PORTAL_CLIENT_SECRET_ARN` instead of `WEB_PORTAL_CLIENT_SECRET`;
- `WEB_SESSION_SECRET_ARN` instead of `WEB_SESSION_SECRET`;
- `clientSecretArn` instead of `clientSecret` on a provider.

The server reads each one once at startup, before serving any request, and keeps it in memory. If a read fails, the server stops with a startup error that names the setting but not its value. Giving both a value and an ARN for the same secret is refused. Plain values remain for local development.

The API must trust each provider's issuer, with the provider's `clientId` as the audience, for the portal client's tenant (`TRUSTED_IDENTITY_PROVIDERS_JSON`).

## Interface

The control-plane interface follows the owner's v3 prototype.

- **Styling:** Tailwind CSS v4 through `postcss.config.mjs`. The theme is in `app/globals.css`: brand colours, radii and fonts taken from the prototype, mapped onto the shadcn/ui variables.
- **Components:** shadcn/ui components are generated with the CLI into `src/components/ui` (configured in `components.json`) and committed as generated.
- **Fonts:** Plus Jakarta Sans and Geist Mono are self-hosted from `src/fonts`, under the SIL Open Font License (licence files alongside).
- **Shell:** `src/components/shell` frames signed-in pages through `app/(app)/layout.tsx`. The layout reads the session once into `AppProvider` (`src/lib/app-context.tsx`) and authorizes nothing; pages and the API still check the session.
- **Loading:** data sections stream in their own `Suspense` boundary with a skeleton from `src/components/skeletons.tsx`, plus their own error boundary.
- **Tests:** `bun run test` runs the `node:test` suites in `src/lib` and the component tests (`*.test.tsx`) under vitest with Testing Library.

## Local development with example data

Run the web app with no hosted services or secrets. A local fixture (`dev/fixture-api.mjs`) acts as both the API and an identity provider, so the real sign-in and API code paths run against example data.

```sh
bun install --frozen-lockfile
bun run dev:fixture
```

Open `https://localhost:3000` and choose **Example sign-in**. You are signed in at once as an example user in an example tenant.

- **Certificate:** `next dev --experimental-https` creates `certificates/` with a locally trusted certificate. The first run installs a local certificate authority with mkcert, which asks for your password once; the fixture serves with the same certificate.
- **Example data:** one backend, two agents and one held run. Creating an enrollment walks it through registered, online and discovered, 10 seconds per step (`FIXTURE_STEP_MS`). After registration a second backend appears.
- **Loading states:** API reads wait 700 ms (`FIXTURE_DELAY_MS`), so the loading skeletons are visible. For example, `FIXTURE_DELAY_MS=3000 bun run dev:fixture` slows them down further.
- **Fresh state:** the fixture keeps its state in memory, so restarting the command resets the example data.

The script sets its own configuration, overriding any `.env.local`.

## Local development against a hosted API

Run the web app on your machine against a hosted API, so changes show in seconds with real data.

Before the first run, the API operator does two things once:
- registers a dedicated local-development portal client for the tenant in the API's `PORTAL_SERVICE_CLIENTS_JSON` (`tenantId`, `clientId`, and the SHA-256 of its secret);
- adds `https://localhost:3000/auth/<provider id>/callback` as a redirect URI on each identity provider client you sign in with.

Then:

1. Copy `.env.local.example` to `.env.local`, which git ignores, and fill in the values:
   - `WEB_API_BASE_URL`: the hosted API's origin;
   - `WEB_PORTAL_CLIENT_ID`: the local-development client;
   - `WEB_SESSION_SECRET`: a fresh one, from `openssl rand -base64 32`;
   - `WEB_IDENTITY_PROVIDERS_JSON`: the same providers as the hosted web app.
2. Start the server with the client secret read from wherever you keep it, so it never sits in a file in the repository:

   ```sh
   WEB_PORTAL_CLIENT_SECRET="$(cat <path to the local-development client secret>)" bun run dev
   ```

3. Open `https://localhost:3000` and sign in.

`bun run dev` serves HTTPS with a locally generated certificate in `certificates/`, which git also ignores. On the first run, Next.js installs a local certificate authority with mkcert, which asks for your password once. If that step fails, Next.js falls back to plain HTTP, and sign-in won't work. To use a certificate you already have, run `bun run dev --experimental-https-key <key file> --experimental-https-cert <cert file>` instead. HTTPS is required because `WEB_APP_ORIGIN` must be an HTTPS origin and the session cookie uses the `__Host-` prefix.

You act as yourself against the hosted API, so everything is real. For example, "Create a connection code" issues a real one-time code.

## Commands

These need bun 1.4.5 or later; older versions can't read `bun.lock` and stop with "lockfile is frozen".

```sh
bun install --frozen-lockfile
bun run dev
bun run typecheck
bun run test
bun run build
```

`Dockerfile.web` at the repository root builds the production image. The image runs the standalone server on port 3000 behind the Lambda Web Adapter, with `/health` as its readiness path.
