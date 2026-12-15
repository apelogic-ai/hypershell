# Slice-1 live proof

This harness prepares one test-account proof of the complete first slice:
install the API, enroll a discovery-only backend, discover a plain kit-owned
Runtime, read its inventory and findings, expand the backend around that
Runtime, apply the separate Runtime closure, admit and synchronize a FlowGrant,
invoke through the entry Gateway, cancel the run, observe the next tool call
being refused, and tear everything down.

No account identifiers, ARNs, credentials, Terraform state, or proof evidence
belong in the repository. The harness writes them with restricted permissions
under the git-ignored `/.evidence/` directory.

## Dry run and approval

The credential-free dry run prints all eleven phases and deliberately does not
call AWS, Terraform, `curl`, or `jq`:

```console
bash deploy/live-proof/slice-1.sh --dry-run
```

A live run requires an explicit write-approval flag:

```console
bash deploy/live-proof/slice-1.sh \
  --execute \
  --approve-aws-writes \
  --config .evidence/slice-1.env
```

This preparation does not make AWS calls. A coordinator must separately approve
the live test-account write before anyone runs the second command.

The command above is the acceptance proof. Its fresh-run behavior is unchanged:
any failure triggers reverse-order teardown and no resume file is written.

## Keep and resume for iteration

During investigation, a live run can keep its stacks after a failed phase:

```console
bash deploy/live-proof/slice-1.sh \
  --execute \
  --approve-aws-writes \
  --keep-on-failure \
  --config .evidence/slice-1.env
```

The failure still exits unsuccessfully. Before returning, the harness stops an
active invocation, captures failure evidence, skips infrastructure teardown,
and writes `resume.json` in that run's evidence directory. The file records the
AWS account, region, run prefix, last completed phase, failed phase, Terraform
state metadata, evidence-local paths, and produced resource identifiers. It
does not contain credentials, tokens, or secret values.

Resume from that file in the worktree containing the intended fix:

```console
bash deploy/live-proof/slice-1.sh \
  --resume .evidence/slice-1-YYYYMMDDTHHMMSSZ/resume.json \
  --approve-aws-writes
```

Resume reuses the kept states, reruns from the failed phase, and applies that
phase's Terraform from the current worktree. It refuses a different AWS account
or region, state whose recorded identity or content changed, unsupported resume
schemas, and paths outside the run's evidence directory. Another failure keeps
the environment again and updates the resume file. Success tears down and marks
the file `torn-down`. A resumed iteration is diagnostic evidence, not a fresh
acceptance proof.

When only the backend implementation or its signed artifacts changed, reapply
that stack without recreating the API or kit:

```console
bash deploy/live-proof/slice-1.sh \
  --resume .evidence/slice-1-YYYYMMDDTHHMMSSZ/resume.json \
  --reapply-backend \
  --approve-aws-writes
```

This mode still requires the exact account, region, run prefix, paths, and all
three Terraform lineages. API and kit state content must also be exact. Only the
backend state digest may differ, which permits recovery from a partial backend
apply. The harness renders the current full-backend input, reapplies only that
stack, and continues at the recorded failed phase, never earlier than phase 05.
It does not reapply the API, discovery profile, or kit setup. A later successful
teardown can still remove the Runtime closure before destroying the kept stacks.

To discard a kept environment without resuming the proof:

```console
bash deploy/live-proof/slice-1.sh \
  --teardown .evidence/slice-1-YYYYMMDDTHHMMSSZ/resume.json \
  --approve-aws-writes
```

Explicit teardown uses the recorded states in dependency order. If cleanup
fails, the resume file stays available so teardown can be retried.

## Prerequisites

Live mode requires the AWS CLI, Terraform, `curl`, `jq`, and `python3` with
`botocore` installed (the `boto3` package provides it). Verify the same Python
interpreter the harness will use before approving writes:

```console
python3 -c 'import botocore'
```

## Local inputs

Copy `slice-1.env.example` and every referenced tfvars, JSON, and secret file
under `.evidence/`. The inputs reuse existing VPC coordinates, immutable
container images, signing secrets, and the empty Governor credential secret;
the harness does not create those prerequisites.

