# Governor protocol

Status: decided architecture and protocol design. Exact request and response
shapes belong in the OpenAPI descriptions under `contract/`.

## Purpose

The Governor protocol connects the TypeScript control plane to customer-side
backends without making the control plane depend on a particular backend or
agent harness. It carries desired state toward a backend and carries observed
state and run data back.

The protocol is designed around reconciliation rather than remote commands.
The control plane records what should exist. A customer-side Governor observes
that state, asks a backend driver to converge the target system, and reports
what happened. Repeating the same work must be safe.

## Decided architecture

HyperShell is one public monorepo with these protocol participants:

```text
TypeScript control plane
        |
        | versioned contract
        v
Rust Governor core
        |
        | REST driver protocol described by OpenAPI
        v
Rust backend driver
        |
        v
Customer runtime
```

The repository layout reflects those boundaries:

- `apps/api`, `apps/web`, and `apps/cli` contain the TypeScript applications.
- `packages/domain` and `packages/plugins` contain shared TypeScript packages.
- `contract/` is the canonical source for OpenAPI descriptions and generated
  TypeScript and Rust clients.
- `backends/` is one Rust workspace. `backends/core` contains the Governor
  core, `backends/agentcore` contains a backend implementation, and
  `backends/conformance` tests the shared contract. `backends/kubernetes` is
  the planned location for a future backend and is added only with its first
  real repository-owned content. The existing Kubernetes driver remains in
  the [Steward project](https://github.com/apelogic-ai/steward) for now.
- `deploy/` contains deployment assets when those assets have real consumers.

The Governor and its drivers are not separate repositories, and the
core-to-driver wire format is not left open: it is REST described by OpenAPI.

## Boundaries and ownership

The TypeScript control plane owns admitted desired state, user-visible
metadata, and the durable control-plane view. It exposes the versioned API and
does not reach into a customer environment.

The Rust Governor core owns the reusable customer-side protocol behavior:

- authenticating to the control plane;
- negotiating a supported contract version;
- obtaining a consistent desired-state view;
- resuming incremental delivery after a restart or disconnect;
- dispatching neutral reconciliation requests to a backend driver;
- recording durable progress needed for safe retries; and
- returning status, events, and other observations idempotently.

A backend driver owns translation between the neutral driver contract and one
target runtime. Backend-specific authentication, resource discovery, creation,
adoption, cancellation, and health checks stay behind this boundary. A driver
must not change the meaning of shared resources or make the control-plane
contract backend-specific.

The target runtime remains the authority for whether a backend operation
actually succeeded. The control plane stores the driver's observation; it
does not infer success from delivery alone.

## Connection direction

Customer-side components initiate their control-plane connections. The
control plane does not require inbound access to a customer environment.
Backend-local ingress, when a target runtime needs it, is a deployment concern
behind the driver boundary and is not a reverse control-plane connection.

The Governor core calls a driver through the versioned REST driver protocol.
Whether the core and driver share a host, a cluster, or another customer-side
network boundary does not change the contract.

## Reconciliation model

Reconciliation is level-triggered. A delivery says that state may have
changed; it is not an instruction that may be applied only once. For each
resource, the Governor compares:

1. the desired state from the control plane;
2. the most recent durable observation; and
3. the actual state returned by the backend driver.

It then converges the backend or reports why convergence is not possible.
Expected resource failures are reported for that resource and do not block
unrelated resources.

Desired state and observed state have separate writers. The control plane
writes specifications and metadata. The Governor writes status and append-only
observations permitted by the contract. Optimistic version checks prevent an
old observation from replacing a newer one.

All delivery paths are at least once. The following operations therefore need
stable idempotency identities defined by the OpenAPI contract:

- desired-state delivery and acknowledgement;
- backend create, adopt, update, cancel, and cleanup operations;
- status updates;
- event and artifact uploads; and
- any customer-side report that creates a control-plane record.

An identical retry has the same result. Reusing an identity for different
content is a conflict. A retry policy must never silently turn one execution
attempt into another attempt.

## Establishing and resuming state

A Governor first negotiates a mutually supported contract version and
establishes its backend-scoped identity. Authentication and scope come from
the verified connection, not from tenant or backend identifiers supplied in a
request body.

The Governor then obtains a consistent full view before consuming incremental
changes. It persists the returned continuation point only after the
corresponding state is durable. If that continuation point expires, the
Governor discards the partial incremental view, performs another consistent
full read, and resumes from the new point.

Incremental delivery may use bounded polling. A later notification mechanism
may wake a poller, but it must not become a second source of state or ordering.
The versioned REST contract remains authoritative.

A restart or temporary network failure may repeat deliveries and uploads.
Durable cursors, idempotency identities, and backend adoption are what make
that repetition safe. Process memory alone is not sufficient protocol state.

## Driver interaction

The Governor sends a driver only the neutral information required to
reconcile a resource. The driver returns a neutral observation containing the
result, backend identity needed for later adoption, and plain-language failure
information when applicable.

The driver contract must remain:

- independent of agent harness names and native command-line flags;
- independent of literal role, flow, state, channel, repository, model, or
  tenant names;
- open to backend capability declarations without treating them as a fixed
  platform allowlist; and
- free of fixed outbound message templates.

Harness-specific translation belongs in a runtime adapter. A runtime without
a specialized adapter must still be able to provide the minimal events and
metrics required by the shared contract.

The REST boundary makes conformance observable. The conformance workspace can
send canonical requests to a driver and verify responses without depending on
the driver's internal Rust modules or its target runtime's implementation.

## Status, events, and errors

Status describes the current observation, not a command history. A status
update identifies the desired generation it observed and is rejected when it
would overwrite a newer resource version.

Append-only events carry ordered run observations that do not fit current
status. Event identities and ordering are explicit so batches can be retried
or arrive more than once without duplication. Bulk bytes are referenced as
artifacts rather than embedded in status.

Successful delivery is different from successful application. When a driver
cannot apply desired state, the Governor records an explicit negative
observation and acknowledges the delivery after that observation is durable.
One rejected resource must not stall the stream.

Protocol errors have stable machine-readable fields for clients and separate
plain-language explanations for people. User-facing text must not expose
internal error codes, secret material, another scope's identifiers, or raw
backend errors.

## Contract source and generated clients

`contract/` is the only canonical wire-contract source. Design documents
explain intent and invariants; they do not duplicate complete schemas.

OpenAPI changes and generated clients move together. A contract change is
complete only when the REST behavior, OpenAPI description, TypeScript client,
Rust client, canonical examples, and conformance coverage agree. Producers and
consumers must not hand-maintain local copies of shared request or response
types.

Compatible additions use optional fields or explicitly open value sets.
Changing ownership, idempotency, required fields, or the meaning of an
existing field is a versioned breaking change.

## Compatibility window

Every deployed piece at a versioned boundary supports both the current
contract version and the immediately previous contract version. This includes
the control-plane API, Governor core, and independently deployed drivers.

At connection time, peers select one mutually supported version. One request
or reconciliation session does not mix versions. If there is no common
version, the component reports a clear incompatibility and performs no work
under a guessed shape.

The two-version window allows the control plane and customer-side components
to be upgraded in either order:

1. publish components that understand the current and previous versions;
2. upgrade either side while they continue using a common version;
3. upgrade the remaining side; and
4. retire an older version only after no deployed peer relies on it.

`backends/conformance` exercises each supported version. Compatibility is a
tested property of the real generated clients and driver endpoints, not only
a documentation claim.

## Customer-side artifacts

Customer-side Governor and driver artifacts are versioned and signed. A
deployment verifies an artifact before installing or starting it and records
the artifact version in its capability information. The signature establishes
the integrity and origin of the distributed software; it does not grant that
software additional runtime authority.

Artifact packaging, signing metadata, and verification behavior must be
consistent across supported customer-side components. The contract does not
assume a particular registry, deployment system, or customer environment.

This artifact requirement is separate from the unresolved question of where
runtime policy envelopes are bound.

## Protocol invariants

Implementations preserve these invariants across every supported version:

1. The control plane does not initiate a connection into a customer
   environment.
2. The control plane owns desired state; the Governor owns only the observed
   fields and reports granted by the contract.
3. Reconciliation and delivery retries are idempotent.
4. A stale process or resource version cannot overwrite a newer observation.
5. Backend-specific behavior stays behind the REST driver boundary.
6. Contract and configuration shapes remain neutral to agent harnesses and
   tenant-defined names.
7. Secrets and usable credentials do not appear in ordinary status, events,
   logs, or errors.
8. Exact wire shapes come from OpenAPI, and generated clients are regenerated
   from that source.
9. Every deployed protocol participant supports the current and previous
   contract versions.
10. Customer-side artifacts are versioned, signed, and verified before use.

## Open questions

The following decisions are intentionally not made here:

- which durable executor, if any, the Governor core uses;
- whether every target serverless environment can support the required Rust
  components;
- the model for checking individual tool calls;
- where runtime policy envelopes are bound; and
- the design and ownership of stand-in kits used before a backend is ready.

Resolving one of these questions requires a separate decision and a contract
change only if the answer crosses a versioned boundary.

## Deliberately outside this document

This document does not define resource schemas, endpoint paths, authentication
formats, a persistence engine, a workflow engine, provider-specific resources,
deployment topology, or the open questions above. Those details belong in the
canonical contract, a backend implementation, or a later focused decision.
