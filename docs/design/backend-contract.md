# Backend contract

Status: decided architecture and backend-boundary design. Exact operations,
schemas, and errors belong in the OpenAPI descriptions under `contract/`.

This document complements the [Governor protocol](governor-protocol.md). The
Governor protocol describes the control-plane exchange and shared
reconciliation model. This document describes the boundary between the Rust
Governor core and a backend driver.

## Purpose

The backend contract lets one Governor core work with different customer-side
runtimes. The core implements shared protocol behavior. A driver translates
neutral reconciliation requests into the native operations of one runtime.

The boundary is REST described by OpenAPI. It is not a Rust trait used as the
canonical contract, and its wire format is not left to each driver. A driver
can have internal Rust interfaces, but those interfaces must not replace or
diverge from the versioned REST contract.

## Repository layout

All in-repository customer-side components live in one Rust workspace under
`backends/`:

- `backends/core` contains the reusable Governor core;
- `backends/agentcore` contains the first in-repository driver;
- `backends/kubernetes` is the planned location for a future driver and is
  added only with its first real repository-owned content; and
- `backends/conformance` exercises the REST contract against drivers.

The existing Kubernetes driver remains in the public
Steward project (`apelogic-ai/steward`) for now. A driver can
conform to this contract without being copied into this repository.

`contract/` is the canonical source for the OpenAPI descriptions and generated
TypeScript and Rust clients used across the system. Backend code must consume
generated contract types rather than maintain a second copy of wire shapes.

## Responsibility split

The Governor core owns behavior shared by every backend:

- control-plane authentication and contract-version negotiation;
- consistent full reads and resumable incremental delivery;
- durable cursors, idempotency identities, and retry bookkeeping;
- common resource reconciliation and attempt state transitions;
- calls to the versioned driver API;
- conversion of driver observations into control-plane status and events; and
- durable upload and replay of those observations.

A backend driver owns behavior specific to one target runtime:

- declaring runtime capabilities and health;
- finding target objects by stable contract identities;
- creating, adopting, updating, cancelling, and cleaning up target objects;
- mapping native lifecycle state to neutral observations;
- resolving backend-local connection references and using credentials without
  returning them; and
- reporting backend-specific limitations in plain language.

The control plane and Governor core do not import a target runtime's SDK
models into shared contract fields. The driver does not implement
control-plane watches, own their cursors, upload status directly, or widen the
authority supplied by the core.

## REST interaction

The Governor core is the client of the driver REST API. The driver receives a
request, performs or observes one target-runtime operation, and returns a
neutral response. Driver-to-control-plane communication goes back through the
core; a driver does not need control-plane credentials.

The contract groups behavior around these logical needs:

- report driver version, supported contract versions, capabilities, and
  health;
- observe whether target work exists and identify the one matching object;
- reconcile a desired lifecycle action for one resource version;
- return the current neutral lifecycle observation;
- cancel or clean up an identified target object idempotently; and
- return usage or output references that the shared event contract can carry.

These are behavioral categories, not additional endpoint definitions. Method,
path, request, response, and error shapes come only from OpenAPI.

The contract does not require a particular process, host, or cluster topology.
Those deployment choices may change without changing REST semantics. A
deployment still authenticates and protects the core-to-driver connection at
the security boundary it chooses; the exact mechanism belongs in the
deployment design and versioned contract where interoperability requires it.

## Neutral resources and capabilities

Shared requests identify resources using contract identities and versions,
not backend-native names. A driver may return an opaque native reference for
future adoption, but no other driver or control-plane component interprets
that value.

Capability declarations are open data. They provide evidence for placement,
compatibility, and user-visible status; they are not a platform allowlist. If
a selected driver cannot perform an operation, it returns a neutral negative
observation with a plain-language reason. The platform does not invent a
pre-flight refusal based on a fixed list of drivers or capabilities.

Contract and configuration fields remain independent of agent harness names,
native command-line flags, literal role or flow names, channels, repositories,
models, and tenants. Harness-specific translation belongs in a runtime adapter
behind the driver boundary. A driver must not embed fixed outbound message
templates in its responses.

Optional backend-specific detail may be returned only through fields that the
contract marks as open and non-secret. Consumers ignore unknown optional
detail but do not guess the meaning of an unknown required field or operation.

## Reconciliation and idempotency

The core calls the driver with the desired resource generation, observed
resource version, and stable idempotency identity defined by OpenAPI. The
driver compares that request with actual runtime state and performs only the
missing work.

Driver operations are at least once. The same request can arrive again after
a timeout, process restart, or lost response. Therefore:

- an identical idempotency identity and request has the same result;
- the same identity with different content is a conflict;
- observation and adoption precede creation when the target may already
  exist;