The proof VPC must also provide persistent interface endpoints for ECR API,
ECR Docker, Logs, and the AgentCore Gateway with private DNS enabled, plus an
S3 gateway endpoint on the private route tables. The endpoint security group
must accept HTTPS from the Runtime security groups. The proof selects
`existing` mode for both the kit registry path and backend Gateway path, so
overlapping runs share these prerequisites instead of competing for private
DNS endpoint ownership. The harness neither owns nor tears down those
persistent endpoints.

Set `RUN_PREFIX` to the unique name of this run. It begins with a lowercase
letter, contains lowercase letters, digits, or single interior hyphens, and is
at most 39 characters. The harness derives hyphenated AWS resource names and
underscore-form Runtime, endpoint, and raw tool names from this one value.
Callable tool identifiers combine the derived Gateway target and raw tool as
`target___tool`.
Each run therefore has disjoint owned names. The harness does not count or cap
overlapping runs; if the provider refuses another run, that response is kept as
ordinary failure evidence.

The API tfvars must be a JSON object that configures its private enrollment,
one portal client, and the
SHA-256 digest of the separate authority-admission bearer. For disposable proof
data, configure the database so its later destroy is intentional
(`deletion_protection = false` and `skip_final_snapshot = true`). The portal
client secret and authority-admission bearer stay in separate local files. The
harness exchanges the former at `/api/v1/auth/token` and uses the latter only
at `/api/v1/authority/flow-grants`. The harness writes an evidence-local copy
with every API resource name derived from `RUN_PREFIX`; any names in the source
object are replaced. Managed-egress names are derived the same way when that
optional object is present.

The kit tfvars configure `deploy/live-proof/kit`, which composes
`deploy/kits/agentcore-agent` with
`deploy/agentcore-runtime-closure`. The first apply leaves the Runtime plain
for discovery. After the full backend exists, the same state applies the
backend's custom run-token header and IAM caller boundary without transferring
Runtime ownership. Set `inference_resource_arn` to one foundation model or
inference profile ARN. The kit Runtime role grants only `bedrock:InvokeModel` and
`bedrock:InvokeModelWithResponseStream` on that configured resource so the
inventory can prove the Runtime's model access.
The harness overrides the kit's `name_prefix` with the underscore form of
`RUN_PREFIX`, so the source kit tfvars do not provide another naming input.
It also selects the kit's existing registry path because the proof preparation
owns the persistent ECR, Logs, and S3 endpoints.

The discovery and full backend tfvars are JSON tfvars objects and address the same
`deploy/agentcore` state. The discovery file sets the discovery-only profile.
The full file sets the full profile with no install-owned Runtime; the harness
injects the freshly deployed API URL and registered backend ID into its local
copies, and passes the kit Runtime ARN through `governed_runtimes`. The full
template may omit `handler_contract.backend_id` or use
`PLACEHOLDER_BACKEND_ID`; a different concrete value is refused. Governor,
entry Gateway, and cancellation coordinates come from the resulting Terraform
outputs rather than prefilled values.
All backend `names` and optional private-network names are replaced in the
evidence-local copies. The full copy also selects the existing Gateway path
provided by proof preparation. In the full template, use
`PLACEHOLDER_ALLOWED_TOOL`, `PLACEHOLDER_REFUSED_TOOL`, and
`PLACEHOLDER_NAMED_TOOL` for the three proof tool definitions; the harness
replaces them with raw names derived from `RUN_PREFIX`.

The FlowGrant template is the unsigned `spec.signed` shape from
`contract/governor/v0/flow-grant.schema.json`. It must bind the discovered
backend, the kit Runtime ARN in `principal.agentRef.id`, the exact caller role,
the named tool and step, and an expiry later than the proof. Use
`PLACEHOLDER_BACKEND_ID`, `PLACEHOLDER_RUNTIME_ARN`, and
`PLACEHOLDER_NAMED_TOOL` for the three bindings. The harness renders an
evidence-local request after registration and the kit apply; a different
concrete backend or Runtime binding is refused.

The entry request uses `PLACEHOLDER_NAMED_TOOL` in
`repeatedCall.toolName`. Its evidence-local copy and the FlowGrant receive the
callable target-and-tool identifier built from the backend's derived raw tool
definition.

