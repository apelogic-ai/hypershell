#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  cat <<'EOF'
Usage: deploy/agentcore/scripts/probe-elicitation-gateway.sh [--run]

DRY RUN by default. The live probe creates these temporary resources:
- two Lambda functions and execution roles
- two CloudWatch log groups
- one Gateway with REQUEST and RESPONSE interception
- one MCP server target backed by a guarded Function URL

The probe calls an ordinary tool, an elicitation tool, and a request-refused
tool, reports only safe response shapes, and then deletes every resource.
Pass --run only after the account owner approves the temporary resources.
EOF
}

if [[ $# -gt 1 || (${1:-} != "" && ${1:-} != "--run") ]]; then
  usage >&2
  exit 2
fi
if [[ ${1:-} != "--run" ]]; then
  usage
  exit 0
fi

for command in aws curl jq python3; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "Missing required command: $command" >&2
    exit 2
  fi
done
if [[ -z ${AWS_REGION:-} ]]; then
  echo "AWS_REGION is required." >&2
  exit 2
fi

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
asset_dir="$root/deploy/agentcore/probes/elicitation"
work=$(mktemp -d "${TMPDIR:-/tmp}/elicitation-gateway-probe.XXXXXX")
suffix=$(python3 -c 'import os, secrets; print(f"{os.getpid()}-{secrets.token_hex(4)}")')
prefix="elicitation-probe-$suffix"
target_name="$prefix-target"
interceptor_name="$prefix-interceptor"
target_role="$target_name"
interceptor_role="$interceptor_name"
gateway_role="$prefix-gateway"
target_log_group="/aws/lambda/$target_name"
interceptor_log_group="/aws/lambda/$interceptor_name"
private_path=$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')
partition=${AWS_PARTITION:-aws}

gateway_id=""
gateway_url=""
target_id=""
interceptor_alias_arn=""
gateway_create_started=false
target_create_started=false
target_function_created=false
interceptor_function_created=false
target_role_created=false
interceptor_role_created=false
gateway_role_created=false
target_policy_created=false
interceptor_policy_created=false
gateway_policy_created=false
target_log_created=false
interceptor_log_created=false
leftovers=()
current_step="prepare probe"
failure_marker="$work/failure-reported"

report_failure() {
  printf 'FAIL step=%s aws_error=%s\n' "$1" "$2" >&2
  : >"$failure_marker"
}

fail_probe() {
  if [[ ! -e $failure_marker ]]; then
    report_failure "$1" "$2"
  fi
  exit 1
}

unhandled_failure() {
  local status=$?
  if [[ ! -e $failure_marker ]]; then
    report_failure "$current_step" "NotApplicable"
  fi
  exit "$status"
}

aws_error_code() {
  local error_file=$1 error_code
  error_code=$(sed -n 's/.*An error occurred (\([^)]\{1,128\}\)).*/\1/p' "$error_file" | head -n 1)
  printf '%s\n' "${error_code:-AwsCliError}"
}

aws_json() {
  local error_file="$work/aws-error"
  if ! aws "$@" --region "$AWS_REGION" --output json 2>"$error_file"; then
    report_failure "$1 $2" "$(aws_error_code "$error_file")"
    return 1
  fi
}

identifier() {
  jq -r "$1 | if type == \"string\" and length > 0 and . != \"null\" then . else empty end"
}

remember_leftover() {
  leftovers+=("$1 $2")
}

discover_gateway() {
  local found
  found=$(aws_json bedrock-agentcore-control list-gateways 2>/dev/null || true)
  jq -r --arg name "$prefix" '.items[]? | select(.name == $name) | .gatewayId | select(type == "string" and length > 0 and . != "null")' <<<"$found" | head -n 1
}

discover_target() {
  local found
  [[ -n $gateway_id ]] || return 0
  found=$(aws_json bedrock-agentcore-control list-gateway-targets --gateway-identifier "$gateway_id" 2>/dev/null || true)
  jq -r --arg name "$target_name" '.items[]? | select(.name == $name) | .targetId | select(type == "string" and length > 0 and . != "null")' <<<"$found" | head -n 1
}

wait_for_target_deletion() {
  local error_file="$work/aws-target-delete-error" response_file="$work/aws-target-delete.json" error_code
  for _ in {1..30}; do
    if aws bedrock-agentcore-control get-gateway-target \
      --gateway-identifier "$gateway_id" --target-id "$target_id" \
      --region "$AWS_REGION" --output json >"$response_file" 2>"$error_file"; then
      sleep 2
      continue
    fi
    error_code=$(aws_error_code "$error_file")
    if [[ $error_code == ResourceNotFoundException || $error_code == ValidationException ]]; then
      return 0
    fi
    report_failure "bedrock-agentcore-control get-gateway-target" "$error_code"
    return 1
  done
  report_failure "wait for Gateway target deletion" "Timeout"
  return 1
}

cleanup() {
  local original_status=$?
  local target_gone=true
  trap - EXIT INT TERM
  set +e

  if [[ -z $gateway_id && $gateway_create_started == true ]]; then
    gateway_id=$(discover_gateway)
  fi
  [[ $gateway_id == "null" ]] && gateway_id=""
  if [[ -z $target_id && $target_create_started == true ]]; then
    target_id=$(discover_target)
  fi
  [[ $target_id == "null" ]] && target_id=""
  if [[ -n $target_id && -n $gateway_id ]]; then
    target_gone=false
    if ! aws_json bedrock-agentcore-control delete-gateway-target \
      --gateway-identifier "$gateway_id" --target-id "$target_id" >/dev/null; then
      remember_leftover target "$target_id"
    elif wait_for_target_deletion; then
      target_gone=true
    else
      remember_leftover target "$target_id"
    fi
  fi
  if [[ -n $gateway_id ]]; then
    if ! $target_gone; then
      remember_leftover gateway "$gateway_id"
    elif ! aws_json bedrock-agentcore-control delete-gateway \
      --gateway-identifier "$gateway_id" >/dev/null; then
      remember_leftover gateway "$gateway_id"
    fi
  fi
  if $gateway_policy_created; then
    aws_json iam delete-role-policy --role-name "$gateway_role" --policy-name invoke-interceptor >/dev/null || remember_leftover role-policy "$gateway_role"
  fi
  if $interceptor_function_created; then
    aws_json lambda delete-function --function-name "$interceptor_name" >/dev/null || remember_leftover function "$interceptor_name"
  fi
  if $target_function_created; then
    aws_json lambda delete-function --function-name "$target_name" >/dev/null || remember_leftover function "$target_name"
  fi
  if $interceptor_log_created; then
    aws_json logs delete-log-group --log-group-name "$interceptor_log_group" >/dev/null || remember_leftover log-group "$interceptor_log_group"
  fi
  if $target_log_created; then
    aws_json logs delete-log-group --log-group-name "$target_log_group" >/dev/null || remember_leftover log-group "$target_log_group"
  fi
  if $interceptor_policy_created; then
    aws_json iam delete-role-policy --role-name "$interceptor_role" --policy-name write-logs >/dev/null || remember_leftover role-policy "$interceptor_role"
  fi
  if $target_policy_created; then
    aws_json iam delete-role-policy --role-name "$target_role" --policy-name write-logs >/dev/null || remember_leftover role-policy "$target_role"
  fi
  if $gateway_role_created; then
    aws_json iam delete-role --role-name "$gateway_role" >/dev/null || remember_leftover role "$gateway_role"
  fi
  if $interceptor_role_created; then
    aws_json iam delete-role --role-name "$interceptor_role" >/dev/null || remember_leftover role "$interceptor_role"
  fi
  if $target_role_created; then
    aws_json iam delete-role --role-name "$target_role" >/dev/null || remember_leftover role "$target_role"
  fi

  if ((${#leftovers[@]} == 0)); then
    echo "LEFTOVER none"
  else
    for leftover in "${leftovers[@]}"; do
      echo "LEFTOVER $leftover"
    done
  fi
  rm -rf "$work"
  if ((${#leftovers[@]} > 0)); then
    exit 1
  fi
  exit "$original_status"
}

trap cleanup EXIT
trap unhandled_failure ERR
trap 'exit 130' INT TERM

current_step="identify AWS account"
account_id=$(aws_json sts get-caller-identity | jq -er '.Account') || fail_probe "parse caller identity" "InvalidResponse"

cat >"$work/lambda-trust.json" <<'EOF'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}
EOF
cat >"$work/gateway-trust.json" <<'EOF'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"bedrock-agentcore.amazonaws.com"},"Action":"sts:AssumeRole"}]}
EOF

current_step="create temporary roles"
aws_json iam create-role --role-name "$target_role" \
  --assume-role-policy-document "file://$work/lambda-trust.json" >"$work/target-role.json"
target_role_created=true
target_role_arn=$(jq -er '.Role.Arn' "$work/target-role.json") || fail_probe "parse target role response" "InvalidResponse"
aws_json iam create-role --role-name "$interceptor_role" \
  --assume-role-policy-document "file://$work/lambda-trust.json" >"$work/interceptor-role.json"
interceptor_role_created=true
interceptor_role_arn=$(jq -er '.Role.Arn' "$work/interceptor-role.json") || fail_probe "parse interceptor role response" "InvalidResponse"
aws_json iam create-role --role-name "$gateway_role" \
  --assume-role-policy-document "file://$work/gateway-trust.json" >"$work/gateway-role.json"
gateway_role_created=true
gateway_role_arn=$(jq -er '.Role.Arn' "$work/gateway-role.json") || fail_probe "parse gateway role response" "InvalidResponse"

cat >"$work/target-logs.json" <<EOF
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["logs:CreateLogStream","logs:PutLogEvents"],"Resource":"arn:$partition:logs:$AWS_REGION:$account_id:log-group:$target_log_group:*"}]}
EOF
cat >"$work/interceptor-logs.json" <<EOF
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["logs:CreateLogStream","logs:PutLogEvents"],"Resource":"arn:$partition:logs:$AWS_REGION:$account_id:log-group:$interceptor_log_group:*"}]}
EOF
aws_json iam put-role-policy --role-name "$target_role" --policy-name write-logs --policy-document "file://$work/target-logs.json" >/dev/null
target_policy_created=true
aws_json iam put-role-policy --role-name "$interceptor_role" --policy-name write-logs --policy-document "file://$work/interceptor-logs.json" >/dev/null
interceptor_policy_created=true
aws_json logs create-log-group --log-group-name "$target_log_group" >/dev/null
target_log_created=true
aws_json logs create-log-group --log-group-name "$interceptor_log_group" >/dev/null
interceptor_log_created=true

