# AgentCore backend

This crate provides the AgentCore request and response interceptor, durable Governor,
minimal tool target, and deterministic Runtime probe. The Lambda handlers build
for `arm64` on the `provided.al2023` runtime with `bootstrap` as the handler.

## Enforcement path

The REQUEST interceptor verifies each ES256 run token against the public half
of the in-account signing key. It checks the signature, key ID, issue and expiry
times, run ID, and signed grant digest. Similarly named MCP arguments are not
trusted.

For each `tools/call`, the interceptor reads the held authority from the
backend-local DynamoDB table, requires its grant digest to match the token, and
checks the requested tool against the held allowed-tool list. An admitted call
gets a fresh `_hypershell.runId`, overwriting any caller value. A refusal
returns an MCP JSON-RPC error without calling the target. The enforcement path
never calls the control-plane API.

The same verified run context is required on the response path. A `tools/call` response with JSON-RPC error code
`-32042` and a URL in `error.data.elicitations` is replaced with a fixed consent-required error before it reaches the
agent. The URL and upstream error data are neither returned nor recorded. The interceptor records an `ask` verdict
for the tool; renewal reports it as a `toolCall` event with a `notExecuted` outcome. Other responses pass unchanged.

The authority table has a String partition key named `run_id`, no sort key or
secondary index, and DynamoDB TTL on the Number attribute `expires_at`. The
item stores only the signed grant digest in `grant_digest` and its one
allowed-tool list as JSON in `allowed_tools`, together with safe governance
state and timestamps. Cancellation or a terminal response removes the digest
and allowed-tool list in the same conditional update that records the state,
so the status remains readable while tool authority ends immediately.

## Run status

The IAM-authenticated in-account run API serves a caller's run governance
status at `GET /api/v1/runs/{run_id}`. Admission records `admitted` or
`refused`; an answer that ends without a terminal marker records `responded`,
with `updatedAt` carrying the observed response end time; cancellation records
`cancelled`; and the API derives `expired` after the held authority lifetime
passes. Cancellation revokes local authority before any provider cleanup, so
later tool calls are refused immediately. If a provider session ID is known,
stopping that session is best effort and cannot undo governance cancellation.

An agent signals a terminal response with the final STREAM event
`hypershell.run.completed` or `hypershell.run.failed`. The response interceptor
records `completed` or `failed` only when exactly one of those markers is
present. A markerless streaming or non-streaming response records `responded`,
which is not completion and does not remove tool authority. A later marker may
still complete or fail the run; cancellation and expiry continue to apply.

## Durable Governor

The durable handler records three steps: hold the signed FlowGrant, invoke the
configured AgentCore Runtime, and post the Runtime's returned RunEvent batch to
the Governor API. The Runtime invocation uses the run ID as its session ID and
sets `X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token` to the run token. The
Runtime step is checkpointed by `aws-durable-execution-sdk-rust` v1.0.0, so a
replay does not invoke the agent twice.

The Runtime response must be the RunEvent batch accepted by
`POST /api/v1/governor/runs/{run_id}/events`; the backend does not embed a
flow-specific output template.

## Lambda configuration

The interceptor requires:

- `HYPERSHELL_AUTHORITY_TABLE`
- `HYPERSHELL_RUN_TOKEN_KEY_ID`
- `HYPERSHELL_RUNTIME_ARN`

The Governor requires:

- `HYPERSHELL_RUNTIME_ARN`
- `HYPERSHELL_API_URL`
- `HYPERSHELL_AUTHORITY_TABLE`
- `HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN`

The one-shot bootstrap uses the same binary with
`HYPERSHELL_GOVERNOR_MODE=register` and also requires
`HYPERSHELL_BACKEND_IDENTITY`. The referenced secret initially contains the
enrollment token. Bootstrap registers once, then replaces it with the backend
credential, session ID, lease generation, and backend ID. Running register mode
again on a secret that already holds that registration returns the stored
backend ID and sends nothing, so the enrollment token is never replayed. A secret
that looks like a registration but is incomplete is refused without being sent,
and only an enrollment code (`enr_…`) is ever sent to register.
To register again (for example after the backend was revoked, which the next
renewal reports), put a new enrollment code in the secret. Normal
invocations read and reuse that registration; no credential or session value is
stored in Lambda configuration.