`BACKEND_ID` and `KIT_RUNTIME_ARN` in the local environment are optional
assertions. Leave them empty for a fresh proof. If either is set, the harness
requires it to equal the value produced during that run.

Before applying the Runtime closure, the harness directly invokes the Runtime
with the test request until the request reaches the application. A `424`
`RuntimeClientError` whose message starts with `Received error (NNN) from
runtime.` proves that the application handled the request. The platform's
`Runtime health check failed or timed out.` response and other unrecognized
responses are retried within the configured bounds. The response body is kept
in `05-readiness-body.json`, and the local evidence records every attempt plus
both configured bounds in `05-readiness.json` and
`05-readiness-attempts.jsonl`. The defaults are 12 attempts within 480 seconds,
waiting 30 seconds between retryable responses; local runs may override them
with `RUNTIME_READINESS_MAX_ATTEMPTS`, `RUNTIME_READINESS_TIMEOUT_SECONDS`, and
`RUNTIME_READINESS_RETRY_SECONDS`. After closure, the harness repeats the direct
request and requires an AWS `AccessDeniedException`, recording the result in
`06-direct-refusal.json` before continuing through the governed entry.

## Caller middleware example

[`caller.py`](caller.py) is a small example for invoking a governed agent and
then using its in-account run API. It uses the same temporary AWS credentials
for every request and depends only on Python and `botocore` (installed with
`boto3`). Supply deployment outputs and an agent-specific request body; the
helper does not embed a payload or resource name.

```console
python3 deploy/live-proof/caller.py invoke \
  --region "$AWS_REGION" \
  --entry-arn "$ENTRY_GATEWAY_ARN" \
  --entry-url "$ENTRY_GATEWAY_URL" \
  --invocation-path "$INVOCATION_PATH" \
  --body-file request.json \
  --headers-file response-headers.json \
  --output response.json

RUN_ID="$(python3 deploy/live-proof/caller.py run-id \
  --headers-file response-headers.json)"

python3 deploy/live-proof/caller.py status \
  --region "$AWS_REGION" \
  --run-api-url "$RUN_API_URL" \
  --run-id "$RUN_ID" \
  --headers-file status-headers.json \
  --output status.json

python3 deploy/live-proof/caller.py cancel \
  --region "$AWS_REGION" \
  --run-api-url "$RUN_API_URL" \
  --run-id "$RUN_ID" \
  --headers-file cancel-headers.json \
  --output cancel.json
```

The entry request is a SigV4-signed `POST` to the deployment's invocation
path. The example creates a 60-second presigned `sts:GetCallerIdentity` URL
whose signature includes `x-hypershell-entry`, and sends that URL in
`x-hypershell-aws-identity` together with the entry Gateway ARN. Creating the
presigned URL does not call STS and needs no additional STS permission. The
request body is passed through unchanged.

On success, the entry response contains AgentCore's provider session ID in
`X-Amzn-Bedrock-AgentCore-Runtime-Session-Id`. That value is distinct from the
governance run ID carried in the signed run token. The response body is the
agent response. Status and cancellation return the governance object
documented in `contract/run-api/v0/openapi.json`, including `runId`,
`agentRef`, `state`, `createdAt`, and `updatedAt`.

Admission can instead return an entry refusal with open `code` and `reason`
strings; the target is not invoked. IAM authentication can return an AWS HTTP
error before the run API executes, and the run API can return the protocol
error shape for an unavailable run or caller mismatch. The commands preserve
every response body and exit unsuccessfully for a non-2xx status. Callers must
handle unknown refusal codes, governance states, and response fields.