(
  cd "$asset_dir"
  python3 -m zipfile -c "$work/target.zip" target.py
  python3 -m zipfile -c "$work/interceptor.zip" interceptor.py
)
sleep 10

current_step="create temporary functions"
aws_json lambda create-function \
  --function-name "$target_name" --runtime python3.13 --handler target.handler \
  --role "$target_role_arn" --zip-file "fileb://$work/target.zip" \
  --environment "Variables={PROBE_PATH=$private_path}" >"$work/target-function.json"
target_function_created=true
jq -e '.FunctionArn' "$work/target-function.json" >/dev/null || fail_probe "parse target function response" "InvalidResponse"
aws_json lambda create-function \
  --function-name "$interceptor_name" --runtime python3.13 --handler interceptor.handler \
  --role "$interceptor_role_arn" --zip-file "fileb://$work/interceptor.zip" >"$work/interceptor-function.json"
interceptor_function_created=true
jq -e '.FunctionArn' "$work/interceptor-function.json" >/dev/null || fail_probe "parse interceptor function response" "InvalidResponse"

aws_json lambda wait function-active-v2 --function-name "$target_name" >/dev/null
aws_json lambda wait function-active-v2 --function-name "$interceptor_name" >/dev/null
version=$(aws_json lambda publish-version --function-name "$interceptor_name" | jq -er '.Version') || fail_probe "parse published function version" "InvalidResponse"
interceptor_alias_arn=$(aws_json lambda create-alias --function-name "$interceptor_name" \
  --name live --function-version "$version" | jq -er '.AliasArn') || fail_probe "parse interceptor alias response" "InvalidResponse"

