#!/usr/bin/env bash
set -euo pipefail
set +x

umask 077
command -v curl >/dev/null
command -v jq >/dev/null

: "${RUN_ADMISSION_REQUEST:?The Run admission request is required.}"
: "${FLOW_GRANT:?The FlowGrant is required.}"
: "${API_URL:?The API URL repository variable is required.}"
: "${API_OIDC_AUDIENCE:?The API audience repository variable is required.}"
: "${ACTIONS_ID_TOKEN_REQUEST_URL:?GitHub OIDC is unavailable.}"
printf '::add-mask::%s\n' "${ACTIONS_ID_TOKEN_REQUEST_TOKEN-}"
: "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:?GitHub OIDC is unavailable.}"
: "${GITHUB_RUN_ID:?The workflow run identity is unavailable.}"
: "${GITHUB_RUN_ATTEMPT:?The workflow run attempt is unavailable.}"
: "${AWS_REGION:?The deployment region is required.}"
: "${GOVERNOR_FUNCTION:?The Governor function is required.}"
: "${CURRENT_STEP:?The current step is required.}"
: "${STEP_NAME:?The step name is required.}"
: "${POLICY_SNAPSHOT_ID:?The policy snapshot is required.}"
: "${ALLOWED_TOOL:?The allowed tool is required.}"
: "${REFUSED_TOOL:?The refused tool is required.}"

temporary_root="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
exit_dir="$(mktemp -d "${temporary_root%/}/hypershell-exit.XXXXXX")"
cleanup() {
  if [[ -n "${exit_dir:-}" && "${exit_dir}" == "${temporary_root%/}/"* ]]; then
    rm -f \
      "${exit_dir}/run-request.json" \
      "${exit_dir}/flow-grant.json" \
      "${exit_dir}/api-oidc-response.json" \
      "${exit_dir}/run-response.json" \
      "${exit_dir}/run-token"
    rmdir "${exit_dir}" 2>/dev/null || true
  fi
}
trap cleanup EXIT

run_request_file="${exit_dir}/run-request.json"
flow_grant_file="${exit_dir}/flow-grant.json"
oidc_response_file="${exit_dir}/api-oidc-response.json"
run_response_file="${exit_dir}/run-response.json"
run_token_file="${exit_dir}/run-token"
printf '%s' "${RUN_ADMISSION_REQUEST}" >"${run_request_file}"
printf '%s' "${FLOW_GRANT}" >"${flow_grant_file}"

encoded_audience="$(jq -rn --arg value "${API_OIDC_AUDIENCE}" '$value | @uri')"
curl --fail-with-body --silent --show-error \
  --header "Authorization: Bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}" \
  --output "${oidc_response_file}" \
  "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${encoded_audience}"
api_oidc_token="$(jq -er '.value | select(type == "string" and length > 0)' "${oidc_response_file}")"
printf '::add-mask::%s\n' "${api_oidc_token}"

curl --fail-with-body --silent --show-error \
  --request POST \
  --header "Authorization: Bearer ${api_oidc_token}" \
  --header "Content-Type: application/json" \
  --header "Idempotency-Key: exit-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}" \
  --data-binary "@${run_request_file}" \
  --output "${run_response_file}" \
  "${API_URL%/}/api/v1/runs"
run_token="$(jq -er '.runToken | select(type == "string" and length > 0)' "${run_response_file}")"
printf '::add-mask::%s\n' "${run_token}"
printf '%s' "${run_token}" >"${run_token_file}"
unset api_oidc_token run_token

run_id="$(jq -er '.run.metadata.id' "${run_response_file}")"
attempt_id="$(jq -er '.run.spec.attemptId' "${run_response_file}")"
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
bash "${script_dir}/exit-run.sh" \
  --region "${AWS_REGION}" \
  --api-url "${API_URL}" \
  --governor-function "${GOVERNOR_FUNCTION}" \
  --run-id "${run_id}" \
  --attempt-id "${attempt_id}" \
  --current-step "${CURRENT_STEP}" \
  --step-name "${STEP_NAME}" \
  --policy-snapshot-id "${POLICY_SNAPSHOT_ID}" \
  --run-token-file "${run_token_file}" \
  --flow-grant-file "${flow_grant_file}" \
  --allowed-tool "${ALLOWED_TOOL}" \
  --refused-tool "${REFUSED_TOOL}"