- cancellation and cleanup can be repeated safely; and
- a driver does not use elapsed time or a retry count as permission to create
  another target object.

A native runtime may offer stronger idempotency. A driver should use that
feature with the stable contract identity, but conformance cannot assume every
runtime provides it. The observe-and-adopt path remains part of the shared
behavior.

## Run attempt lifecycle

One Run represents one execution attempt. The core supplies immutable Run and
attempt identities, and the driver uses both when discovering or creating
target work.

The lifecycle follows these rules:

1. If exactly one matching target object exists, the driver adopts it and
   returns its opaque native reference.
2. If no object exists and the attempt has never crossed the contract's create
   boundary, the driver creates one object with the stable identities.
3. If more than one object matches, the driver creates nothing and reports the
   conflict.
4. If a target object known to have existed later disappears, the driver
   reports it missing. The core records the attempt as lost and does not ask
   the driver to recreate it.
5. Cancellation targets the one adopted object and converges idempotently to a
   terminal observation.

A retry is a new control-plane Run with new Run and attempt identities. The
driver cannot turn a retry of transport or reconciliation into a new execution
attempt.

An ambiguous create result remains ambiguous until the driver can adopt a
matching object or obtain stronger proof from its runtime. The contract must
not convert an empty search after a timeout into permission to create a
duplicate.

## Connections and secrets

Shared resources carry non-secret connection metadata and opaque backend-local
references. Usable tokens, passwords, private keys, client secrets, refresh
credentials, and credential-store locations stay inside the customer-side
security boundary.

The driver may resolve a connection reference only for the operation that is
authorized to use it. It never returns the resolved value to the Governor,
control plane, status, events, logs, errors, or agent-readable files. A neutral
response may contain non-secret validation or account metadata allowed by the
OpenAPI schema.

Where a runtime needs a broker or short-lived handle, that mechanism remains a
driver implementation detail. The shared contract does not require one
credential product or storage system.

### Submitting a connection's secret

A connection's secret is encrypted on the device that enters it, to a public key
its backend publishes, and travels through the control plane as ciphertext the
control plane cannot read. The backend's private key never leaves the
customer-side security boundary. The format is the encrypted value in the
Governor OpenAPI document; its limits are in `connection-value.json` and a
worked example is under `vectors/connection-value/`.

The value is an envelope. A random data key encrypts the secret, and each
recipient entry protects that data key for one published key. The `suite` names
how, as an open value: a backend lists the suites it accepts with each key it
publishes, and a value is refused unless its suite is on that list. A later
suite is a new name, not a new format.

A value is bound to where and when it may be used. Its authenticated data
covers the format version, the suite, the key names, the backend, the
connection's system, name and mode, the time it was encrypted, for a
delegated connection the user it acts for, the connection's parameters
when it has any, and the scopes the admin chose. A value therefore opens only for that backend and that
connection slot, a delegated value only under its own user's connection, and
changing any of these, including the time or a parameter, makes it
unreadable. Until a backend can provision a delegated connection from a
submitted value, a value is accepted only for a service connection. The time comes from the
submitting device's own clock. The control plane refuses a value that is
already expired or dated in the future, so the person hears at once; the
backend applies exactly the same rule on its own clock before it uses the
value, and that check is the one that counts. The rule: a value is refused when
the checker's clock is more than `freshnessSeconds` plus
`clockToleranceSeconds` past the time in the value, or when that time is more
than `clockToleranceSeconds` ahead of the checker's clock. `freshnessSeconds`
is twenty minutes, several times the interval at which a backend collects new
values. A value
that expires before its backend uses it ends the connection in a failed state
with a plain reason, and the person enters it again.

On a backend, fetching a value and opening it are kept apart. The part that
talks to the control plane holds the backend's credential: it finds a
connection waiting for its value, fetches the encrypted value and reports the
result, and it cannot decrypt. The part that can ask the backend's key to
unwrap a value holds no control-plane credential and is told only the
connection's system, name, mode, parameters and scopes and the encrypted value;
it cannot be told which gateway or resource name to use, because those come
only from the backend's fixed recipe for that system. The scopes are the ones
the admin chose, and they are bound to the value, so a changed list does not
open it. It looks up the recipe first, so a value
for a system the backend cannot set up is never opened, and it runs every check
that needs no key (version, mode, freshness, size, the named key and suite)
before the key is asked for anything. The opened value must carry exactly the
recipe's fields. Every refusal is reported as fixed, plain text; no part of a
value, a key or a key service's answer appears in a status, a log line or an
error. A value the backend can never use ends the connection in a failed state
the person sees: one that is not a readable encrypted value, one the key will
not open, and a key the backend is not allowed to use, which is reported as
that and not as an expired value. Only a key service that is temporarily
unreachable is tried again. A connection's identifier is written to a log only
when it is shaped like one, so whoever supplies it cannot write log lines.