target_url=$(aws_json lambda create-function-url-config --function-name "$target_name" \
  --auth-type NONE | jq -er '.FunctionUrl') || fail_probe "parse function URL response" "InvalidResponse"
aws_json lambda add-permission --function-name "$target_name" --statement-id function-url \
  --action lambda:InvokeFunctionUrl --principal '*' --function-url-auth-type NONE >/dev/null
aws_json lambda add-permission --function-name "$target_name" --statement-id function-url-invoke \
  --action lambda:InvokeFunction --principal '*' --invoked-via-function-url >/dev/null

cat >"$work/gateway-policy.json" <<EOF
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"lambda:InvokeFunction","Resource":"$interceptor_alias_arn"}]}
EOF
aws_json iam put-role-policy --role-name "$gateway_role" --policy-name invoke-interceptor \
  --policy-document "file://$work/gateway-policy.json" >/dev/null
gateway_policy_created=true
sleep 10

jq -n \
  --arg name "$prefix" \
  --arg role "$gateway_role_arn" \
  --arg interceptor "$interceptor_alias_arn" \
  '{name:$name,description:"Temporary elicitation response probe",roleArn:$role,protocolType:"MCP",authorizerType:"NONE",interceptorConfigurations:[{interceptor:{lambda:{arn:$interceptor}},interceptionPoints:["REQUEST","RESPONSE"],inputConfiguration:{passRequestHeaders:false}}]}' \
  >"$work/gateway-input.json"
