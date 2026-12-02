# End-user identity

Status: proposed design. Slice 1 is planned; later slices are described so the
first one does not preclude them. Exact operations, schemas and errors belong
in the OpenAPI description under `contract/`.

## Purpose

People reach HyperShell through a portal that their organization runs. They
sign in to that portal with the organization's identity provider (IdP), for
example Google Workspace or Okta, and one organization may use more than one
provider. HyperShell must know which person a portal request is for, must never
turn one person into two users because they used two providers, and must never
let a provider that anyone can register with take over an existing user.

Today the API has no end-user identity. A portal authenticates as a
tenant-bound service client with OAuth client credentials and receives a
short-lived portal token that carries the tenant and the client. The user is
named by a free-text `X-Acting-User` header that the API records but cannot
verify. That path stays for machine callers. This design adds a verified user.

## Decisions this design follows

- A customer portal's backend calls the HyperShell API directly, server to
  server, on behalf of the signed-in user.
- The default is RFC 8693 token exchange: the portal presents the user's
  provider token and receives a short-lived HyperShell token. A direct mode, in
  which the API accepts the provider token itself, is also supported.
- Each tenant configures its own providers. There is no per-customer or
  per-provider code: Google, Okta and any other OpenID Connect provider are
  configuration.
- The API has no tenant in its paths. The tenant comes from the tenant-bound
  token.
- One person across providers is linked by email address only when the
  provider is marked trusted for linking.
- Nothing in this design names or depends on an agent harness.

## Trusted identity providers

A trusted provider belongs to exactly one tenant and has:

| Field | Meaning |
| --- | --- |
| `providerId` | Stable identifier within the tenant. |
| `issuer` | The exact `iss` value the provider puts in its tokens. |
| `audiences` | The `aud` values accepted, usually the portal's client id at that provider. |
| `jwksUri` | Optional. Defaults to the `jwks_uri` from the issuer's OpenID configuration. |
| `algorithms` | Allowed signature algorithms, for example `RS256` or `ES256`. Never `none` or a symmetric algorithm. |
| `claims` | Which claims hold the subject, the email address, whether the email is verified, and optionally groups. Defaults are `sub`, `email`, `email_verified` and no groups. |
| `emailVerification` | `required` (the default) or `not_required`. With `required`, a token must carry an email address and a verified flag that is true, or the sign-in is refused. `not_required` is only for providers whose email addresses administrators set, such as a workforce directory whose authorization server omits the verified flag. |
| `requiredClaims` | Optional exact claim values a token must carry, for example the Google Workspace domain in `hd`. |
| `linkByEmail` | Whether this provider is trusted to link a sign-in to an existing user by verified email. |

**Binding.** A provider is selected by its issuer and audience together, and
each issuer and audience pair maps to exactly one tenant. The issuer alone is
not enough: a shared issuer such as Google's serves every Google account, so
the portal's own client id at that provider, plus `requiredClaims` where
needed, is what scopes it to one tenant. Configuration that maps one issuer and
audience pair to two tenants is refused at startup.

**Where providers live.** Slice 1 reads providers from server configuration as
JSON, the same way portal service clients are configured today. Managing
providers through the API, stored in the database, comes later and changes only
where the list is read from.

## Users and identities

- A **user** belongs to one tenant and has a HyperShell user id. It may have a
  linking email address. A linking email is unique within a tenant, compared
  case-insensitively, and the database enforces it, so two concurrent first
  sign-ins through two trusted providers cannot create two users for one
  person: the second one links to the first.
- An **identity** is one provider account in one tenant: the issuer and
  subject pair from a verified token, keyed by tenant, issuer and subject. Each
  identity belongs to exactly one user. A provider account that signs in to
  two tenants, such as one Google account used with two organizations'
  portals, is two identities and two separate users, one per tenant.
- The first verified sign-in of an identity creates or links its user. Later
  sign-ins of the same identity always resolve to the same user, whatever the
  token's email says.

### Linking rule

When an identity signs in for the first time:

1. If its provider has `linkByEmail` set, look for a user in the same tenant
   whose linking email equals the token's email, compared case-insensitively.
   If one exists, attach the identity to it.
2. Otherwise, create a new user. Its linking email is set only when the
   provider has `linkByEmail` set.

With `emailVerification: required`, a token without a verified email never
reaches these steps, because the sign-in is refused. A provider with
`emailVerification: not_required` links only when its configuration also sets
`linkByEmail`, an explicit statement that its administrators control the
addresses.

So a provider that is not trusted for linking always creates a separate user,
and it never gives that user a linking email that a trusted provider could
later match. A user is never linked across tenants. An identity is never moved
to another user by a later email change at the provider.

## Token exchange (default mode)

The portal's backend calls the existing token endpoint with its service client
credentials and the token-exchange grant:

```http
POST /api/v1/auth/token
Authorization: Basic <portal client credentials>
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&subject_token=<the user's ID token from the provider>
&subject_token_type=urn:ietf:params:oauth:token-type:id_token
```

The API:

