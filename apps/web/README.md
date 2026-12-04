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

Each page checks the session first. Each data section loads in its own Suspense boundary and error boundary, so one failing section leaves the rest of the page working.

## Configuration

| Variable | Meaning |
| --- | --- |
| `WEB_APP_ORIGIN` | The HTTPS origin the site is served from. |
| `WEB_API_BASE_URL` | The HTTPS origin of the HyperShell API. |
| `WEB_PORTAL_CLIENT_ID`, `WEB_PORTAL_CLIENT_SECRET` | The web app's portal service client at the API. The client's tenant is the tenant people sign in to. |
| `WEB_SESSION_SECRET` | At least 32 random bytes, base64-encoded, used to seal cookies. |
| `WEB_SESSION_TTL_SECONDS` | Session lifetime, from 60 through 86400. Defaults to 3600. |
| `WEB_IDENTITY_PROVIDERS_JSON` | The sign-in providers, in button order. |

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

## Commands

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
```

`Dockerfile.web` at the repository root builds the production image. The image runs the standalone server on port 3000 behind the Lambda Web Adapter, with `/health` as its readiness path.