current_step="create temporary Gateway"
gateway_create_started=true
gateway_result=$(aws_json bedrock-agentcore-control create-gateway --cli-input-json "file://$work/gateway-input.json")
gateway_id=$(identifier '.gatewayId' <<<"$gateway_result")
if [[ -z $gateway_id ]]; then
  gateway_id=$(discover_gateway)
fi
[[ -n $gateway_id ]] || fail_probe "parse create-gateway response" "InvalidResponse"
gateway_url=$(jq -r '.gatewayUrl | select(type == "string" and length > 0)' <<<"$gateway_result")
[[ -n $gateway_url ]] || fail_probe "parse create-gateway URL" "InvalidResponse"

for _ in {1..30}; do
  status=$(aws_json bedrock-agentcore-control get-gateway --gateway-identifier "$gateway_id" | jq -r '.status // ""')
  [[ $status == READY ]] && break
  [[ $status == FAILED ]] && fail_probe "wait for Gateway" "GatewayFailed"
  sleep 2
done
[[ $status == READY ]] || fail_probe "wait for Gateway" "Timeout"

jq -n \
  --arg gateway "$gateway_id" \
  --arg name "$target_name" \
  --arg endpoint "${target_url}${private_path}" \
  '{gatewayIdentifier:$gateway,name:$name,description:"Temporary elicitation MCP target",targetConfiguration:{mcp:{mcpServer:{endpoint:$endpoint}}}}' \
  >"$work/target-input.json"
target_create_started=true
current_step="create temporary Gateway target"
target_result=$(aws_json bedrock-agentcore-control create-gateway-target --cli-input-json "file://$work/target-input.json")
target_id=$(identifier '.targetId' <<<"$target_result")
if [[ -z $target_id ]]; then
  target_id=$(discover_target)
fi
[[ -n $target_id ]] || fail_probe "parse create-gateway-target response" "InvalidResponse"
for _ in {1..30}; do
  status=$(aws_json bedrock-agentcore-control get-gateway-target \
    --gateway-identifier "$gateway_id" --target-id "$target_id" | jq -r '.status // ""')
  [[ $status == READY ]] && break
  [[ $status == FAILED ]] && fail_probe "wait for Gateway target" "TargetFailed"
  sleep 2
done
[[ $status == READY ]] || fail_probe "wait for Gateway target" "Timeout"

started_at_ms=$(($(date +%s) * 1000))
current_step="call probe tools"
session_id=""
protocol_version=""

request_gateway() {
  local request=$1 output=$2 headers=$3 status_code
  local curl_args=(
    --silent --request POST
    --header 'content-type: application/json'
    --header 'accept: application/json, text/event-stream'
    --data "$request"
    --dump-header "$headers"
    --output "$output"
    --write-out '%{http_code}'
  )
  if [[ -n $session_id ]]; then
    curl_args+=(--header "mcp-session-id: $session_id")
  fi
  if [[ -n $protocol_version ]]; then
    curl_args+=(--header "mcp-protocol-version: $protocol_version")
  fi
  status_code=$(curl "${curl_args[@]}" "$gateway_url")
  printf '%s\n' "$status_code" >"$output.status"
}

