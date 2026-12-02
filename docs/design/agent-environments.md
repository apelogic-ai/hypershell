# Agent environments

Status: decided direction. This document defines the smallest environment
model to implement first. Exact wire fields belong in the versioned contracts
when implementation begins.

This document complements the [backend contract](backend-contract.md). The
backend contract keeps reconciliation neutral across runtime providers. This
document defines how a repository's toolchain becomes an immutable runtime
image without tying an agent definition to one harness.

## Decision

An agent definition has four independent parts:

- a harness adapter, which translates the neutral run protocol for one agent
  harness;
- instructions, which describe the work;
- access, which names approved tools, connections, and workload permissions;
  and
- an environment, which describes the toolchain and filesystem needed to run
  the work.

The environment is declarative and harness-neutral. A repository normally
declares it with `.devcontainer/devcontainer.json`, with a root `Dockerfile` as
the fallback. The platform builds the environment ahead of time, publishes an
arm64 image, and resolves that image to an immutable digest. It never installs
a repository toolchain during a run.

Every run uses a previously resolved digest and records that digest as
evidence. Instructions, harness selection, and access can change without
changing the environment when the toolchain stays the same.

## Resolution order

Resolution is deterministic for an exact repository commit and environment
generation:

| Order | Source | Result |
| --- | --- | --- |
| 1 | An explicitly pinned digest, or a previously completed build for this exact generation | Use that digest after verification. |
| 2 | `.devcontainer/devcontainer.json`, or a root `Dockerfile` when no devcontainer exists | Build once and record the resulting digest. |
| 3 | An operator-supplied image override | Resolve and verify it; a digest-pinned override is order 1. |
| 4 | The operator-configured platform default image | Use its verified digest. |

A cached digest belongs to the repository commit and resolved inputs that
produced it. It does not hide a changed repository specification. A repository
spec takes precedence over an unpinned operator image, while an explicit digest
pin remains the reproducibility override.

All successful paths end in a digest. Tags and mutable branch names are inputs
to resolution, not identities that a run may execute. If policy requires the
input itself to be pinned, an unpinned override is refused rather than silently
resolved.

The first slice recognizes only the conventional devcontainer path and root
Dockerfile. Multiple named environments in one repository require a later
design.

## Registry declaration and egress

The devcontainer specification has no standard field for the package and
toolchain registry hosts needed at build time or run time. A repository puts
that additional metadata in one small sidecar file:

```text
.hypershell/environment.json
```

The first schema is deliberately small:

```json
{
  "schemaVersion": 1,
  "registries": [
    "packages.example.invalid",
    "registry.example.invalid"
  ]
}
```

Entries are host names, not URLs, credentials, commands, or repository names.
Secrets for private registries remain connections inside the customer-side
security boundary; they never appear in this file, the resolved environment,
run evidence, or logs.

The resolved registry set is the union of:

- fully qualified hosts explicitly present in base-image and devcontainer
  feature references; and
- the sidecar's `registries` values.

Unqualified image references are not treated as permission to contact a
well-known public registry. A repository that declares no registry hosts gets
an empty environment-registry set, so registry egress is denied by default.
The set feeds the run's egress allowlist alongside endpoints separately
authorized through access and connections. The platform does not add implicit
package, image, model, or source-control hosts.

The ahead-of-time builder is limited to the same resolved registry set. A
fully qualified `FROM` or feature reference declares its host; an unqualified
reference declares none and therefore cannot be pulled. Package installation
that needs another registry succeeds only when the sidecar declares that host.

## Build and update lifecycle

Environment resolution runs during repository onboarding and after a
default-branch change. A changed environment generation is built and verified
before any run can select it. Concurrent requests for the same generation join
the same build; they do not start per-run builds.

The builder uses the exact repository commit and resolved specification. Its
output includes:

- the image digest and compressed size;
- the source commit and hashes of the environment inputs;
- build provenance and a software bill of materials;
- signature and scan results; and
- the resolved registry hosts.

A build becomes eligible only after required signing and scanning succeed.
Base images and imported build features are digest-pinned by default. An
operator can explicitly select a policy that permits a mutable build input,
but that exception is recorded and the completed environment is still pinned
to its output digest. Verification happens again before backend
reconciliation, so a copied or replaced artifact cannot become eligible merely
because its repository name matches.

Toolchain installation declared by a devcontainer or Dockerfile happens in
this ahead-of-time build. A run can use a backend-native command operation to
start the requested work, but it must not turn that command into an installer.
For AgentCore, this follows the custom-image model and keeps
`InvokeAgentRuntimeCommand` for deterministic command execution inside the
already prepared image.

## Backend reconciliation

The shared control plane identifies an environment by neutral source and
digest evidence. Provider image URIs, runtime identifiers, and update calls
remain inside a backend driver.