The caller role must be named exactly in the FlowGrant's
`principal.callerPrincipals`. The entry Gateway uses its presigned identity
header for admission; this example does not claim an additional Gateway IAM
action. For the AWS-IAM-authenticated run API Function URL, the caller role
needs exactly `lambda:InvokeFunctionUrl` and `lambda:InvokeFunction` on the run
API Lambda function ARN. AWS documents both actions in
[Using the AWS_IAM auth type](https://docs.aws.amazon.com/lambda/latest/dg/urls-auth.html#urls-auth-iam).

The entry request enables the test agent's repeating-call mode:

```json
{
  "attemptId": "example-attempt",
  "policySnapshotRef": { "id": "example-policy" },
  "stepId": "example-step",
  "stepName": "Example step",
  "repeatedCall": {
    "toolName": "example-target___example-tool",
    "intervalSeconds": 2,
    "durationSeconds": 20
  }
}
```

Set `CANCEL_AFTER_SECONDS` to a positive value shorter than
`durationSeconds`. A successful call before cancellation proves the deployed
run token reached the Runtime and was accepted by the tool Gateway. A later
`refused` result proves governance cancellation revoked tool authority. The
token itself is never returned or written. While the invocation is active, the
harness reads the newly held governance run ID from its own authority table.
After the invocation completes, it records the separate provider session ID
without requiring the two identities to match. Provider session stopping is
best effort when that identifier is known; this proof covers cancellation and
post-cancellation refusal, not immediate process termination.

The authority lookup is bounded and correlated to the invocation it just
started. A candidate must name the selected Runtime, have an `admitted` or
`running` state, and have been created at or after the entry call began. The
harness requires exactly one candidate, ignores older rows, and refuses an
ambiguous result. It records each lookup in `08-authority-attempts.jsonl` and
the final status and elapsed time in `08-authority-wait.json`. The defaults are
30 attempts within 120 seconds, waiting 2 seconds between empty results; local
runs may override them with `AUTHORITY_WAIT_MAX_ATTEMPTS`,
`AUTHORITY_WAIT_TIMEOUT_SECONDS`, and `AUTHORITY_WAIT_RETRY_SECONDS`.

Review the local evidence after the run, then remove it when it is no longer
needed. Never add evidence to a commit, pull request, issue, or comment.

If a phase fails, the helper uses the still-present Terraform states to find
the run's CloudWatch log groups before teardown. It also looks up the kit
Runtime log group under that Runtime's narrow name prefix. Events since the run
started are saved as numbered `failure-log-*.json` files with a local manifest
and the contributing stream names. To allow for log delivery lag, unresolved
groups are retried for about 60 seconds before reverse-order teardown begins.
Collection is best effort: lookup or read errors are recorded locally. Only the
services' own redacted log output is read; the helper does not print environment
values, configuration, credentials, or secret files.

## Order and teardown

The install order is API → plain kit → discovery backend → full backend →
direct Runtime readiness → Runtime closure → direct-access refusal. Grant
admission and the governed invocation follow. Teardown always runs, including
after a failed phase, in dependency order: closure → backend → kit → API.
Removing the closure first restores the kit-owned Runtime
definition before the entry role disappears.

The backend's DNS Firewall rule group association keeps mutation protection on
for the whole run, and Route 53 Resolver refuses to disassociate a protected
association. Just before the backend destroy, the helper reads the association
ID from the backend state, turns mutation protection off, and waits up to two
minutes for the association to report `COMPLETE`. If any part of that fails, it
still runs the destroys and fails the run.

Before teardown the helper records the managed AWS resources in this run's
Terraform states, including their addresses, types, ARNs, identifiers, and
tags, in `11-created-resources.json`. After teardown it asks the Resource
Groups Tagging API about each recorded regional ARN directly and saves any hits
to `11-leftover-resources.json`. This keeps the evidence bound to this run even
when another deployment uses the same tags. Per-resource lookup errors are
recorded beside the result.

VPC endpoints are checked directly instead of through the tagging API. An
endpoint already in `deleting` state is rechecked for up to two minutes; a later
not-found response means deletion completed, while an endpoint still present at
the deadline is reported as a leftover. Attempts are recorded in
`11-vpc-endpoint-sweep.jsonl`. Local runs can shorten the bounded wait with
`LEFTOVER_SETTLE_TIMEOUT_SECONDS` and `LEFTOVER_SETTLE_RETRY_SECONDS`.

KMS keys scheduled for deletion are described separately in
`11-kms-key-deletions.json`, including the key state and deletion date reported
by KMS. Global resources such as CloudFront distributions and IAM roles are
outside the regional tagging query and are listed in
`11-global-resources.json` for a separate check. The sweep only reads and
lists. It never deletes anything or changes the run result, because a service
can continue reporting a recently deleted resource for a short time. Resources
that the tagging API does not return, including untagged resources, do not
appear in the leftover result.

## AWS resource inventory

The API root declares these resources. The subnet, Elastic IP, NAT gateway,
route, route table, and associations exist only when the API tfvars opt into
managed egress. RDS also creates its managed database credential secret. The
database is either `aws_db_instance.api` (the node-postgres driver) or
`aws_rds_cluster.api` with `aws_rds_cluster_instance.api` (the Data API driver),
as the API tfvars select.

- `aws_cloudwatch_log_group.api`, `aws_cloudwatch_log_group.private_enrollment`
- `aws_db_instance.api`, `aws_rds_cluster.api`, `aws_rds_cluster_instance.api`, `aws_db_subnet_group.api`
- `aws_eip.api`, `aws_nat_gateway.api`, `aws_subnet.api_private`
- `aws_route.api_nat`, `aws_route_table.api_private`, `aws_route_table_association.api_private`
- `aws_security_group.database`, `aws_security_group.lambda`
- `aws_vpc_security_group_egress_rule.lambda_database`, `aws_vpc_security_group_egress_rule.lambda_https`, `aws_vpc_security_group_ingress_rule.database_lambda`
- `aws_iam_role.api`, `aws_iam_role.private_enrollment`, `aws_iam_role_policy.api`, `aws_iam_role_policy.private_enrollment`
- `aws_lambda_function.api`, `aws_lambda_function.private_enrollment`, `aws_lambda_function_url.api`
- `aws_lambda_permission.function_url`, `aws_lambda_permission.function_url_invoke`

The kit composition creates the following resources. Gateway resources are
present only when the kit tfvars configure a tool Gateway; when present, that
plain Gateway is part of the discovery evidence. The repeating probe uses the
full backend's governed tool Gateway.

- `aws_bedrockagentcore_agent_runtime.agent`, `aws_bedrockagentcore_agent_runtime_endpoint.agent`
- `aws_bedrockagentcore_gateway.agent`, `aws_bedrockagentcore_gateway_target.mcp_server`
- `aws_iam_role.runtime`, `aws_iam_role.gateway`
- `aws_iam_role_policy.runtime`, `aws_iam_role_policy.gateway_interceptor`
- `aws_bedrockagentcore_resource_policy.runtime` from the separate closure module

The kit module can declare `aws_vpc_endpoint.registry_interface` and
`aws_vpc_endpoint.registry_s3`, but this proof selects the existing registry
path, so those resources are absent from the run state.

The backend root declares the following resources. The discovery-only apply
uses only its discovery subset; the same state expands to the full profile.
The install-owned Runtime resources remain absent because this proof governs
the kit Runtime: `aws_bedrockagentcore_agent_runtime.agent`,
`aws_bedrockagentcore_resource_policy.runtime`, and
`aws_bedrockagentcore_gateway_target.entry`. The private-network resources
listed last remain absent unless the full tfvars explicitly select that
optional boundary.

- `aws_cloudwatch_log_group.interceptor`, `aws_cloudwatch_log_group.governor`, `aws_cloudwatch_log_group.governor_renewal`, `aws_cloudwatch_log_group.connection_provisioner`, `aws_cloudwatch_log_group.tool_target`
- `aws_dynamodb_table.authority`, `aws_lambda_function.interceptor`, `aws_lambda_alias.interceptor`
- `aws_lambda_function.governor`, `aws_lambda_function.governor_renewal`, `aws_lambda_invocation.initial_grant_sync`, `aws_lambda_invocation.governor_registration` (discovery-only: registers once during apply)
- `aws_cloudwatch_event_rule.governor_renewal`, `aws_cloudwatch_event_target.governor_renewal`, `aws_lambda_permission.governor_renewal`
- `aws_lambda_function.tool_target`, `aws_bedrockagentcore_gateway.tools`, `aws_bedrockagentcore_gateway_target.tools`
- `aws_iam_role.execution`, `aws_iam_role_policy.execution`, `aws_iam_role.interceptor_updater`, `aws_iam_role_policy.interceptor_updater`, `aws_iam_role_policy.governor_runtime`
- `aws_secretsmanager_secret_policy.governor_credential_enrollment`, only when the tfvars name a hosted enrollment role
- `aws_kms_key.connection`, the backend's key for connection values; its public half is published with each heartbeat. Its key policy leaves administration to the account's IAM policies and denies decryption to every principal except the connection provisioner's role, an administrator included. To replace the key (it has no automatic rotation), taint or replace it and apply: the next heartbeat publishes the new public half, and a value encrypted to the old key is refused with a reason asking for it to be entered again. To delete it, destroy the install or schedule the key's deletion; both need only the usual key administration permissions (`kms:ScheduleKeyDeletion`, `kms:PutKeyPolicy`, `kms:DescribeKey`, `kms:GetKeyPolicy`, `kms:GetPublicKey`, tagging), none of which the policy denies
- `aws_lambda_function.connection_provisioner`, the only function that may decrypt with that key. It runs under its own role (`aws_iam_role.execution["connection_provisioner"]`), is given neither the control plane's address nor the Governor's credential, and is invoked only by renewal among this install's roles. The key policy names the provisioner's role, not the function: an account principal that may change this function's code or configuration (`lambda:UpdateFunctionCode`, `lambda:UpdateFunctionConfiguration`), invoke it (`lambda:InvokeFunction`), or pass its role to another function (`iam:PassRole`) can get a value decrypted, so keep those permissions to the people who administer the install. It sets a connection up from a fixed recipe (see `backends/agentcore/src/connection_recipe.rs`): an OAuth2 credential provider named `<name_prefix>-connection-…`, which keeps the app's client secret itself (AgentCore-managed: AgentCore creates and deletes that secret as the caller, under `bedrock-agentcore-identity!default/oauth2/`), and a target named `connection-…` on the install's tool gateway, each named from the connection's ID. Its role may create those and cannot delete them or read a secret back; removing a connection's resources is an operator step for now (delete the gateway target and the credential provider with those names)
- `aws_bedrockagentcore_workload_identity.connection_authorization`, only when delegated connection authorization is configured; it allows the install's exact configured HTTPS return URL
- Only with `connection_provisioner_network` (off by default): `aws_security_group.connection_provisioner` and `aws_security_group.connection_provisioner_endpoints`, their rules (`aws_vpc_security_group_egress_rule.connection_provisioner_to_endpoints`, `aws_vpc_security_group_egress_rule.connection_provisioner_to_existing_endpoint`, `aws_vpc_security_group_ingress_rule.connection_provisioner_endpoints`, `aws_vpc_security_group_ingress_rule.connection_provisioner_existing_endpoint`) and the interface endpoints `aws_vpc_endpoint.connection_provisioner` for KMS, the AgentCore control API and Secrets Manager. See "Restricting the connection provisioner's network" below
- `aws_kms_key.run_token`, `aws_s3_bucket.run_token_issuer`, `aws_s3_bucket_public_access_block.run_token_issuer`, `aws_s3_bucket_policy.run_token_issuer`
- `aws_cloudfront_origin_access_control.run_token_issuer`, `aws_cloudfront_distribution.run_token_issuer`
- `aws_s3_object.run_token_discovery`, `aws_s3_object.run_token_jwks`
- `aws_dynamodb_table.grants`, `aws_cloudwatch_log_group.admission`, `aws_cloudwatch_log_group.cancel`
- `aws_lambda_function.admission`, `aws_lambda_alias.admission`, `aws_lambda_function.cancel`, `aws_lambda_function_url.cancel`
- `aws_bedrockagentcore_gateway.entry`, `aws_bedrockagentcore_gateway_target.governed`
- `aws_iam_role_policy.entry_gateway_runtime`, `aws_iam_role_policy.cancel_runtime`, `aws_iam_role_policy.governor_renewal_entry_gateway`, `aws_iam_role_policy.governor_renewal_cancel`
- `aws_route53_resolver_firewall_domain_list.runtime_allowed`, `aws_route53_resolver_firewall_domain_list.runtime_blocked`
- `aws_route53_resolver_firewall_rule_group.runtime`, `aws_route53_resolver_firewall_rule.runtime_allowed`, `aws_route53_resolver_firewall_rule.runtime_blocked`, `aws_route53_resolver_firewall_rule_group_association.runtime`
- `aws_iam_role_policy.runtime_network_boundary`
- `aws_wafv2_ip_set.entry`, `aws_wafv2_web_acl.entry`, `aws_wafv2_web_acl_association.entry`

The backend module can declare `aws_vpc_endpoint.runtime_interface` for its
AgentCore Gateway path, but the proof selects the existing path, so that
resource is absent from the run state.

## Restricting the connection provisioner's network

The connection provisioner is the one function that opens a submitted connection value. By default it runs on
Lambda's own network, like the module's other functions, and can reach the internet. To take that away, give
the module subnets that have no route out:

```hcl
connection_provisioner_network = {
  subnet_ids = ["subnet-...", "subnet-..."]
}
```

What an apply then does to an existing install:

- **Adds** a security group for the function with one rule (HTTPS to its endpoints, no address range), a
  security group for the endpoints (HTTPS from the function only), and three interface endpoints with private
  DNS in those subnets: KMS, the AgentCore control API and Secrets Manager. Each endpoint's policy admits only
  requests made as the provisioner's own role, so credentials brought in from elsewhere cannot use it.
- **Updates in place** the function (it is attached to the subnets) and its role's policy (the six
  network-interface actions Lambda needs to attach a function to a VPC, which AWS defines on every resource).