response_header() {
  local headers=$1 name=$2
  awk -F ':' -v wanted="$name" '
    tolower($1) == tolower(wanted) {
      sub(/^[^:]*:[[:space:]]*/, "")
      sub(/\r$/, "")
      value=$0
    }
    END { print value }
  ' "$headers"
}

response_content_type() {
  local value
  value=$(response_header "$1" content-type)
  value=${value%%;*}
  value=$(printf '%s' "$value" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')
  if [[ $value =~ ^[a-z0-9.+-]+/[a-z0-9.+-]+$ ]]; then
    printf '%s\n' "$value"
  else
    printf '%s\n' "missing-or-invalid"
  fi
}

normalize_response() {
  local source=$1 headers=$2 normalized=$3 content_type
  content_type=$(response_content_type "$headers")
  case "$content_type" in
    application/json)
      jq -e . "$source" >"$normalized" 2>/dev/null
      ;;
    text/event-stream)
      sed -n 's/^data:[[:space:]]*\({.*}\)[[:space:]]*$/\1/p' "$source" | tail -n 1 >"$normalized"
      jq -e . "$normalized" >/dev/null 2>&1
      ;;
    *)
      return 1
      ;;
  esac
}

safe_http_shape() {
  local label=$1 source=$2 headers=$3 normalized=$4 status content_type top_keys
  status=$(tr -cd '0-9' <"$source.status")
  content_type=$(response_content_type "$headers")
  if [[ -s $normalized ]]; then
    top_keys=$(jq -c 'if type == "object" then keys | sort else [] end' "$normalized" 2>/dev/null || printf '[]')
  elif jq -e . "$source" >/dev/null 2>&1; then
    top_keys=$(jq -c 'if type == "object" then keys | sort else [] end' "$source")
  else
    top_keys='[]'
  fi
  printf 'SAFE_HTTP %s status=%s content_type=%s top_keys=%s\n' \
    "$label" "${status:-unknown}" "$content_type" "$top_keys" >&2
}

safe_response_shape() {
  jq -c '{
    jsonrpc: (to_entries | map({key: .key, type: (.value | type)}) | sort_by(.key)),
    result: (
      if (.result | type) == "object" then
        (.result | to_entries | map({key: .key, type: (.value | type)}) | sort_by(.key))
      else [{key: "result", type: (.result | type)}] end
    ),
    content: (
      if (.result.content | type) == "array" then
        [.result.content[] | if type == "object" then
          (to_entries | map({key: .key, type: (.value | type)}) | sort_by(.key))
        else [{key: "item", type: type}] end]
      else [[{key: "content", type: (.result.content | type)}]] end
    ),
    is_error: (if (.result.isError | type) == "boolean" then .result.isError else null end)
  }' "$1"
}

initialize_request=$(jq -cn '{
  jsonrpc: "2.0",
  id: 8701,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: {name: "elicitation-probe", version: "1"}
  }
}')
request_gateway "$initialize_request" "$work/initialize.json" "$work/initialize.headers"
initialize_status=$(<"$work/initialize.json.status")
if ! normalize_response "$work/initialize.json" "$work/initialize.headers" "$work/initialize-normalized.json" \
  || [[ $initialize_status != 200 ]] \
  || ! jq -e '.id == 8701 and (.result.protocolVersion | type == "string")' "$work/initialize-normalized.json" >/dev/null; then
  safe_http_shape initialize "$work/initialize.json" "$work/initialize.headers" "$work/initialize-normalized.json"
  fail_probe "initialize MCP session" "UnexpectedResponse"
fi
session_id=$(response_header "$work/initialize.headers" mcp-session-id)
protocol_version=$(jq -r '.result.protocolVersion' "$work/initialize-normalized.json")

initialized_request='{"jsonrpc":"2.0","method":"notifications/initialized"}'
request_gateway "$initialized_request" "$work/initialized.json" "$work/initialized.headers"
initialized_status=$(<"$work/initialized.json.status")
if [[ $initialized_status != 200 && $initialized_status != 202 ]]; then
  safe_http_shape initialized "$work/initialized.json" "$work/initialized.headers" "$work/initialized-normalized.json"
  fail_probe "send initialized notification" "HttpError"
fi