1. authenticates the portal client, which fixes the tenant;
2. selects the provider by the token's issuer and audience, and requires it to
   belong to the same tenant;
3. verifies the signature with the provider's keys and an allowed algorithm,
   and checks `exp`, `nbf` and `iat` with a small clock skew, plus every
   `requiredClaims` value;
4. resolves or creates the user with the linking rule; and
5. returns a short-lived HyperShell access token signed by the API. The token
   carries the tenant, the portal client, and the HyperShell user id as `sub`.
   The response includes `issued_token_type`.

Every failure returns the same authentication error and issues no token. The
API never logs the presented token.

The issued token's lifetime is configurable, with a short default of five
minutes. Its audience is the configured portal token audience, which the
configuration already requires to differ from the run-token audience, so a
user token can never be used as a run token.

Portal routes accept this token in place of the service token. The acting user
is the token's user. If a request also sends `X-Acting-User`, it must name the
same user, or the request is refused. The service-token path with
`X-Acting-User` remains available for machine callers.

**Existing residual.** On the service-token path, a portal service client can
name any user of its own tenant in `X-Acting-User`, and the API records that
name without verifying it. This design does not change that path; it stays a
tenant-scoped machine trust. The user token is the way to prove which person a
request is for.

## Direct mode

In direct mode, the portal sends the provider token itself as the bearer token
on portal routes, and the API runs the same verification and user resolution
for each request. It suits portals that cannot hold service credentials. It
reuses the provider configuration and adds no new trust: the audience check is
what stops a token issued for some other application from being accepted.
Direct mode is slice 3.

## Contract changes

- The token request body becomes a choice between the existing
  `client_credentials` grant and the token-exchange grant, with its
  `subject_token` and `subject_token_type`.
- The access token response gains an optional `issued_token_type`.
- Schemas stay open and evolvable. Consumers already handle unknown error
  codes; no new error code is needed, because every rejection is the existing
  authentication failure.

## Refusal tests (slice 1)

Each case must be refused with an authentication error and issue no token:

- a token from an issuer that no provider trusts;
- a trusted issuer with an audience that is not configured;
- an expired token, and a token whose `nbf` is in the future;
- a token signed with an algorithm outside the provider's list, including
  `none` and a symmetric algorithm keyed with the provider's public key;
- a token with an invalid signature;
- a token missing a configured required claim, or carrying a different value;
- a portal client presenting a token for a provider of another tenant;
- a sign-in through a provider not trusted for linking whose email matches an
  existing user: it must create a separate user, not link;
- a provider with `emailVerification: required` whose token has no email
  claim, or has the verified flag missing or false: the sign-in is refused, so
  it neither links nor creates a user;
- a `subject_token_type` other than an ID token;
- an `X-Acting-User` header that differs from the user in the token.

## Slices

1. **Multi-provider token exchange.** Providers from configuration, the
   exchange grant, users and identities with the linking rule, and the user
   token on portal routes.
2. **Universal Logout** (below).
3. **Direct mode, provider management and roles.** Direct provider tokens on
   portal routes, providers stored in the database and managed through the
   API, and group to role mapping.

## Deferred: Universal Logout and global token revocation

When an organization offboards a person or detects a compromise, its identity
provider must be able to end that person's HyperShell access at once, rather
than wait for tokens to expire.

Planned shape, as the slice after multi-provider exchange:

- An endpoint the provider calls, authenticated as that tenant's provider (a
  signed request or a provider-specific credential configured with the
  provider), naming a subject by issuer and subject, or by email. Email naming
  only reaches users whose linking email was set by a provider trusted for
  linking, the same rule as linking.
- The API resolves the user within that tenant, records a revocation time,
  rejects every HyperShell user token issued before it, and asks the customer
  side to stop that user's running agents through the existing cancellation
  path.
- The request is idempotent, and the response does not reveal whether the
  user existed.

Refusal tests for that slice: a request from a provider of another tenant, an
unsigned or wrongly signed request, a replayed request outside its validity
window, and a revocation that tries to name a user in another tenant. A token
issued before a revocation must then be refused even though it has not
expired.

The exchange in slice 1 keeps this possible: every HyperShell user token is
short-lived, carries its issue time, and resolves to a user id that a
revocation can target.

## Deferred: Cross App Access with identity assertion grants

Enterprise-managed agent-to-app access lets an organization's administrator
grant an agent access to a third-party application, such as an issue tracker,
for its users without each user consenting separately. The emerging mechanism
is an identity assertion authorization grant (ID-JAG): the organization's
provider issues a signed assertion for a user and a target application, and the
application's authorization server exchanges it for an access token.

This is deferred until a customer asks for it or target applications support
it. Slice 1 must not preclude it, and it does not:

- the token endpoint dispatches on `grant_type`, so another grant can be added
  without changing the existing ones;
- identities are keyed by tenant, provider issuer and subject, and the issuer
  and subject are what an identity assertion names; and
- provider configuration is per tenant and open to new fields, such as which
  target applications a provider may assert for.