- **Replaces or deletes nothing.** The function, its role, the connection key and the log group keep their
  identity.
- **Changes name resolution for the whole VPC, not only for the provisioner.** An interface endpoint with
  private DNS makes the service's usual name (`kms.<region>.amazonaws.com`,
  `secretsmanager.<region>.amazonaws.com`, `bedrock-agentcore-control.<region>.amazonaws.com`) resolve to the
  endpoint for every workload in that VPC. These endpoints admit only the provisioner's security group and
  role. So anything else in the same VPC that calls KMS, Secrets Manager or the AgentCore control API will
  stop reaching them once this is applied. Before turning the option on, either use a VPC in which nothing
  else needs those three services, or, where the VPC already has endpoints for them, name those with
  `existing_endpoints` so no new endpoint is created.

Inputs for a VPC that already has some of this:

- `existing_endpoints = { kms = "sg-..." }`: for a service the VPC already has an interface endpoint for (with
  private DNS), name that endpoint's security group. The module creates no second endpoint and only admits the
  function there. That endpoint's policy stays its owner's; if it is open, so is that path.
- `security_group_ids = ["sg-..."]`: attach your own groups to the function instead of the module's. Their
  rules are then yours to keep closed.

After the apply, wait about five minutes before the first use: a new endpoint's private DNS name takes that
long to resolve everywhere. Then invoke the function once with a request for a system it has no recipe for and
read its one log line (`connection=... outcome=failed reason="This backend cannot set up connections to this
system."`): that shows it starts in the subnets and that its log reaches CloudWatch.