list_request='{"jsonrpc":"2.0","id":8702,"method":"tools/list","params":{}}'
request_gateway "$list_request" "$work/list.json" "$work/list.headers"
list_status=$(<"$work/list.json.status")
if ! normalize_response "$work/list.json" "$work/list.headers" "$work/list-normalized.json" \
  || [[ $list_status != 200 ]] \
  || ! jq -e --arg normal "${target_name}___normal" --arg consent "${target_name}___consent" --arg refused "${target_name}___refused" '
    [.result.tools[]?.name] as $names |
    ($names | index($normal)) != null and
    ($names | index($consent)) != null and
    ($names | index($refused)) != null
  ' "$work/list-normalized.json" >/dev/null; then
  safe_http_shape tools-list "$work/list.json" "$work/list.headers" "$work/list-normalized.json"
  fail_probe "list MCP tools" "UnexpectedResponse"
fi

call_tool() {
  local request_id=$1 tool=$2 output=$3 request
  request=$(jq -cn --argjson id "$request_id" --arg name "${target_name}___${tool}" '{
    jsonrpc: "2.0", id: $id, method: "tools/call", params: {name: $name, arguments: {}}
  }')
  request_gateway "$request" "$output" "$work/$tool.headers"
}

call_tool 8801 normal "$work/normal.json"
call_tool 8802 consent "$work/consent.json"
call_tool 8803 refused "$work/refused.json"
for case in normal consent refused; do
  if ! normalize_response "$work/$case.json" "$work/$case.headers" "$work/$case-normalized.json"; then
    safe_http_shape "$case" "$work/$case.json" "$work/$case.headers" "$work/$case-normalized.json"
    fail_probe "parse $case response" "InvalidResponse"
  fi
  case_status=$(<"$work/$case.json.status")
  if [[ $case_status != 200 ]]; then
    safe_http_shape "$case" "$work/$case.json" "$work/$case.headers" "$work/$case-normalized.json"
    fail_probe "call $case tool" "HttpError"
  fi
done

if ! jq -e '.id == 8801 and .result.content == [{"type":"text","text":"ordinary-response"}]' "$work/normal-normalized.json" >/dev/null; then
  safe_http_shape ordinary "$work/normal.json" "$work/normal.headers" "$work/normal-normalized.json"
  printf 'SAFE_SHAPE ordinary %s\n' "$(safe_response_shape "$work/normal-normalized.json")" >&2
  fail_probe "validate ordinary response" "UnexpectedResponse"
fi
caller_has_jsonrpc_error=$(jq -r 'has("error")' "$work/consent-normalized.json")
caller_has_url=$(jq -r 'any(.. | strings; test("[A-Za-z][A-Za-z0-9+.-]*://"))' "$work/consent-normalized.json")
consent_conversion_ok=true
if ! jq -e '.id == 8802 and (has("error") | not) and .result.isError == true and (.result.content | type == "array")' "$work/consent-normalized.json" >/dev/null \
  || [[ $caller_has_jsonrpc_error != false || $caller_has_url != false ]]; then
  consent_conversion_ok=false
  safe_http_shape consent "$work/consent.json" "$work/consent.headers" "$work/consent-normalized.json"
  printf 'SAFE_SHAPE consent %s\n' "$(safe_response_shape "$work/consent-normalized.json")" >&2
fi
jq -e '.id == 8803 and .error == {"code":-32001,"message":"Refused by the request-side probe."}' "$work/refused-normalized.json" >/dev/null || {
  safe_http_shape refused "$work/refused.json" "$work/refused.headers" "$work/refused-normalized.json"
  fail_probe "validate request-side refusal" "UnexpectedResponse"
}

collect_probe_events() {
  local group=$1 output=$2 required=$3 settled=0
  for _ in {1..30}; do
    aws_json logs filter-log-events --log-group-name "$group" --start-time "$started_at_ms" \
      --filter-pattern '"PROBE"' >"$work/logs.json"
    jq -r '.events[]?.message | split("PROBE ")[1] // empty' "$work/logs.json" >"$output"
    if jq -s -e "$required" "$output" >/dev/null; then
      settled=$((settled + 1))
      ((settled >= 5)) && return 0
    else
      settled=0
    fi
    sleep 2
  done
  return 1
}