A second non-durable function uses the same ZIP with
`HYPERSHELL_GOVERNOR_MODE=renew`. Its scheduled invocation reads the stored
registration and calls the heartbeat endpoint. A fenced session is surfaced as
a failed invocation and is not retried inside the handler. Each heartbeat
reports `HYPERSHELL_GOVERNOR_VERSION` (the release version; Terraform sets it
only for a published package) and `HYPERSHELL_GOVERNOR_PROFILE` (`discovery` or
`governance`) when they are set, and leaves out any that are not. Full-profile renewal
also requires `HYPERSHELL_GRANT_TABLE`, `HYPERSHELL_RUNTIME_ARN`, and
`HYPERSHELL_GRANT_SNAPSHOT_VALID_FOR_SECONDS`. It reads the active FlowGrants
for this backend, stages a complete local snapshot, conditionally swaps the
current marker forward in one DynamoDB transaction, and then removes only
snapshots older than the marker it re-reads. Overlapping renewals therefore
cannot publish an older snapshot or remove a newer one.
The full profile invokes renewal once when it is first created and then on the
configured renewal schedule. Admission refuses a missing or stale snapshot;
the deployment keeps snapshots fresh for twice the renewal interval.

## Private network ownership

A dedicated VPC is recommended for the governed private network. Its DNS
firewall is associated with the whole VPC, so sharing that VPC with unrelated
workloads applies the governed DNS policy to those workloads too. Which VPC to
use is the admin's choice; the install never refuses it.

The full profile gives that VPC private endpoint paths for the AgentCore tool
Gateway, both ECR APIs used to retrieve the Runtime image, CloudWatch Logs, and
the regional S3 service used for image layers. The DNS firewall allows those
regional service names before blocking other queries.

Discovery lists the account's AgentCore Runtimes, reads their network
configuration, and resolves their subnets to VPCs. When an ungoverned Runtime
resolves to the governed VPC, including through different subnets, the scan
reports a High `runtime.network.shared-governed-vpc` finding for that VPC,
naming each runtime, with a fix: govern the runtime or move it to another VPC.
The apply does not check this and never fails on it. AgentCore does not
inventory arbitrary VPC workloads, so discovery cannot see other services in
the VPC; keeping it to governed runtimes stays the admin's call.

The tool and entry Gateways each invoke a stable Lambda alias rather than an
unqualified interceptor function ARN. Each normal apply publishes the
code-signed ZIP and moves both aliases to their new immutable versions. The
configured updater role may move existing aliases on only these two functions
and is explicitly denied permission to create another alias, keeping the alias
set fixed. The interceptors have no Lambda layers, so every deployed byte is
covered by their code-signing configuration. To roll back without changing
either Gateway, set `interceptor_alias_version` or `admission_alias_version` to
an earlier published version. The first alias-enabled apply updates each
Gateway once while carrying its complete authorizer, role, protocol,
interceptor-input, and policy-engine configuration.

## Connection key

A governed install has one key for connection values: an asymmetric KMS key
(`RSA_4096`, encrypt and decrypt) created by the deployment module. A browser
encrypts a connection's secret to its public half; the private half never leaves
KMS. The module reads the public half when it plans and gives it to the renewal
function as `HYPERSHELL_CONNECTION_ENCRYPTION_KEYS`, a JSON list of
`{ keyId, algorithm, suites, publicKeyJwk }`. Renewal sends that list with every
heartbeat, and the control plane offers exactly the keys of the latest heartbeat.
A list that holds anything but public keys under opaque names is not sent at
all. The key is named by its KMS key ID, never its ARN, so nothing published
carries an account or region.

The algorithm and the suites are data, not code: the Governor forwards them as
configured. Today the one key is published with algorithm `RSA-OAEP-256` and
suite `RSA-OAEP-256+A256GCM` (a random data key wrapped to the key, the value
encrypted with AES-256-GCM). A later algorithm or suite is another entry in the
module's list and another known value on the control plane, which keeps only
the keys and suites it knows and still accepts the heartbeat.