To make this a requirement, set `require_restricted_provisioner_network = true`: a plan without
`connection_provisioner_network` then fails with a message saying what to set.

Turning it off again (remove the input and apply) detaches the function in place and deletes only what the
option added.

What it does and does not close:

- The function has no route to the internet and no address it may connect to except its endpoints.
- **Name resolution stays.** A subnet without a route still resolves public names through the VPC's resolver,
  and names can carry a little data out slowly. The DNS firewall this module sets up with `private_network`
  closes that when it guards the same VPC; the module then puts the three service names on its allow list.
  That list is shared by every workload the firewall covers, so they can resolve those names too; the names
  resolve to the endpoints, which admit only the provisioner, so nothing else opens. Without a DNS firewall
  on the VPC, name resolution is not closed.
- The module's `connection_provisioner` output says what the module knows, for reporting: `network` is `open`
  (Lambda's own network), `endpoints-only` (the module's security group is attached: connections to the
  provisioner's endpoints and nothing else, whatever the subnets' routes are) or `operator-managed` (your own
  security groups are attached and the module restricts nothing); `dns_firewall` is whether this module's DNS
  firewall guards the provisioner's VPC. The module does not read the subnets' route tables.
- The function's own log lines are sent by Lambda, not through the function's network, so there is no logs
  endpoint here. This follows from how Lambda logging works and is confirmed by the log line above; if a
  function in your VPC does not log, add `logs = "sg-..."` to `existing_endpoints` or create a logs endpoint.