current_step="collect safe observations"
collect_probe_events "$interceptor_log_group" "$work/interceptor-events.jsonl" '
  any(.[]; .point == "RESPONSE" and .id == 8801 and .case == "normal") and
  any(.[]; .point == "REQUEST" and .id == 8802 and .case == "consent") and
  any(.[]; .point == "REQUEST" and .id == 8803 and .case == "refused")
' || true
collect_probe_events "$target_log_group" "$work/target-events.jsonl" '
  any(.[]; .id == 8801 and .case == "normal") and
  any(.[]; .id == 8802 and .case == "consent")
' || true

current_step="validate safe observations"
interceptor_saw_ordinary_response=$(jq -s -r 'any(.[]; .point == "RESPONSE" and .id == 8801 and .case == "normal" and .response_kind == "result")' "$work/interceptor-events.jsonl")
interceptor_saw_error_32042=$(jq -s -r 'any(.[]; .point == "RESPONSE" and .id == 8802 and .case == "consent" and .response_kind == "error" and .response_code == -32042)' "$work/interceptor-events.jsonl")
interceptor_saw_result=$(jq -s -r 'any(.[]; .point == "RESPONSE" and .id == 8802 and .case == "consent" and .response_kind == "result")' "$work/interceptor-events.jsonl")
interceptor_saw_result_is_error=$(jq -s -r 'any(.[]; .point == "RESPONSE" and .id == 8802 and .case == "consent" and .response_kind == "result" and .is_error == true)' "$work/interceptor-events.jsonl")
target_saw_normal=$(jq -s -r 'any(.[]; .id == 8801 and .case == "normal")' "$work/target-events.jsonl")
target_saw_consent=$(jq -s -r 'any(.[]; .id == 8802 and .case == "consent")' "$work/target-events.jsonl")
target_saw_refused=$(jq -s -r 'any(.[]; .case == "refused")' "$work/target-events.jsonl")
target_observations_ok=false
if [[ $target_saw_normal == true && $target_saw_consent == true && $target_saw_refused == false ]]; then
  target_observations_ok=true
fi
consent_observations_ok=false
if [[ $interceptor_saw_ordinary_response == true \
  && $interceptor_saw_error_32042 == false \
  && $interceptor_saw_result == true \
  && $interceptor_saw_result_is_error == true ]]; then
  consent_observations_ok=true
fi
if [[ $consent_conversion_ok != true || $consent_observations_ok != true ]]; then
  printf 'SAFE_CONSENT caller_has_jsonrpc_error=%s caller_has_url=%s interceptor_saw_ordinary_response=%s interceptor_saw_error_32042=%s interceptor_saw_result=%s interceptor_saw_result_is_error=%s\n' \
    "$caller_has_jsonrpc_error" "$caller_has_url" "$interceptor_saw_ordinary_response" "$interceptor_saw_error_32042" "$interceptor_saw_result" "$interceptor_saw_result_is_error" >&2
fi
if [[ $target_observations_ok != true ]]; then
  printf 'SAFE_TARGET normal=%s consent=%s refused=%s\n' \
    "$target_saw_normal" "$target_saw_consent" "$target_saw_refused" >&2
fi
jq -s -e 'any(.[]; .point == "RESPONSE" and .id == 8801 and .case == "normal" and .response_kind == "result" and .response_code == null and .has_url == false)' \
  "$work/interceptor-events.jsonl" >/dev/null || fail_probe "validate ordinary observation" "UnexpectedObservation"
jq -s -e 'any(.[]; .point == "REQUEST" and .id == 8803 and .case == "refused" and .refused == true)' \
  "$work/interceptor-events.jsonl" >/dev/null || fail_probe "validate refusal observation" "UnexpectedObservation"
[[ $consent_conversion_ok == true ]] || fail_probe "validate elicitation conversion" "UnexpectedResponse"
[[ $consent_observations_ok == true ]] || fail_probe "validate elicitation observation" "UnexpectedObservation"
[[ $target_observations_ok == true ]] || fail_probe "validate target observations" "UnexpectedObservation"

echo "PASS ordinary allowed tool response passed through unchanged"
echo "PASS AgentCore converted the consent error to isError and removed its URL before the caller"
echo "PASS request-side refusal remained refused with RESPONSE interception"