The Governor core asks the driver to reconcile the resolved environment using
the normal idempotent lifecycle in the [backend contract](backend-contract.md).
The AgentCore driver reconciles one Runtime for one resolved environment image
generation ahead of runs. Runs reuse that Runtime; they do not create a new
Runtime or image for each attempt.

In the current Terraform composition:

- `deploy/kits/agentcore-agent` remains the owner of the Runtime and receives a
  digest-pinned `container_image_uri`;
- `deploy/agentcore-runtime-closure` remains the owner of the entry resource
  policy and exposes the run-token header that the kit-owned Runtime must
  allowlist while remaining IAM-authenticated; and
- changing the environment digest updates the kit-owned Runtime artifact
  without moving image ownership into the closure module.

The closure must survive a Runtime image update, and the Runtime owner must
preserve the closure's request-header allowlist on its next apply. The design
does not add a second Runtime owner, a per-run installer, or a
provider-specific image field to the shared agent definition.

The AgentCore driver publishes and retains the resolved image in a private ECR
repository in the account that owns the Runtime. The neutral environment model
does not require other backends to use ECR or a central platform registry.

The exact contract addition is deferred until implementation, but every driver
must receive the same neutral desired digest and return the digest it actually
reconciled. A backend that cannot use the resolved environment returns a plain
negative observation through the existing capability and reconciliation
model; shared code does not gate on a literal backend name.

## Run evidence

Before starting work, a run records:

- the resolved environment identity and image digest;
- the repository commit and environment input hashes;
- the backend observation that names the reconciled digest;
- the signature and scan evidence used for admission; and
- the declared registry set used to derive environment egress.

The recorded digest is the image that the backend observed, not merely the
digest that the control plane requested. A mismatch prevents the run from
starting and is reported in plain language. Evidence contains no registry
credentials, connection secrets, private keys, or environment variables.

## Image size and cold start

The current AgentCore Runtime V1 limit is 2 GB for the compressed container
image. The shared image is currently about 1.15 GB compressed, leaving roughly
0.85 GB before that provider boundary. The measurement is recorded for each
build rather than treated as a permanent constant.

The builder measures the compressed manifest after push and before Runtime
reconciliation. If the image exceeds the selected backend's reported limit,
the environment is refused with its measured size and the supported size in
plain language. The platform does not strip tools, fall back to a different
image, or move installation into the run. The repository or operator can make
the image smaller or select a backend whose declared capability supports it.

Large images also increase transfer and initialization work. Ahead-of-time
builds, multi-stage Dockerfiles, and reuse of a reconciled Runtime keep that
cost out of the run path. Layer caching can improve build time, but it must not
change the final digest or the evidence requirement.

AgentCore documents the compressed image limits in its
[Runtime platform versions](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-how-it-works.html#runtime-platform-versions)
and documents one-shot command execution in
[Shell execution](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-shell-execution.html).

## Smallest first slice

The first implementation contains only what is required to prove the model:

1. Resolve one conventional environment per repository using the order above.
2. Read optional registry hosts from `.hypershell/environment.json`; no file or
   an empty list means no environment registry egress.
3. Build one arm64 image on onboarding or a default-branch change, then sign,
   scan, measure, and pin it by digest.
4. Reconcile the digest into the existing AgentCore kit Runtime before a run.
5. Start work in that prepared Runtime and record the observed digest with the
   run.

The platform default remains an operator-configured, digest-pinned image so a
repository without an environment file continues to work without an implicit
build.

This slice does not add a build service per run, a package catalog, multiple
named repository environments, a new persistence system, or a second Runtime
owner.

## Required tests

Implementation starts with tests that prove:

- digest pin, repository spec, operator override, and platform default resolve
  in the documented order;
- a changed specification cannot reuse a digest from an older generation;
- a run never invokes an environment build or toolchain installer;
- a run records the digest observed by the backend, and a mismatch prevents
  start;
- no registry declaration produces an empty registry allowlist, and an
  undeclared registry is refused;
- an unpinned image is refused when the selected policy requires a pin;
- an oversized compressed image is refused before Runtime reconciliation;
- the kit receives the digest-pinned image while the closure remains attached;
  and
- no secret from registry access appears in the environment or evidence.

Contract and conformance tests use neutral environment fixtures. Backend tests
add the provider-specific reconciliation and size-boundary proof.

## Deferred work

Later focused designs may cover multiple environments per repository,
cross-repository build-layer sharing, alternate builders and runtime providers,
interactive environment selection, longer-lived prewarming, and provider
versions with different image limits. None is required for the first slice.

This direction follows the public prior art in
[repo-defined development environments](https://github.com/aws-samples/sample-autonomous-cloud-coding-agents/issues/387):
resolve to a digest, build ahead of tasks, record the resolved image, and avoid
slow, non-deterministic per-run installation.
