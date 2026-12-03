#!/usr/bin/env bash
# shellcheck disable=SC2153 # Uppercase values are loaded from the checked local config.
set -euo pipefail
umask 077

usage() {
  echo "usage: $0 --dry-run [--evidence-dir DIR] | --execute --approve-aws-writes --config FILE [--evidence-dir DIR]" >&2
  exit 2
}

mode=""
approved=false
config_file=""
evidence_dir=""
while (($#)); do
  case "$1" in
    --dry-run) mode="dry-run"; shift ;;
    --execute) mode="execute"; shift ;;
    --approve-aws-writes) approved=true; shift ;;
    --config) config_file="${2-}"; shift 2 ;;
    --evidence-dir) evidence_dir="${2-}"; shift 2 ;;
    *) usage ;;
  esac
done
[[ -n "$mode" ]] || usage
if [[ "$mode" == "execute" && "$approved" != true ]]; then
  echo "Live mode requires --approve-aws-writes." >&2
  exit 2
fi

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/../.." && pwd)"
api_root="$repo_root/deploy/api"
kit_root="$repo_root/deploy/live-proof/kit"
backend_root="$repo_root/deploy/agentcore"
if [[ -z "$evidence_dir" ]]; then
  evidence_dir="$repo_root/.evidence/slice-1-$(date -u +%Y%m%dT%H%M%SZ)"
fi
mkdir -p "$evidence_dir"
chmod 700 "$evidence_dir"

labels=(
  "01 API installation and private enrollment"
  "02 kit agent discovery posture"
  "03 discovery-only install and registration"
  "04 discovery findings and inventory"
  "05 full-profile governed target"
  "06 kit-owned runtime closure"
  "07 FlowGrant admission and local sync"
  "08 repeating governed entry invocation"
  "09 cancellation"
  "10 allowed then post-cancel refused evidence"
  "11 reverse-order teardown"
)

if [[ "$mode" == "dry-run" ]]; then
  for label in "${labels[@]}"; do
    printf 'EVIDENCE %s -> %s/%s.txt\n' "$label" "$evidence_dir" "${label%% *}"
  done
  echo "DRY RUN: no AWS request or deployment was made."
  exit 0
fi