A backend sets a connection up from a fixed recipe for its system and mode. The
recipe, not the request, decides the secret fields and parameters a connection
has, what is created, under which names, and with which operations. The admin
decides the scopes: the connection's target asks for exactly the scopes the
admin chose, in their order. The backend publishes each mode's suggested scopes
as `defaultScopes`, which only prefill the admin's form, and only their syntax
is checked (printable text without spaces, each listed once). A connection made
before admins chose scopes keeps the recipe's suggestion.
The AgentCore backend's first recipe is an issue tracker reached with a service
account's OAuth client (`clientId`, `clientSecret`, and the site's `cloudId` as a
parameter); its definition is in `backends/agentcore/src/connection_recipe.rs`. It stores the client secret in the install's secret store, creates
a credential provider that refers to it, and adds a target to the install's
tool gateway with two read operations (search work items, read one), an edit
operation, and the scopes the admin chose. It suggests read and write access to
work items for a service account, and also user-profile read and offline access
for delegated consent. Every name is derived from the connection's identifier and the
install's prefix, so a second attempt after a failure finds what the first one
made and finishes instead of making it twice. When all three exist the
connection is reported active with two opaque references; a failure the
backend cannot get past is reported with a fixed reason, and anything
temporary is tried again on the next pass. The recipe cannot delete what it
made and cannot read a secret back.

When a person completes delegated consent, the backend checks the account they
approved with, as the admin set the connection's `identityChecks`. Each check is
on unless the admin turned it off: the account must show an email
(`accountEmail`), the person's sign-in email must be verified by their identity
provider (`verifiedSignInEmail`, checked by the control plane before consent
starts), and the account's email must match that sign-in email
(`sameAsSignIn`). Matching needs the other two, so it is off whenever either of
them is. With matching off, the control plane does not hand the sign-in email to
the backend, and anyone who can start consent for the connection can approve
with any account. The portal says this next to the check.

What the recipe does not check: that the site identifier is the person's site
(see above), and that the client can actually sign in to that system. A wrong client
secret gives an active connection whose first call fails.

What this separation does not cover on AgentCore: the key's policy names the
provisioner's role, not its function. Anyone in the account who may change that
function's code or configuration, or pass its role to another function, can
decrypt submitted values; and "only renewal invokes the provisioner" is true
of the roles this install creates, not of every principal in the account.
Guarding those permissions is the account's job.

Some systems need a value that is not secret besides the secret: which site
of the system a connection reaches, for example. A backend declares these per
system as parameters, each with a name and a named format (`uuid`, or plain
`text`; an unknown format is held to the rules for text). The format is a name
and never an expression supplied by the backend, so the control plane
evaluates nothing a backend wrote. A connection request must carry exactly the
declared parameters, each in its format; the control plane refuses anything
else and stores them with the connection, where the person and the backend
both read them. Because they are part of the authenticated data, a value
entered for one site cannot be delivered under another. They are never
secret, and a backend's recipe checks them again before it uses them, since
they are the only text from a request that reaches a resource it creates.

What the control plane cannot check is that a parameter is true: a well-formed
site identifier that is not the person's site gives a connection that is set
up and then fails when used. The backend does not call the system to check
either, so that the part that holds a decrypted secret reaches nothing but its
own cloud provider. Resolving the identifier from the site's address, where
the person enters it, is the place to prevent the mistake.

What this does not prevent: the binding names the connection's slot (backend,
system and name), not a single connection, because the device does not yet know
the connection's identifier when it encrypts. Someone who can submit values for
the tenant and holds an earlier ciphertext for the same slot could submit it
again within the freshness window, which would install a secret the tenant
itself once submitted for that slot. After the window it is refused. Without the
time in the binding the same replay would work indefinitely, including after
the secret was rotated. A backend does not remember the values it has already
used; it could, by keeping a digest of each used value until its window ends,
and that is not built.

A value may be at most `maxPlaintextBytes` (16 KiB) before encryption, which
leaves room for a PEM private key. Both sides read that number from the
contract.

## Observations, events, and errors

A driver response reports observed state, not user-facing workflow text. The
core converts that response into the status and event shapes defined by the
canonical contract.

Errors have a stable machine-readable code for client behavior and a separate
plain-language reason for people. The reason must not expose native stack
traces, secret material, private identifiers, or internal codes. Backend-native
errors are mapped at the driver boundary rather than passed through unchanged.

Usage, logs, and output follow the shared event and artifact contracts. The
driver reports only measures it can observe and never invents missing values.
Bulk bytes use artifact references and digests rather than being embedded in a
status or error response.

