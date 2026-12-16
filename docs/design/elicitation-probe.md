# Gateway elicitation probe

This probe records how an AgentCore Gateway invokes one Lambda interceptor at
both the `REQUEST` and `RESPONSE` points. It uses a temporary MCP server target
to exercise three calls:

- an ordinary result that must reach the caller unchanged;
- JSON-RPC error `-32042` with exactly one `elicitations[].url` value, which the
  Gateway is expected to convert to an `isError` result and strip its URL
  before response interception;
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

An approved live run on 2026-12-16 established these safe findings:

- MCP initialization, the initialized notification, and tool discovery
  succeeded. An ordinary tool result reached the caller unchanged, and the
  `RESPONSE` interceptor observed that ordinary result.
- The target returned JSON-RPC error `-32042` with one elicitation URL. The
  caller instead received HTTP 200 with a JSON-RPC result whose content held
  one text item and whose `isError` field was `true`. The elicitation URL was
  absent from the caller body.
- The `RESPONSE` interceptor received the consent call as that converted
  `isError` result, with no error `-32042` and no elicitation URL. AgentCore
  therefore transforms this target error before the configured response
  interception point.
- A request-side refusal still reached the caller as the fixed refusal and did
  not reach the target. Response interception was not required for that
  request-generated response.
- Cleanup reported `LEFTOVER none` and a separate inventory check found no
  probe resources.

The Gateway path should not add a consent-specific response filter for this
shape: neither the error code nor its URL reaches that interception point, and
matching every `isError` result would also capture unrelated tool failures.
Preserve the Gateway's result unchanged. If a later product flow needs consent,
probe a transport that actually delivers an elicitation to the caller before
adding its contract; do not infer a URL that AgentCore removed. Any downstream
response filter behind the same AgentCore Gateway is equally unable to match
the raw error code or URL.
