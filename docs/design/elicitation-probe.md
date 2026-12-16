# Gateway elicitation probe

This probe records how an AgentCore Gateway invokes one Lambda interceptor at
both the `REQUEST` and `RESPONSE` points. It uses a temporary MCP server target
to exercise three calls:

- an ordinary result that must reach the caller unchanged;
- JSON-RPC error `-32042` with exactly one `elicitations[].url` value, which the
  response interceptor must see unchanged;
- a request-side refusal that must not reach the target and must remain refused
  after response interception.

The probe first completes the MCP `initialize` and `notifications/initialized`
handshake, retains any negotiated session and protocol-version headers, and
confirms all three tools through `tools/list`. It decodes each later response as
JSON or server-sent events according to its HTTP content type.

The interceptor logs only the interception point, numeric request ID, probe
case, response kind, response code, whether an elicitation URL is present, and
whether the request was refused. It never logs request arguments, a URL, a
response body, a credential, or an account or resource identifier. The target
logs only the numeric request ID and probe case.

## Safety

The script is a dry run unless it receives `--run`. The dry run makes no AWS
calls. A live run requires explicit approval from the AWS account owner because
it creates temporary resources.

A live run creates two Lambda functions, two Lambda execution roles, one
Gateway role, two CloudWatch log groups, one Gateway, and one MCP server target.
The target uses a public Function URL guarded by a random unprinted path. The
Function URL and every other resource are deleted at exit. `SIGINT` and
`SIGTERM` also run cleanup. If a delete fails, the script exits unsuccessfully
and prints each leftover resource type and identifier as `LEFTOVER` lines.

The caller needs temporary-resource permissions for IAM roles and inline
policies, Lambda functions and Function URLs, CloudWatch log groups, and
AgentCore Gateways and Gateway targets. The probe grants only log writes to the
Lambda roles and invocation of the interceptor alias to the Gateway role.

## Run

Review the dry run first:

```sh
deploy/agentcore/scripts/probe-elicitation-gateway.sh
```

After approval, select the intended AWS account by the normal non-interactive
AWS credential mechanism and set its region:

```sh
AWS_REGION=us-east-1 deploy/agentcore/scripts/probe-elicitation-gateway.sh --run
```

Success prints three `PASS` lines and `LEFTOVER none`. The script does not print
raw Gateway responses or CloudWatch events. Keep the three pass/fail findings
and the final leftover line as the recorded evidence; do not publish raw AWS
output. On a consent-shape mismatch it prints only result keys and value types,
the `isError` boolean when present, and booleans for URL presence and the
response-interceptor observation.

## Recorded finding

No live run has been recorded yet. Record the date, region, the three safe
pass/fail findings, and the final leftover line after an approved run. Do not
record account IDs, resource IDs, URLs, credentials, or raw response bodies.
