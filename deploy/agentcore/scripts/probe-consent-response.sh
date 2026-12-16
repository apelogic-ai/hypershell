#!/usr/bin/env bash
# Calls a configured test tool whose response contains a consent URL. Success proves the Gateway's RESPONSE
# interceptor saw that body and replaced it with the fixed safe error. The token and response body are never printed.
set -euo pipefail

fail() {
  printf 'Consent response probe: %s\n' "$1" >&2
  exit 1
}

gateway_url="${HYPERSHELL_GATEWAY_URL:-}"
run_token="${HYPERSHELL_RUN_TOKEN:-}"
tool_name="${HYPERSHELL_CONSENT_TOOL:-}"
[[ "$gateway_url" == https://* ]] || fail "HYPERSHELL_GATEWAY_URL must be an HTTPS URL."
[[ -n "$run_token" ]] || fail "HYPERSHELL_RUN_TOKEN is required."
[[ -n "$tool_name" ]] || fail "HYPERSHELL_CONSENT_TOOL is required."
command -v curl >/dev/null 2>&1 || fail "curl is required."
command -v jq >/dev/null 2>&1 || fail "jq is required."

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
body="$work/response"
request_id=7301
request="$(jq -cn --arg tool "$tool_name" --argjson id "$request_id" '{
  jsonrpc: "2.0", id: $id, method: "tools/call", params: { name: $tool, arguments: {} }
}')"

status="$(curl --silent --show-error --output "$body" --write-out '%{http_code}' \
  --request POST "$gateway_url" \
  --header "Authorization: Bearer $run_token" \
  --header 'Accept: application/json, text/event-stream' \
  --header 'Content-Type: application/json' \
  --data "$request")" || fail "the Gateway call failed."
[[ "$status" == 200 ]] || fail "the Gateway did not return HTTP 200."

if response="$(jq -c . "$body" 2>/dev/null)"; then
  :
else
  response="$(sed -n 's/^data:[[:space:]]*//p' "$body" | tail -n 1)"
  jq -e . >/dev/null 2>&1 <<<"$response" || fail "the Gateway response was not JSON."
fi

jq -e --argjson id "$request_id" '
  (keys | sort) == ["error", "id", "jsonrpc"] and
  .jsonrpc == "2.0" and .id == $id and
  (.error | keys | sort) == ["code", "message"] and
  .error.code == -32001 and
  .error.message == "Consent is required before this tool can run."
' >/dev/null 2>&1 <<<"$response" || fail "the RESPONSE interceptor did not return the fixed consent error."

printf 'PASS the RESPONSE interceptor replaced the consent URL with the fixed safe error.\n'