## Version compatibility

Every deployed Governor core and independently deployed driver supports the
current backend contract version and the immediately previous version. The
core and driver select one common version before reconciliation and do not mix
versions within one request sequence.

Compatible changes add optional fields or values to fields explicitly defined
as open. Changes to required fields, ownership, idempotency, operation meaning,
or security behavior require a new contract version.

If there is no common version, the core performs no guessed operation and
reports a clear incompatibility. The two-version window permits either the
core or driver to be upgraded first without requiring a coordinated outage.

## Conformance

`backends/conformance` tests drivers through their real REST endpoints using
the generated client and canonical OpenAPI examples. Tests do not reach into a
driver's Rust modules or replace the driver with a fake of its own behavior.

For both the current and previous contract versions, conformance covers at
least:

- version negotiation and unsupported-version behavior;
- unknown optional fields and unknown required operations;
- identical retries and conflicting idempotency reuse;
- observe, create, restart, and adopt behavior;
- ambiguous creation without duplicate work;
- repeated cancellation and cleanup;
- neutral capability and health reporting;
- plain-language errors without secret-bearing responses; and
- mapping of native observations to canonical lifecycle states.

Backend-specific test fixtures can supply a target runtime, but the assertions
remain contract-level. A driver is conforming only when the same published
suite passes against its real endpoint.

## Customer-side artifacts

The Governor core and driver artifacts are versioned and signed. Deployments
verify them before installation or startup. A driver reports its artifact
version and supported contract versions during capability exchange so an
operator can diagnose compatibility without exposing private deployment data.

The signature protects the integrity and origin of the distributed software;
it does not grant runtime authority or answer where policy envelopes bind.
Packaging and verification must not assume a particular registry, deployment
system, or customer environment.

## Proposal: tool calls that ask for input

**This section is a proposal awaiting owner sign-off. It is not part of the
decided backend contract yet, and it does not authorize implementation.**

An ask is a tool call that a runtime or adapter can positively identify as
requesting input or consent before doing the requested work. A generic tool
failure is not an ask. In particular, an `isError` result alone is insufficient
evidence because it can represent an unrelated failure.

For an autonomous Run, an observed ask ends that tool call with the existing
run-event verdict `ask` and execution outcome `notExecuted`. The Run does not
pause and later resume the same tool call. A `tools/call` request carrying
`inputResponses` is refused before execution, and an adapter that already
rewrites the request body removes any elicitation capability from `_meta`.
These controls prevent a tool from turning an autonomous Run into an
unreviewed interactive exchange.

Approval starts a new Run with new Run and attempt identities, following the
existing retry rule. Approval is not a resume token and is not converted into
`inputResponses` on the earlier call. The new Run may supply approved input in
its own declared context, but the tool can ask the same question again. This
proposal does not claim that approval guarantees execution.

A person-started Run needs a different contract: a later Governor design may
park the Run while retaining the tool's opaque request state and show the
question to the person in the portal. Resumption, expiry, cancellation,
storage, and authorization for that parked state are deliberately deferred.
Until that contract exists, a person-started Run does not gain an implicit
same-call resume path from this proposal.

The catalog does not declare a hand-set “may ask” capability because vendor
tool schemas do not provide reliable evidence for one. Instead, the platform
records an ask only when one is observed. The Run page shows that occurrence,
and the catalog may summarize the tool as “Has asked for input.” This history
is evidence about past behavior, not an allowlist or a promise about future
calls.

The [Gateway elicitation probe](elicitation-probe.md#recorded-finding) limits
where an ask can be observed. On the probed Gateway path, the target's
elicitation error became an `isError` result and its URL was removed before
response interception. Neither the raw error nor the URL reached downstream
code. Therefore a response interceptor on that path cannot emit `ask`, must
not treat every `isError` as an ask, and must not reconstruct the removed URL.
An implementation for that path needs a separately proven signal that
identifies the ask without exposing its contents.

## Open questions

The following decisions are intentionally not made by this contract:

- which durable executor, if any, the Governor core uses;
- whether the intended serverless deployment, including Lambda, provides the
  Rust support these components require;
- the model for checking individual tool calls;
- where runtime policy envelopes are bound; and
- the design and ownership of stand-in kits used before a backend is ready.

These questions require separate decisions. They change this contract only if
their answers cross the REST boundary.

## Deliberately outside this document

This document does not define endpoint paths, complete schemas, a workflow
engine, the open questions above, backend-native SDK types, provider-specific
credentials, deployment topology, or arbitrary platform limits. Those details
belong in OpenAPI, a driver implementation, deployment documentation, or a
later focused decision.