[[ -n "$config_file" && -f "$config_file" ]] || usage
case "$(cd -- "$(dirname -- "$evidence_dir")" && pwd)/$(basename -- "$evidence_dir")" in
  "$repo_root/.evidence"/*) ;;
  *) echo "Live evidence must stay under $repo_root/.evidence/." >&2; exit 2 ;;
esac
# This local-only configuration may name secret-bearing files.
# shellcheck disable=SC1090
source "$config_file"

required_values=(AWS_REGION ACTING_USER PORTAL_CLIENT_ID GOVERNED_ENDPOINT_NAME PROBE_TOOL ALLOWED_TOOL REFUSED_TOOL CANCEL_AFTER_SECONDS)
for name in "${required_values[@]}"; do
  [[ -n "${!name-}" && "${!name}" != PLACEHOLDER* ]] || { echo "Missing $name in the local config." >&2; exit 2; }
done
required_files=(API_TFVARS DISCOVERY_TFVARS FULL_TFVARS KIT_TFVARS PORTAL_CLIENT_SECRET_FILE ADMISSION_BEARER_FILE FLOW_GRANT_TEMPLATE ENTRY_REQUEST_FILE)
for name in "${required_files[@]}"; do
  [[ -f "${!name-}" ]] || { echo "Missing file for $name." >&2; exit 2; }
done
[[ "$CANCEL_AFTER_SECONDS" =~ ^[1-9][0-9]*$ ]] || { echo "CANCEL_AFTER_SECONDS must be a positive whole number." >&2; exit 2; }
failure_log_capture_timeout_seconds="${FAILURE_LOG_CAPTURE_TIMEOUT_SECONDS:-60}"
failure_log_capture_retry_seconds="${FAILURE_LOG_CAPTURE_RETRY_SECONDS:-5}"
discovery_convergence_max_attempts="${DISCOVERY_CONVERGENCE_MAX_ATTEMPTS:-6}"
discovery_convergence_timeout_seconds="${DISCOVERY_CONVERGENCE_TIMEOUT_SECONDS:-180}"
discovery_convergence_retry_seconds="${DISCOVERY_CONVERGENCE_RETRY_SECONDS:-5}"
runtime_readiness_max_attempts="${RUNTIME_READINESS_MAX_ATTEMPTS:-12}"
runtime_readiness_timeout_seconds="${RUNTIME_READINESS_TIMEOUT_SECONDS:-480}"
runtime_readiness_retry_seconds="${RUNTIME_READINESS_RETRY_SECONDS:-30}"
if [[ ! "$failure_log_capture_timeout_seconds" =~ ^[1-9][0-9]*$ ]] ||
  ((failure_log_capture_timeout_seconds > 60)); then
  echo "Failure-log capture timing requires a timeout from 1 to 60 seconds." >&2
  exit 2
fi
if [[ ! "$failure_log_capture_retry_seconds" =~ ^[1-9][0-9]*$ ]] ||
  ((failure_log_capture_retry_seconds > failure_log_capture_timeout_seconds)); then
  echo "Failure-log capture timing requires a positive retry no greater than the timeout." >&2
  exit 2
fi
if [[ ! "$discovery_convergence_max_attempts" =~ ^[1-9][0-9]*$ ]] ||
  [[ ! "$discovery_convergence_timeout_seconds" =~ ^[1-9][0-9]*$ ]] ||
  [[ ! "$discovery_convergence_retry_seconds" =~ ^[1-9][0-9]*$ ]] ||
  ((discovery_convergence_retry_seconds > discovery_convergence_timeout_seconds)); then
  echo "Discovery convergence requires positive attempt, timeout, and retry bounds, with retry no greater than timeout." >&2
  exit 2
fi
if [[ ! "$runtime_readiness_max_attempts" =~ ^[1-9][0-9]*$ ]] ||
  [[ ! "$runtime_readiness_timeout_seconds" =~ ^[1-9][0-9]*$ ]] ||
  [[ ! "$runtime_readiness_retry_seconds" =~ ^[1-9][0-9]*$ ]] ||
  ((runtime_readiness_retry_seconds > runtime_readiness_timeout_seconds)); then
  echo "Runtime readiness requires positive attempt, timeout, and retry bounds, with retry no greater than timeout." >&2
  exit 2
fi
for command in aws curl jq python3 terraform; do command -v "$command" >/dev/null; done
python3 -c 'import botocore' >/dev/null 2>&1 || {
  echo "Python botocore is required; install boto3 for the python3 interpreter used by this command." >&2
  exit 2
}

aws_args=(--region "$AWS_REGION")
if [[ -n "${AWS_PROFILE-}" ]]; then aws_args+=(--profile "$AWS_PROFILE"); export AWS_PROFILE; fi
api_state="$evidence_dir/api.tfstate"
kit_state="$evidence_dir/kit.tfstate"
backend_state="$evidence_dir/agentcore.tfstate"
api_data="$evidence_dir/terraform-api"
kit_data="$evidence_dir/terraform-kit"
backend_data="$evidence_dir/terraform-agentcore"
api_applied=false
kit_applied=false
kit_closed=false
backend_applied=false
backend_destroy_tfvars=""
discovery_tfvars="$evidence_dir/discovery.tfvars.json"
full_tfvars="$evidence_dir/full.tfvars.json"
flow_grant_request="$evidence_dir/flow-grant.request.json"
governed_runtimes_json='[]'
runtime_environment_json="$(jq -cn --arg allowed "$ALLOWED_TOOL" --arg refused "$REFUSED_TOOL" '{
  HYPERSHELL_GATEWAY_URL: "https://gateway.example.invalid",
  HYPERSHELL_ALLOWED_TOOL: $allowed,
  HYPERSHELL_REFUSED_TOOL: $refused
}')"
teardown_started=false
entry_pid=""
run_started_ms="$(($(date +%s) * 1000))"

evidence() { printf 'EVIDENCE %s -> %s\n' "$1" "$2"; }

capture_failure_logs() {
  local candidates="$evidence_dir/failure-log-groups.candidates"
  local groups="$evidence_dir/failure-log-groups.txt"
  local runtime_names="$evidence_dir/failure-runtime-names.txt"
  local errors="$evidence_dir/failure-log-capture-errors.txt"
  local entries="$evidence_dir/failure-log-groups.indexed"
  local pending="$evidence_dir/failure-log-groups.pending"
  local next_pending="$evidence_dir/failure-log-groups.pending.next"
  local capture_timeout_seconds="$failure_log_capture_timeout_seconds"
  local capture_retry_seconds="$failure_log_capture_retry_seconds"
  local deadline_epoch="$(($(date +%s) + capture_timeout_seconds))"
  local index=0
  local log_group
  local output
  local output_pending
  local runtime_name
  local runtime_groups
  local streams
  local streams_file

  : >"$candidates"
  : >"$runtime_names"
  : >"$errors"

  if [[ "$api_applied" == true ]]; then
    TF_DATA_DIR="$api_data" terraform -chdir="$api_root" show -json "$api_state" 2>>"$errors" |
      jq -r '.. | objects | select(.type? == "aws_cloudwatch_log_group") | .values.name? // empty' \
        >>"$candidates" 2>>"$errors" || true
  fi
  if [[ "$backend_applied" == true ]]; then
    TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" show -json "$backend_state" 2>>"$errors" |
      jq -r '.. | objects | select(.type? == "aws_cloudwatch_log_group") | .values.name? // empty' \
        >>"$candidates" 2>>"$errors" || true
  fi
  if [[ "$kit_applied" == true ]]; then
    TF_DATA_DIR="$kit_data" terraform -chdir="$kit_root" show -json "$kit_state" 2>>"$errors" |
      jq -r '.. | objects | select(.type? == "aws_cloudwatch_log_group") | .values.name? // empty' \
        >>"$candidates" 2>>"$errors" || true
    TF_DATA_DIR="$kit_data" terraform -chdir="$kit_root" show -json "$kit_state" 2>>"$errors" |
      jq -r '.. | objects | select(.type? == "aws_bedrockagentcore_agent_runtime") | .values.agent_runtime_name? // empty' \
        >>"$runtime_names" 2>>"$errors" || true
  fi

  while IFS= read -r runtime_name; do
    [[ -n "$runtime_name" ]] || continue
    index=$((index + 1))
    runtime_groups="$evidence_dir/failure-runtime-groups-$index.json"
    aws "${aws_args[@]}" logs describe-log-groups \
      --log-group-name-prefix "/aws/bedrock-agentcore/runtimes/$runtime_name-" \
      --output json \
      >"$runtime_groups" 2>>"$errors" || true
    jq -r '.logGroups[]?.logGroupName // empty' "$runtime_groups" \
      >>"$candidates" 2>>"$errors" || true
  done <"$runtime_names"

  sort -u "$candidates" >"$groups" || true
  : >"$evidence_dir/failure-log-manifest.txt"
  : >"$entries"
  index=0
  while IFS= read -r log_group; do
    [[ -n "$log_group" ]] || continue
    index=$((index + 1))
    printf '%s\t%s\n' "$index" "$log_group" >>"$entries"
  done <"$groups"

  cp "$entries" "$pending"
  while [[ -s "$pending" ]]; do
    : >"$next_pending"
    while IFS=$'\t' read -r index log_group; do
      [[ -n "$log_group" ]] || continue
      output="$(printf '%s/failure-log-%02d.json' "$evidence_dir" "$index")"
      output_pending="$output.pending"
      if aws "${aws_args[@]}" logs filter-log-events \
        --log-group-name "$log_group" \
        --start-time "$run_started_ms" \
        --output json \
        >"$output_pending" 2>>"$errors" && \
        jq -e 'type == "object" and (.events | type == "array")' "$output_pending" \
          >/dev/null 2>>"$errors"; then
        mv "$output_pending" "$output"
      else
        rm -f "$output_pending"
        [[ -f "$output" ]] || printf '%s\n' '{"events":[]}' >"$output"
      fi
      if ! jq -e '.events | length > 0' "$output" >/dev/null 2>>"$errors"; then
        printf '%s\t%s\n' "$index" "$log_group" >>"$next_pending"
      fi
    done <"$pending"
    mv "$next_pending" "$pending"
    [[ -s "$pending" ]] || break
    (( $(date +%s) < deadline_epoch )) || break
    sleep "$capture_retry_seconds"
  done

  while IFS=$'\t' read -r index log_group; do
    [[ -n "$log_group" ]] || continue
    output="$(printf '%s/failure-log-%02d.json' "$evidence_dir" "$index")"
    streams_file="$(printf '%s/failure-log-%02d.streams.txt' "$evidence_dir" "$index")"
    jq -r '.events[]?.logStreamName // empty' "$output" 2>>"$errors" |
      sort -u >"$streams_file" || true
    streams="$(paste -sd, "$streams_file")"
    printf '%s\t%s\t%s\n' "$index" "$log_group" "$streams" \
      >>"$evidence_dir/failure-log-manifest.txt"
  done <"$entries"
}

# The association keeps mutation protection for the whole run; lift it only so the backend destroy can disassociate it.
disable_firewall_association_protection() {
  local association_id
  local deadline_epoch
  local state
  association_id="$(TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" show -json "$backend_state" |
    jq -r '[.. | objects | select(.type? == "aws_route53_resolver_firewall_rule_group_association") | .values.id] | first // empty')" ||
    return 1
  [[ -n "$association_id" ]] || return 0
  aws "${aws_args[@]}" route53resolver update-firewall-rule-group-association \
    --firewall-rule-group-association-id "$association_id" --mutation-protection DISABLED >/dev/null || return 1
  deadline_epoch="$(($(date +%s) + 120))"
  while :; do
    state="$(aws "${aws_args[@]}" route53resolver get-firewall-rule-group-association \
      --firewall-rule-group-association-id "$association_id" |
      jq -r '.FirewallRuleGroupAssociation | "\(.Status) \(.MutationProtection)"')" || return 1
    [[ "$state" != "COMPLETE DISABLED" ]] || return 0
    (($(date +%s) < deadline_epoch)) || return 1
    sleep 5
  done
}

append_state_resources() {
  local output="$1"
  local errors="$2"
  local stack="$3"
  local data_dir="$4"
  local root="$5"
  local state="$6"
  local raw="$output.$stack.raw"
  local entries="$output.$stack.entries"
  if ! TF_DATA_DIR="$data_dir" terraform -chdir="$root" show -json "$state" >"$raw" 2>>"$errors"; then
    rm -f "$raw" "$entries"
    return 1
  fi
  if ! jq -c --arg stack "$stack" '[
    .. | objects
    | select(.mode? == "managed" and (.type? | type == "string" and startswith("aws_")))
    | {
        stack: $stack,
        address: .address,
        type: .type,
        arn: (.values.arn? // null),
        id: (.values.id? // null),
        tags: (.values.tags_all? // .values.tags? // {})
      }
  ]' "$raw" >"$entries" 2>>"$errors"; then
    rm -f "$raw" "$entries"
    return 1
  fi
  jq -c -s 'add | unique_by([.stack, .address])' "$output" "$entries" >"$output.next"
  mv "$output.next" "$output"
  rm -f "$raw" "$entries"
}

snapshot_teardown_resources() {
  local output="$evidence_dir/11-created-resources.json"
  local errors="$evidence_dir/11-created-resources.errors"
  local failed=0
  echo '[]' >"$output"
  : >"$errors"
  if [[ "$api_applied" == true ]]; then
    append_state_resources "$output" "$errors" api "$api_data" "$api_root" "$api_state" || failed=1
  fi
  if [[ "$kit_applied" == true ]]; then
    append_state_resources "$output" "$errors" kit "$kit_data" "$kit_root" "$kit_state" || failed=1
  fi
  if [[ "$backend_applied" == true ]]; then
    append_state_resources "$output" "$errors" agentcore "$backend_data" "$backend_root" "$backend_state" || failed=1
  fi
  jq -c '[.[] | select(.type | startswith("aws_cloudfront_") or startswith("aws_iam_"))]' \
    "$output" >"$evidence_dir/11-global-resources.json"
  return "$failed"
}

record_kms_deletions() {
  local created="$evidence_dir/11-created-resources.json"
  local output="$evidence_dir/11-kms-key-deletions.json"
  local errors="$evidence_dir/11-kms-key-deletions.errors"
  local response="$output.response"
  local arn
  echo '[]' >"$output"
  : >"$errors"
  while IFS= read -r arn; do
    if aws "${aws_args[@]}" kms describe-key --key-id "$arn" >"$response" 2>>"$errors"; then
      jq -c --arg arn "$arn" '{
        arn: (.KeyMetadata.Arn // $arn),
        keyState: (.KeyMetadata.KeyState // "Unknown"),
        deletionDate: (.KeyMetadata.DeletionDate // null)
      }' "$response" >"$response.entry"
      jq -c -s '.[0] + [.[1]] | unique_by(.arn)' "$output" "$response.entry" >"$output.next"
      mv "$output.next" "$output"
    else
      echo "WARNING: the scheduled key deletion could not be read for $arn."
    fi
  done < <(jq -r '.[] | select(.type == "aws_kms_key" and (.arn | type == "string" and length > 0)) | .arn' "$created" | sort -u)
  rm -f "$response" "$response.entry"
  jq -r '.[] | "KMS \(.arn) \(.keyState) \(.deletionDate // "date unavailable")"' "$output"
}

# List-only: recently deleted resources can still appear, so evidence never changes the run result.
sweep_leftover_resources() {
  local created="$evidence_dir/11-created-resources.json"
  local globals="$evidence_dir/11-global-resources.json"
  local output="$evidence_dir/11-leftover-resources.json"
  local errors="$evidence_dir/11-leftover-resources.errors"
  local response="$output.response"
  local arn
  echo '[]' >"$output"
  : >"$errors"
  while IFS= read -r arn; do
    if aws "${aws_args[@]}" resourcegroupstaggingapi get-resources --resource-arn-list "$arn" \
      >"$response" 2>>"$errors"; then
      jq -c --argjson existing "$(cat "$output")" \
        '$existing + [.ResourceTagMappingList[]?.ResourceARN] | unique' "$response" >"$output.next"
      mv "$output.next" "$output"
    else
      echo "WARNING: leftover sweep failed for $arn; check it by hand."
      rm -f "$output.next"
    fi
  done < <(jq -r '[.[]
    | select(.arn | type == "string" and length > 0)
    | select(.type != "aws_kms_key")
    | select((.type | startswith("aws_cloudfront_") or startswith("aws_iam_")) | not)
    | .arn] | unique[]' "$created")
  rm -f "$response"
  record_kms_deletions
  jq -r '.[] | "GLOBAL \(.arn // .id // .address)"' "$globals"
  jq -r '.[] | "LEFTOVER \(.)"' "$output"
}

teardown() {
  local status=$?
  local cleanup_failed=0
  [[ "$teardown_started" == false ]] || return "$status"
  teardown_started=true
  if ((status != 0)); then
    capture_failure_logs || true
  fi
  snapshot_teardown_resources || echo "WARNING: not every Terraform state could be recorded before teardown."
  evidence "${labels[10]}" "$evidence_dir/11-teardown.txt"
  {
    if [[ -n "$entry_pid" ]] && kill -0 "$entry_pid" 2>/dev/null; then
      kill "$entry_pid" || cleanup_failed=1
      wait "$entry_pid" || true
      entry_pid=""
    fi
    if [[ "$kit_closed" == true ]]; then
      if TF_VAR_governance=null TF_VAR_runtime_environment="$runtime_environment_json" TF_DATA_DIR="$kit_data" terraform -chdir="$kit_root" apply -auto-approve -input=false -state="$kit_state" -var-file="$KIT_TFVARS"; then
        kit_closed=false
      else
        cleanup_failed=1
      fi
    fi
    if [[ "$backend_applied" == true ]]; then
      disable_firewall_association_protection || cleanup_failed=1
      TF_VAR_governed_runtimes="$governed_runtimes_json" TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" destroy -auto-approve -input=false -state="$backend_state" -var-file="$backend_destroy_tfvars" || cleanup_failed=1
    fi
    if [[ "$kit_applied" == true ]]; then
      TF_VAR_governance=null TF_VAR_runtime_environment="$runtime_environment_json" TF_DATA_DIR="$kit_data" terraform -chdir="$kit_root" destroy -auto-approve -input=false -state="$kit_state" -var-file="$KIT_TFVARS" || cleanup_failed=1
    fi
    if [[ "$api_applied" == true ]]; then
      TF_DATA_DIR="$api_data" terraform -chdir="$api_root" destroy -auto-approve -input=false -state="$api_state" -var-file="$API_TFVARS" || cleanup_failed=1
    fi
  } >"$evidence_dir/11-teardown.txt" 2>&1
  sweep_leftover_resources || echo "WARNING: leftover sweep failed; check the account by hand."
  if ((cleanup_failed)); then
    status=1
  fi
  return "$status"
}
trap teardown EXIT

evidence "${labels[0]}" "$evidence_dir/01-api.txt"
{
  TF_DATA_DIR="$api_data" terraform -chdir="$api_root" init -backend=false -input=false
  api_applied=true
  TF_DATA_DIR="$api_data" terraform -chdir="$api_root" apply -auto-approve -input=false -state="$api_state" -var-file="$API_TFVARS"
  API_URL="$(TF_DATA_DIR="$api_data" terraform -chdir="$api_root" output -state="$api_state" -raw function_url)"
  enrollment_function="$(TF_DATA_DIR="$api_data" terraform -chdir="$api_root" output -state="$api_state" -raw private_enrollment_function_name)"
  aws "${aws_args[@]}" lambda invoke --function-name "$enrollment_function" --cli-binary-format raw-in-base64-out --payload '{}' "$evidence_dir/01-enrollment.json"
  jq -e '.success == true' "$evidence_dir/01-enrollment.json" >/dev/null
  jq -e --arg url "$API_URL" 'select(type == "object" and (.handler_contract | type == "object")) | .handler_contract.api_url = $url' "$DISCOVERY_TFVARS" >"$discovery_tfvars"
} >"$evidence_dir/01-api.txt" 2>&1
backend_destroy_tfvars="$discovery_tfvars"

evidence "${labels[1]}" "$evidence_dir/02-kit.txt"
{
  TF_DATA_DIR="$kit_data" terraform -chdir="$kit_root" init -backend=false -input=false
  kit_applied=true
  TF_VAR_governance=null TF_VAR_runtime_environment="$runtime_environment_json" TF_DATA_DIR="$kit_data" terraform -chdir="$kit_root" apply -auto-approve -input=false -state="$kit_state" -var-file="$KIT_TFVARS"
  runtime_arn="$(TF_DATA_DIR="$kit_data" terraform -chdir="$kit_root" output -state="$kit_state" -raw runtime_arn)"
} >"$evidence_dir/02-kit.txt" 2>&1
if [[ -n "${KIT_RUNTIME_ARN-}" && "$KIT_RUNTIME_ARN" != "$runtime_arn" ]]; then
  echo "The configured Runtime ARN disagrees with the Runtime ARN produced by the kit." >&2
  exit 1
fi

evidence "${labels[2]}" "$evidence_dir/03-discovery.txt"
{
  TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" init -backend=false -input=false
  backend_applied=true
  TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" apply -auto-approve -input=false -state="$backend_state" -var-file="$discovery_tfvars"
  GOVERNOR_FUNCTION="$(TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" output -state="$backend_state" -raw governor_function_name)"
  GOVERNOR_RENEWAL_FUNCTION="$(TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" output -state="$backend_state" -raw governor_renewal_function_name)"
  aws "${aws_args[@]}" lambda invoke --function-name "$GOVERNOR_FUNCTION" --cli-binary-format raw-in-base64-out --payload '{}' "$evidence_dir/03-registration.json"
  aws "${aws_args[@]}" lambda invoke --function-name "$GOVERNOR_RENEWAL_FUNCTION" --cli-binary-format raw-in-base64-out --payload '{}' "$evidence_dir/03-discovery.json"
} >"$evidence_dir/03-discovery.txt" 2>&1
produced_backend_id="$(jq -er '.backendId | select(type == "string" and length > 0)' "$evidence_dir/03-registration.json")"
if [[ -n "${BACKEND_ID-}" && "$BACKEND_ID" != "$produced_backend_id" ]]; then
  echo "The configured backend ID disagrees with the backend ID produced by registration." >&2
  exit 1
fi
BACKEND_ID="$produced_backend_id"

jq -e --arg url "$API_URL" --arg backend "$BACKEND_ID" '
  def unbound:
    . == null or . == "" or (type == "string" and startswith("PLACEHOLDER_"));
  select(type == "object" and (.handler_contract | type == "object")) |
  if (.handler_contract.backend_id | unbound) or .handler_contract.backend_id == $backend then
    .handler_contract.api_url = $url |
    .handler_contract.backend_id = $backend
  else
    error("The full tfvars backend ID disagrees with the backend ID produced by registration.")
  end
' "$FULL_TFVARS" >"$full_tfvars"

jq -e --arg backend "$BACKEND_ID" --arg runtime "$runtime_arn" '
  def unbound:
    . == null or . == "" or (type == "string" and startswith("PLACEHOLDER_"));
  select(
    type == "object" and
    (.backendRef | type == "object") and
    (.principal | type == "object") and
    (.principal.agentRef | type == "object")
  ) |
  if ((.backendRef.id | unbound) or .backendRef.id == $backend) and
     ((.principal.agentRef.id | unbound) or .principal.agentRef.id == $runtime) then
    .backendRef.id = $backend |
    .principal.agentRef.id = $runtime
  elif ((.backendRef.id | unbound) | not) and .backendRef.id != $backend then
    error("The FlowGrant backend ID disagrees with the backend ID produced by registration.")
  else
    error("The FlowGrant Runtime ARN disagrees with the Runtime ARN produced by the kit.")
  end
' "$FLOW_GRANT_TEMPLATE" >"$flow_grant_request"

portal_basic="$(python3 - "$PORTAL_CLIENT_ID" "$PORTAL_CLIENT_SECRET_FILE" <<'PY'
import base64
import pathlib
import sys
value = f"{sys.argv[1]}:{pathlib.Path(sys.argv[2]).read_text(encoding='utf-8').strip()}"
print(base64.b64encode(value.encode()).decode())
PY
)"
refresh_portal_headers() {
  local response token
  response="$(curl --fail-with-body --silent --show-error -X POST -H "Authorization: Basic $portal_basic" -H 'Content-Type: application/x-www-form-urlencoded' --data 'grant_type=client_credentials' "${API_URL%/}/api/v1/auth/token")"
  token="$(jq -er '.access_token' <<<"$response")"
  portal_headers=(-H "Authorization: Bearer $token" -H "X-Acting-User: $ACTING_USER")
}

inventory_proves_governance() {
  local inventory_file="$1"
  local expected_runtime_arn="$2"
  jq -e --arg arn "$expected_runtime_arn" '
    (.runtimes[] | select(.agentRuntimeArn == $arn)) as $runtime
    | $runtime.resourcePolicy.callerRestricted == true
      and $runtime.governanceState == "governed"
      and ($runtime.governanceGaps // []) == []
      and ($runtime.authorizerType | type == "string" and length > 0)
      and ($runtime.executionRoleArn | type == "string" and length > 0)
      and ($runtime.network.mode | type == "string" and length > 0)
      and (.credentialProviders | type == "array")
      and (.memories | type == "array")
      and (.codeInterpreters | type == "array")
      and (.browsers | type == "array")
      and (.inferenceAccess | type == "array")
      and any(.inferenceAccess[];
        .executionRoleArn == $runtime.executionRoleArn
        and (.resources | type == "array" and length > 0)
      )
      and any(.gateways[]?.targets[]?;
        .detail.runtimeArn == $arn
      )
  ' "$inventory_file" >/dev/null
}

refresh_governed_inventory() {
  local agent_id="$1"
  local expected_runtime_arn="$2"
  local attempt=0
  local deadline_epoch
  local request_id
  local status
  local failure_reason
  deadline_epoch="$(($(date +%s) + discovery_convergence_timeout_seconds))"

  while ((attempt < discovery_convergence_max_attempts)) &&
    (($(date +%s) < deadline_epoch)); do
    attempt=$((attempt + 1))
    curl --fail-with-body --silent --show-error -X POST "${portal_headers[@]}" \
      "${API_URL%/}/api/v1/backends/$BACKEND_ID/discovery-requests" \
      >"$evidence_dir/06-discovery-request.json"
    request_id="$(jq -er '.requestId' "$evidence_dir/06-discovery-request.json")"

    aws "${aws_args[@]}" --output json lambda invoke \
      --function-name "$GOVERNOR_RENEWAL_FUNCTION" \
      --cli-binary-format raw-in-base64-out --payload '{}' \
      "$evidence_dir/06-discovery.json" >"$evidence_dir/06-discovery.txt"
    if jq -e 'has("FunctionError")' "$evidence_dir/06-discovery.txt" >/dev/null; then
      echo "The step 06 discovery function returned an application error; see 06-discovery.txt and 06-discovery.json." >&2
      return 1
    fi

    while :; do
      curl --fail-with-body --silent --show-error "${portal_headers[@]}" \
        "${API_URL%/}/api/v1/backends/$BACKEND_ID/discovery-requests/$request_id" \
        >"$evidence_dir/06-discovery-status.json"
      status="$(jq -er '.status' "$evidence_dir/06-discovery-status.json")"
      if [[ "$status" == "done" ]]; then
        break
      fi
      if [[ "$status" == "failed" ]]; then
        failure_reason="$(jq -r '.failureReason // "The discovery request failed."' "$evidence_dir/06-discovery-status.json")"
        echo "Step 06 discovery failed: $failure_reason" >&2
        return 1
      fi
      if (($(date +%s) >= deadline_epoch)); then
        echo "Step 06 discovery did not reach a terminal state within ${discovery_convergence_timeout_seconds} seconds; see 06-discovery-status.json." >&2
        return 1
      fi
      sleep "$discovery_convergence_retry_seconds"
    done

    curl --fail-with-body --silent --show-error "${portal_headers[@]}" \
      "${API_URL%/}/api/v1/agents/$agent_id" >"$evidence_dir/06-inventory.json"
    if inventory_proves_governance "$evidence_dir/06-inventory.json" "$expected_runtime_arn"; then
      return 0
    fi
    if ((attempt < discovery_convergence_max_attempts)) &&
      (($(date +%s) < deadline_epoch)); then
      sleep "$discovery_convergence_retry_seconds"
    fi
  done

  echo "Step 06 governance did not converge after $attempt on-demand scans within ${discovery_convergence_timeout_seconds} seconds; the last inventory is $evidence_dir/06-inventory.json." >&2
  return 1
}

write_readiness_summary() {
  local status="$1"
  local attempts="$2"
  local elapsed_seconds="$3"
  local status_code="$4"
  local error_type="$5"
  jq -cn \
    --arg status "$status" \
    --argjson maximumAttempts "$runtime_readiness_max_attempts" \
    --argjson timeoutSeconds "$runtime_readiness_timeout_seconds" \
    --argjson attempts "$attempts" \
    --argjson elapsedSeconds "$elapsed_seconds" \
    --argjson statusCode "$status_code" \
    --arg errorType "$error_type" \
    '{status: $status, maximumAttempts: $maximumAttempts, timeoutSeconds: $timeoutSeconds,
      attempts: $attempts, elapsedSeconds: $elapsedSeconds, statusCode: $statusCode,
      errorType: (if $errorType == "" then null else $errorType end)}' \
    >"$evidence_dir/05-readiness.json"
}

probe_runtime_readiness() {
  local attempts_file="$evidence_dir/05-readiness-attempts.jsonl"
  local body_file="$evidence_dir/05-readiness-body.json"
  local headers_file="$evidence_dir/05-readiness-headers.json"
  local status_file="$evidence_dir/05-readiness-status.txt"
  local attempt=0
  local start_epoch
  local deadline_epoch
  local elapsed_seconds=0
  local remaining_seconds
  local sleep_seconds
  local status_code=0
  local error_type=""
  start_epoch="$(date +%s)"
  deadline_epoch="$((start_epoch + runtime_readiness_timeout_seconds))"
  : >"$attempts_file"

  while ((attempt < runtime_readiness_max_attempts)); do
    remaining_seconds="$((deadline_epoch - $(date +%s)))"
    ((remaining_seconds > 0)) || break
    attempt=$((attempt + 1))
    if ! python3 "$script_dir/caller.py" runtime \
      --region "$AWS_REGION" \
      --runtime-arn "$runtime_arn" \
      --qualifier "$GOVERNED_ENDPOINT_NAME" \
      --body-file "$ENTRY_REQUEST_FILE" \
      --timeout-seconds "$remaining_seconds" \
      --status-file "$status_file" \
      --headers-file "$headers_file" \
      --output "$body_file"; then
      elapsed_seconds="$(($(date +%s) - start_epoch))"
      write_readiness_summary "request-failed" "$attempt" "$elapsed_seconds" 0 ""
      echo "The direct Runtime readiness request did not complete; see 05-readiness.json." >&2
      return 1
    fi
    status_code="$(<"$status_file")"
    error_type="$(jq -r '((.["x-amzn-errortype"][0] // "") | split(":")[0]) // ""' "$headers_file")"
    elapsed_seconds="$(($(date +%s) - start_epoch))"
    jq -cn \
      --argjson attempt "$attempt" \
      --argjson elapsedSeconds "$elapsed_seconds" \
      --argjson statusCode "$status_code" \
      --arg errorType "$error_type" \
      '{attempt: $attempt, elapsedSeconds: $elapsedSeconds, statusCode: $statusCode,
        errorType: (if $errorType == "" then null else $errorType end)}' \
      >>"$attempts_file"

    if [[ "$status_code" == 400 ]] &&
      jq -e '.error == "The handed-over run token is invalid."' "$body_file" >/dev/null; then
      write_readiness_summary "ready" "$attempt" "$elapsed_seconds" "$status_code" "$error_type"
      return 0
    fi
    if [[ "$status_code" != 424 || "$error_type" != "RuntimeClientError" ]]; then
      break
    fi
    remaining_seconds="$((deadline_epoch - $(date +%s)))"
    ((attempt < runtime_readiness_max_attempts && remaining_seconds > 0)) || break
    sleep_seconds="$runtime_readiness_retry_seconds"
    ((sleep_seconds <= remaining_seconds)) || sleep_seconds="$remaining_seconds"
    sleep "$sleep_seconds"
  done

  elapsed_seconds="$(($(date +%s) - start_epoch))"
  write_readiness_summary "not-ready" "$attempt" "$elapsed_seconds" "$status_code" "$error_type"
  if ((attempt == 1)); then
    echo "The Runtime did not become ready after 1 attempt within ${runtime_readiness_timeout_seconds} seconds; see 05-readiness.json." >&2
  else
    echo "The Runtime did not become ready after $attempt attempts within ${runtime_readiness_timeout_seconds} seconds; see 05-readiness.json." >&2
  fi
  return 1
}

verify_direct_runtime_refusal() {
  local body_file="$evidence_dir/06-direct-refusal-body.json"
  local headers_file="$evidence_dir/06-direct-refusal-headers.json"
  local status_file="$evidence_dir/06-direct-refusal-status.txt"
  local status_code
  local error_type
  python3 "$script_dir/caller.py" runtime \
    --region "$AWS_REGION" \
    --runtime-arn "$runtime_arn" \
    --qualifier "$GOVERNED_ENDPOINT_NAME" \
    --body-file "$ENTRY_REQUEST_FILE" \
    --timeout-seconds "$runtime_readiness_timeout_seconds" \
    --status-file "$status_file" \
    --headers-file "$headers_file" \
    --output "$body_file"
  status_code="$(<"$status_file")"
  error_type="$(jq -r '((.["x-amzn-errortype"][0] // "") | split(":")[0]) // ""' "$headers_file")"
  jq -cn --argjson statusCode "$status_code" --arg errorType "$error_type" \
    '{statusCode: $statusCode, errorType: (if $errorType == "" then null else $errorType end)}' \
    >"$evidence_dir/06-direct-refusal.json"
  if [[ "$status_code" != 403 || "$error_type" != "AccessDeniedException" ]]; then
    echo "Direct Runtime access was not refused after closure; see 06-direct-refusal.json." >&2
    return 1
  fi
}

refresh_portal_headers
evidence "${labels[3]}" "$evidence_dir/04-inventory.json"
curl --fail-with-body --silent --show-error "${portal_headers[@]}" "${API_URL%/}/api/v1/backends" >"$evidence_dir/04-backends.json"
curl --fail-with-body --silent --show-error "${portal_headers[@]}" "${API_URL%/}/api/v1/agents" >"$evidence_dir/04-agents.json"
agent_id="$(jq -er --arg arn "$runtime_arn" '.items[] | select(.agentRuntimeArn == $arn) | .agentRuntimeId' "$evidence_dir/04-agents.json")"
curl --fail-with-body --silent --show-error "${portal_headers[@]}" "${API_URL%/}/api/v1/agents/$agent_id" >"$evidence_dir/04-inventory.json"
jq -e --arg arn "$runtime_arn" '
  (.runtimes[] | select(.agentRuntimeArn == $arn)) as $runtime
  | $runtime.governanceState == "ungoverned"
    and ($runtime.governanceGaps | length > 0)
    and ($runtime.authorizerType | type == "string" and length > 0)
    and ($runtime.executionRoleArn | type == "string" and length > 0)
    and ($runtime.network.mode | type == "string" and length > 0)
    and (.credentialProviders | type == "array")
    and (.memories | type == "array")
    and (.codeInterpreters | type == "array")
    and (.browsers | type == "array")
    and (.inferenceAccess | type == "array")
    and any(.inferenceAccess[];
      .executionRoleArn == $runtime.executionRoleArn
      and (.resources | type == "array" and length > 0)
    )
' "$evidence_dir/04-inventory.json" >/dev/null

evidence "${labels[4]}" "$evidence_dir/05-backend.txt"
governed_runtimes_json="$(jq -cn --arg arn "$runtime_arn" --arg endpoint "$GOVERNED_ENDPOINT_NAME" '[{arn: $arn, endpoint_name: $endpoint}]')"
{
  backend_destroy_tfvars="$full_tfvars"
  TF_VAR_governed_runtimes="$governed_runtimes_json" TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" apply -auto-approve -input=false -state="$backend_state" -var-file="$full_tfvars"
  closure_json="$(TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" output -state="$backend_state" -json runtime_closure_configuration)"
  tool_gateway_url="$(TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" output -state="$backend_state" -raw gateway_url)"
  ENTRY_GATEWAY_ARN="$(TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" output -state="$backend_state" -raw entry_gateway_arn)"
  ENTRY_GATEWAY_URL="$(TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" output -state="$backend_state" -raw entry_gateway_url)"
  CANCEL_URL="$(TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" output -state="$backend_state" -raw cancel_function_url)"
  AUTHORITY_TABLE="$(TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" output -state="$backend_state" -raw authority_table_name)"
  invocation_path="$(TF_DATA_DIR="$backend_data" terraform -chdir="$backend_root" output -state="$backend_state" -json governed_runtime_targets | jq -er --arg arn "$runtime_arn" '.[$arn].invocation_path')"
} >"$evidence_dir/05-backend.txt" 2>&1
runtime_environment_json="$(jq -cn --arg gateway "$tool_gateway_url" --arg allowed "$ALLOWED_TOOL" --arg refused "$REFUSED_TOOL" '{
  HYPERSHELL_GATEWAY_URL: $gateway,
  HYPERSHELL_ALLOWED_TOOL: $allowed,
  HYPERSHELL_REFUSED_TOOL: $refused
}')"
probe_runtime_readiness

evidence "${labels[5]}" "$evidence_dir/06-closure.txt"
kit_closed=true
TF_VAR_governance="$closure_json" TF_VAR_runtime_environment="$runtime_environment_json" TF_DATA_DIR="$kit_data" terraform -chdir="$kit_root" apply -auto-approve -input=false -state="$kit_state" -var-file="$KIT_TFVARS" >"$evidence_dir/06-closure.txt" 2>&1
verify_direct_runtime_refusal
refresh_portal_headers
refresh_governed_inventory "$agent_id" "$runtime_arn"

evidence "${labels[6]}" "$evidence_dir/07-grant.json"
admission_token="$(<"$ADMISSION_BEARER_FILE")"
curl --fail-with-body --silent --show-error -X POST -H "Authorization: Bearer $admission_token" -H 'Content-Type: application/json' -H "Idempotency-Key: slice-1-$BACKEND_ID" --data-binary "@$flow_grant_request" "${API_URL%/}/api/v1/authority/flow-grants" >"$evidence_dir/07-grant.json"
aws "${aws_args[@]}" --output json lambda invoke --function-name "$GOVERNOR_RENEWAL_FUNCTION" --cli-binary-format raw-in-base64-out --payload '{}' "$evidence_dir/07-sync.json" >"$evidence_dir/07-sync.txt"
if jq -e 'has("FunctionError")' "$evidence_dir/07-sync.txt" >/dev/null; then
  echo "The step 07 authority sync function returned an application error; see 07-sync.txt and 07-sync.json." >&2
  exit 1
fi

evidence "${labels[7]}" "$evidence_dir/08-entry-body.json"
python3 "$script_dir/caller.py" invoke --region "$AWS_REGION" --entry-arn "$ENTRY_GATEWAY_ARN" --entry-url "$ENTRY_GATEWAY_URL" --invocation-path "$invocation_path" --body-file "$ENTRY_REQUEST_FILE" --headers-file "$evidence_dir/08-entry-headers.json" --output "$evidence_dir/08-entry-body.json" &
entry_pid=$!
jq -cn --arg runtime "$runtime_arn" '{":runtime": {S: $runtime}}' >"$evidence_dir/08-authority-values.json"
run_id=""
while [[ -z "$run_id" ]]; do
  if ! kill -0 "$entry_pid" 2>/dev/null; then
    wait "$entry_pid"
    echo "The governed entry invocation ended before holding run authority." >&2
    exit 1
  fi
  aws "${aws_args[@]}" dynamodb scan --table-name "$AUTHORITY_TABLE" --consistent-read --projection-expression run_id --filter-expression 'runtime_arn = :runtime' --expression-attribute-values "file://$evidence_dir/08-authority-values.json" >"$evidence_dir/08-authority-scan.json"
  run_id="$(jq -r '.Items[0].run_id.S // empty' "$evidence_dir/08-authority-scan.json")"
  [[ -n "$run_id" ]] || sleep 1
done
printf '%s' "$run_id" >"$evidence_dir/08-run-id.txt"

sleep "$CANCEL_AFTER_SECONDS"
evidence "${labels[8]}" "$evidence_dir/09-cancel.json"
python3 "$script_dir/caller.py" cancel --region "$AWS_REGION" --run-api-url "$CANCEL_URL" --run-id "$run_id" --headers-file "$evidence_dir/09-cancel-headers.json" --output "$evidence_dir/09-cancel.json"
jq -e '.state == "cancelled"' "$evidence_dir/09-cancel.json" >/dev/null
wait "$entry_pid"
entry_pid=""
returned_run_id="$(jq -er '.["x-amzn-bedrock-agentcore-runtime-session-id"][0]' "$evidence_dir/08-entry-headers.json")"
if [[ "$returned_run_id" != "$run_id" ]]; then
  echo "The returned session identifier did not match the held run authority." >&2
  exit 1
fi

evidence "${labels[9]}" "$evidence_dir/10-decisions.json"
jq -e --arg tool "$PROBE_TOOL" '
  .result.calls
  | select(length > 1 and all(.toolName == $tool))
  | map(.decision) as $decisions
  | ($decisions | index("allowed")) as $allowed
  | ($decisions | index("refused")) as $refused
  | select($allowed != null and $refused != null and $allowed < $refused)
' "$evidence_dir/08-entry-body.json" >"$evidence_dir/10-decisions.json"

teardown
trap - EXIT
echo "Slice-1 live proof passed. Evidence remains only in $evidence_dir."