No role can decrypt with the key yet. That permission belongs to the connection
provisioner and arrives with it. The key a Governor registers with is a
different key: it exists only in the registering process and is used once, to
receive the Governor's credential; it is never published for connection values.
A discovery-only install has no connection key and publishes none. Replacing the
key takes an apply, which publishes the new one at the next heartbeat.

## Governed-loop exit artifacts

The entry Gateway's interceptor runs on requests and on responses. The
deployment module declares both interception points, and the Governor sets the
response side to streaming mode on every renewal, because the Terraform provider
cannot express that mode. A plan after a clean install therefore shows no change
to the entry Gateway.

The entry REQUEST interceptor removes any caller-supplied run-token handoff
header and replaces it with the token minted for the admitted run. The entry
Gateway invokes the IAM-authenticated Runtime through a native Runtime target
and its own narrowly scoped role, while both the target and Runtime allowlist
`X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token` for the probe.

The token's `run` claim is the governance run ID. AgentCore assigns its own
provider session ID, and the two values are intentionally independent. The
response interceptor therefore records status against the token claim rather
than the provider session header.

The Rust tool target accepts the tool name supplied by AgentCore Lambda client
context rather than embedding tool names. It requires the interceptor-owned
`_hypershell.runId`, returns a neutral result naming the invoked tool and run,
and writes the same fields as one structured log row. The result also contains
an evidence reference. The probe requires that synchronous target result for
the allowed call and the interceptor's exact refusal response for the refused
call, avoiding an eventually consistent negative-log check.

The Rust Runtime probe has no model or agent harness. It serves `GET /ping` and
`POST /invocations` on port 8080, reads the handed-over run token from
`X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token`, and calls the MCP Gateway
in this order: `tools/list`, the configured allowed tool, then the configured
refused tool. The invocation payload supplies the attempt ID, policy snapshot
reference, and configured step ID and name required by the canonical events.
It returns discovery as a `step` event and both calls as `toolCall` events in a
`RunEventBatch`; the durable Governor posts that batch to the API.

The probe requires:

- `HYPERSHELL_GATEWAY_URL`
- `HYPERSHELL_ALLOWED_TOOL`
- `HYPERSHELL_REFUSED_TOOL`

To confirm the vendor response-interception path before using the consent control, configure one test tool to return
JSON-RPC error `-32042` with a URL in `error.data.elicitations`, then run:

```sh
HYPERSHELL_GATEWAY_URL='<tool Gateway MCP URL>' \
HYPERSHELL_RUN_TOKEN='<a current run token that grants the test tool>' \
HYPERSHELL_CONSENT_TOOL='<the Gateway-visible test tool name>' \
  deploy/agentcore/scripts/probe-consent-response.sh
```

The probe prints only a fixed pass or failure message. It succeeds only when the Gateway returns the interceptor's
exact safe replacement with no URL or upstream response data.

The values are deployment configuration. Tool names must be the exact
Gateway-visible names; neither name is embedded in platform code.

Apply `deploy/agentcore-bootstrap` first with the existing Governor credential
secret containing its one-use enrollment token. Pass that root's `backend_id`
output to `deploy/agentcore.handler_contract.backend_id`, then apply
`deploy/agentcore` with separate Terraform state. The main root injects its own
Gateway URL into the Runtime environment during that apply; callers configure
only the allowed and refused Gateway-visible tool names. The registration root
can be destroyed after the main root is successfully applied because the
registered credential remains in the external secret.

The in-account admission path hands these exact SDK actions to its deployment:

- the entry interceptor role needs `kms:Sign` on the locally owned run-token
  key only; `dynamodb:GetItem` and `dynamodb:Query` on the grant table; and
  `dynamodb:GetItem`, `dynamodb:PutItem`, and `dynamodb:UpdateItem` on the
  authority table used for admission and response state;
- the tool interceptor role needs `kms:GetPublicKey` on that same key, plus
  `dynamodb:GetItem` on the authority table;
- the run API role needs `dynamodb:GetItem` and `dynamodb:UpdateItem` on the
  authority table and
  `bedrock-agentcore:StopRuntimeSession` on the admitted runtime.

The roles also need their normal log-write access. Terraform tests assert each
action and resource scope independently.

The durable Governor role needs `secretsmanager:GetSecretValue` on the
registration secret, `bedrock-agentcore:InvokeAgentRuntime` on the configured
Runtime, `lambda:CheckpointDurableExecution`,
`lambda:GetDurableExecutionState`, and log write access. The renewal Governor
role may read discovery resources, set STREAM response interception on the
entry Gateway, and get, query, put, transactionally replace, and delete
snapshot rows in the grant table. The bootstrap role additionally needs
`secretsmanager:PutSecretValue` on that one secret. The Governor API call uses
its in-memory session credential over HTTPS and requires no additional IAM
action. No other role may write the grant table.

## Enrollment from another account

A hosted control plane can place the one-use enrollment token directly in a
Governor credential secret in another account:

1. In the backend account, create the credential secret with a
   customer-managed KMS key.
2. Set `governor_credential_secret.secret_arn`, `kms_key_arn`, and
   `hosted_enrollment_role_arn` in `deploy/agentcore`. The module attaches a
   secret resource policy that permits only that role to call
   `secretsmanager:PutSecretValue` on that secret.
3. Add this statement to the customer-managed key policy, replacing the example
   role ARN and region. In a KMS key policy, `Resource: "*"` means the key to
   which the policy is attached.

   ```json
   {
     "Effect": "Allow",
     "Principal": {
       "AWS": "arn:aws:iam::210987654321:role/example-hosted-enrollment"
     },
     "Action": [
       "kms:GenerateDataKey",
       "kms:Encrypt"
     ],
     "Resource": "*",
     "Condition": {
       "StringEquals": {
         "kms:ViaService": "secretsmanager.us-east-2.amazonaws.com"
       }
     }
   }
   ```

4. In `deploy/api`, set `private_enrollment.credential_secret_arn` and
   `credential_kms_key_arn` to those exact cross-account resources. Invoke the
   private enrollment function normally; its behavior is unchanged.

Enabling `hosted_enrollment_role_arn` makes `deploy/agentcore` the owner of the
secret's complete resource policy and replaces any existing policy. If other
statements must remain, leave this input unset and manage a combined secret
policy outside this module instead.

## Packaging

Each HyperShell release publishes the Governor package as a release asset,
`hypershell-agentcore-governor-<tag>-arm64.zip`, with its SHA-256 in the
release's `SHA256SUMS`. `deploy/agentcore-bootstrap` and `deploy/agentcore`
take it as `governor_package = { version = "<tag>", sha256 = "<hex>" }`. During
plan, Terraform downloads the package into `.terraform/hypershell/` in the
working directory and uses it only if it matches that hash. This needs `bash`,
`curl`, and `sha256sum` or `shasum` on the machine that runs Terraform, and
Terraform 1.9 or later (earlier versions refuse these modules at `init`). If
you save a plan and apply it elsewhere, run the apply from the same working
directory contents, including `.terraform/hypershell/`.

To build the packages yourself instead, with `cargo-lambda` and `zip` installed,
run:

```sh
backends/agentcore/package.sh
```

It produces these deployment inputs under `backends/agentcore/dist/`:

- `hypershell-agentcore-interceptor.zip`
- `hypershell-agentcore-governor.zip`
- `hypershell-agentcore-tool-target.zip`

Build and push the probe image from the repository root with a deployment-owned
image URI:

```sh
docker buildx build \
  --platform linux/arm64 \
  --file backends/agentcore/probe/Dockerfile \
  --tag "$PROBE_IMAGE_URI" \
  --push \
  backends
```

After deployment, the coordinator runs `exit-run.sh` with the deployed API URL
and Governor function output plus the run, attempt, configured step ID and
name, policy snapshot, issued run-token, and signed FlowGrant inputs. The script
invokes the durable Governor and requires the synchronous allowed-target
evidence, exact refused/not-executed outcome, and accepted event batch.
