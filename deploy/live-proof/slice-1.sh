#!/usr/bin/env bash
# shellcheck disable=SC2153 # Uppercase values are loaded from the checked local config.
set -euo pipefail
umask 077

usage() {
  echo "usage: $0 --dry-run [--evidence-dir DIR] | --execute --approve-aws-writes --config FILE [--keep-on-failure] [--evidence-dir DIR] | --resume FILE [--reapply-backend] --approve-aws-writes | --teardown FILE --approve-aws-writes" >&2
  exit 2
}

mode=""
approved=false
config_file=""
evidence_dir=""
keep_on_failure=false
manifest_file=""
reapply_backend=false
while (($#)); do
  case "$1" in
    --dry-run) mode="dry-run"; shift ;;
    --execute) mode="execute"; shift ;;
    --resume) mode="resume"; manifest_file="${2-}"; keep_on_failure=true; shift 2 ;;
    --reapply-backend) reapply_backend=true; shift ;;
    --teardown) mode="teardown"; manifest_file="${2-}"; shift 2 ;;
    --approve-aws-writes) approved=true; shift ;;
    --keep-on-failure) keep_on_failure=true; shift ;;
    --config) config_file="${2-}"; shift 2 ;;
    --evidence-dir) evidence_dir="${2-}"; shift 2 ;;
    *) usage ;;
  esac
done
[[ -n "$mode" ]] || usage
if [[ "$keep_on_failure" == true && "$mode" != "execute" && "$mode" != "resume" ]]; then usage; fi
if [[ "$reapply_backend" == true && "$mode" != "resume" ]]; then usage; fi
if [[ "$mode" == "resume" ]]; then keep_on_failure=true; fi
if [[ "$mode" != "dry-run" && "$approved" != true ]]; then
  echo "Live mode requires --approve-aws-writes." >&2
  exit 2
fi

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
repo_root="$(cd -- "$script_dir/../.." && pwd -P)"
api_root="$repo_root/deploy/api"
kit_root="$repo_root/deploy/live-proof/kit"
backend_root="$repo_root/deploy/agentcore"
if [[ "$mode" == "resume" || "$mode" == "teardown" ]]; then
  [[ -f "$manifest_file" ]] || usage
  manifest_file="$(cd -- "$(dirname -- "$manifest_file")" && pwd -P)/$(basename -- "$manifest_file")"
  [[ "$(jq -r '.schemaVersion // empty' "$manifest_file")" == 1 ]] || {
    echo "The resume file uses an unsupported schema." >&2
    exit 2
  }
  evidence_dir="$(jq -er '.paths.evidenceDir' "$manifest_file")"
  config_file="$(jq -er '.paths.config' "$manifest_file")"
elif [[ -z "$evidence_dir" ]]; then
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
  "09 governance cancellation"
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

git_common_dir="$(git -C "$repo_root" rev-parse --path-format=absolute --git-common-dir)"
repository_root="$(cd -- "$(dirname -- "$git_common_dir")" && pwd -P)"
[[ -n "$config_file" && -f "$config_file" ]] || usage
config_file="$(cd -- "$(dirname -- "$config_file")" && pwd -P)/$(basename -- "$config_file")"
evidence_dir="$(cd -- "$(dirname -- "$evidence_dir")" && pwd -P)/$(basename -- "$evidence_dir")"
case "$evidence_dir" in
  "$repo_root/.evidence"/*|"$repository_root/.evidence"/*|"$repository_root/.worktrees/"*/.evidence/*) ;;
  *) echo "Live evidence must stay under $repo_root/.evidence/." >&2; exit 2 ;;
esac
if [[ "$mode" == "resume" || "$mode" == "teardown" ]]; then
  [[ "$manifest_file" == "$evidence_dir/resume.json" ]] || {
    echo "The resume file does not match its evidence directory." >&2
    exit 2
  }
fi
# This local-only configuration may name secret-bearing files.
# shellcheck disable=SC1090
source "$config_file"

required_values=(AWS_REGION RUN_PREFIX ACTING_USER PORTAL_CLIENT_ID CANCEL_AFTER_SECONDS)
for name in "${required_values[@]}"; do
  [[ -n "${!name-}" && "${!name}" != PLACEHOLDER* ]] || { echo "Missing $name in the local config." >&2; exit 2; }
done
if ((${#RUN_PREFIX} > 39)) || [[ ! "$RUN_PREFIX" =~ ^[a-z]([a-z0-9]|-[a-z0-9])*$ ]]; then
  echo "RUN_PREFIX must begin with a lowercase letter, contain lowercase letters, digits, or single interior hyphens, and have at most 39 characters." >&2
  exit 2
fi
run_prefix_hyphen="$RUN_PREFIX"
run_prefix_underscore="${RUN_PREFIX//-/_}"
GOVERNED_ENDPOINT_NAME="${run_prefix_underscore}_endpoint"
TOOL_TARGET_NAME="${run_prefix_hyphen}-tools-target"
PROBE_TOOL_NAME="${run_prefix_underscore}_probe"
ALLOWED_TOOL_NAME="${run_prefix_underscore}_allowed"
REFUSED_TOOL_NAME="${run_prefix_underscore}_refused"
PROBE_TOOL="${TOOL_TARGET_NAME}___${PROBE_TOOL_NAME}"
ALLOWED_TOOL="${TOOL_TARGET_NAME}___${ALLOWED_TOOL_NAME}"
REFUSED_TOOL="${TOOL_TARGET_NAME}___${REFUSED_TOOL_NAME}"
if [[ "$mode" == "resume" || "$mode" == "teardown" ]]; then
  recorded_run_prefix="$(jq -r '.run.prefix // ""' "$manifest_file")"
  [[ -n "$recorded_run_prefix" && "$RUN_PREFIX" == "$recorded_run_prefix" ]] || {
    echo "The configured run prefix does not match the resume file." >&2
    exit 2
  }
fi
export AWS_REGION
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
authority_wait_max_attempts="${AUTHORITY_WAIT_MAX_ATTEMPTS:-30}"
authority_wait_timeout_seconds="${AUTHORITY_WAIT_TIMEOUT_SECONDS:-120}"
authority_wait_retry_seconds="${AUTHORITY_WAIT_RETRY_SECONDS:-2}"
leftover_settle_timeout_seconds="${LEFTOVER_SETTLE_TIMEOUT_SECONDS:-120}"
leftover_settle_retry_seconds="${LEFTOVER_SETTLE_RETRY_SECONDS:-5}"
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
if [[ ! "$authority_wait_max_attempts" =~ ^[1-9][0-9]*$ ]] ||
  [[ ! "$authority_wait_timeout_seconds" =~ ^[1-9][0-9]*$ ]] ||
  [[ ! "$authority_wait_retry_seconds" =~ ^[1-9][0-9]*$ ]] ||
  ((authority_wait_retry_seconds > authority_wait_timeout_seconds)); then
  echo "Authority wait requires positive attempt, timeout, and retry bounds, with retry no greater than timeout." >&2
  exit 2
fi
if [[ ! "$leftover_settle_timeout_seconds" =~ ^[1-9][0-9]*$ ]] ||
  [[ ! "$leftover_settle_retry_seconds" =~ ^[1-9][0-9]*$ ]] ||
  ((leftover_settle_retry_seconds > leftover_settle_timeout_seconds)); then
  echo "Leftover settling requires positive timeout and retry bounds, with retry no greater than timeout." >&2
  exit 2
fi
for command in aws curl jq python3 terraform; do command -v "$command" >/dev/null; done
python3 -c 'import botocore' >/dev/null 2>&1 || {
  echo "Python botocore is required; install boto3 for the python3 interpreter used by this command." >&2
  exit 2
}

aws_args=(--region "$AWS_REGION")
if [[ -n "${AWS_PROFILE-}" ]]; then aws_args+=(--profile "$AWS_PROFILE"); export AWS_PROFILE; fi
aws_account_id=""
if [[ "$keep_on_failure" == true || "$mode" == "teardown" ]]; then
  aws_account_id="$(aws "${aws_args[@]}" sts get-caller-identity --query Account --output text)"
fi
api_state="$evidence_dir/api.tfstate"
kit_state="$evidence_dir/kit.tfstate"
backend_state="$evidence_dir/agentcore.tfstate"
api_tfvars="$evidence_dir/api.tfvars.json"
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
entry_request="$evidence_dir/entry-request.json"
governed_runtimes_json='[]'
runtime_environment_json="$(jq -cn --arg allowed "$ALLOWED_TOOL" --arg refused "$REFUSED_TOOL" '{
  HYPERSHELL_GATEWAY_URL: "https://gateway.example.invalid",
  HYPERSHELL_ALLOWED_TOOL: $allowed,
  HYPERSHELL_REFUSED_TOOL: $refused
}')"
teardown_started=false
entry_pid=""
run_started_ms="$(($(date +%s) * 1000))"
current_step=0
last_passed_step=0
start_step=1

state_digest() { shasum -a 256 "$1" | awk '{print $1}'; }

render_api_tfvars() {
  jq -e --arg prefix "$run_prefix_hyphen" '
    def names($prefix): {
      function: ($prefix + "-api"),
      role: ($prefix + "-api-role"),
      policy: ($prefix + "-api-policy"),
      log_group: ("/aws/lambda/" + $prefix + "-api"),
      database: ($prefix + "-api"),
      database_subnet_group: ($prefix + "-api-subnets"),
      lambda_security_group: ($prefix + "-api-lambda"),
      database_security_group: ($prefix + "-api-database"),
      enrollment_function: ($prefix + "-enrollment"),
      enrollment_role: ($prefix + "-enrollment-role"),
      enrollment_policy: ($prefix + "-enrollment-policy"),
      enrollment_log_group: ("/aws/lambda/" + $prefix + "-enrollment")
    };
    select(type == "object")
    | .names = names($prefix)
    | if .managed_egress? == null then . else
        .managed_egress.eip_name = ($prefix + "-api-egress-ip")
        | .managed_egress.nat_gateway_name = ($prefix + "-api-nat")
        | .managed_egress.route_table_name = ($prefix + "-api-routes")
        | .managed_egress.private_subnets |= (
            to_entries
            | map(.value.name = ($prefix + "-api-private-" + ((.key + 1) | tostring)) | .value)
          )
      end
  ' "$API_TFVARS" >"$api_tfvars.tmp" || {
    rm -f "$api_tfvars.tmp"
    echo "The API tfvars must be a JSON object that the run prefix can name." >&2
    return 2
  }
  chmod 600 "$api_tfvars.tmp"
  mv "$api_tfvars.tmp" "$api_tfvars"
}

render_backend_tfvars() {
  local source="$1"
  local destination="$2"
  local api_url="${3-}"
  local backend_id="${4-}"
  jq -e \
    --arg prefix "$run_prefix_hyphen" \
    --arg identifier "$run_prefix_underscore" \
    --arg allowed "$ALLOWED_TOOL_NAME" \
    --arg refused "$REFUSED_TOOL_NAME" \
    --arg probe "$PROBE_TOOL_NAME" \
    --arg apiUrl "$api_url" \
    --arg backend "$backend_id" '
    def names($prefix; $identifier): {
      gateway: ($prefix + "-tools"),
      gateway_role: ($prefix + "-tools-role"),
      gateway_policy: ($prefix + "-tools-policy"),
      gateway_target: ($prefix + "-tools-target"),
      entry_gateway: ($prefix + "-entry"),
      entry_gateway_role: ($prefix + "-entry-role"),
      entry_gateway_policy: ($prefix + "-entry-policy"),
      entry_gateway_target: ($prefix + "-entry-target"),
      authority_table: ($prefix + "-authority"),
      grant_table: ($prefix + "-grants"),
      run_token_issuer_bucket: ($prefix + "-run-token-issuer"),
      run_token_issuer_oac: ($prefix + "-run-token-issuer"),
      runtime: ($identifier + "_runtime"),
      runtime_role: ($prefix + "-runtime-role"),
      runtime_policy: ($prefix + "-runtime-policy"),
      interceptor_function: ($prefix + "-interceptor"),
      interceptor_alias: ($prefix + "-interceptor"),
      interceptor_role: ($prefix + "-interceptor-role"),
      interceptor_policy: ($prefix + "-interceptor-policy"),
      interceptor_updater_role: ($prefix + "-interceptor-updater-role"),
      interceptor_updater_policy: ($prefix + "-interceptor-updater-policy"),
      interceptor_log_group: ("/aws/lambda/" + $prefix + "-interceptor"),
      admission_function: ($prefix + "-admission"),
      admission_alias: ($prefix + "-admission"),
      admission_role: ($prefix + "-admission-role"),
      admission_policy: ($prefix + "-admission-policy"),
      admission_log_group: ("/aws/lambda/" + $prefix + "-admission"),
      cancel_function: ($prefix + "-cancel"),
      cancel_role: ($prefix + "-cancel-role"),
      cancel_policy: ($prefix + "-cancel-policy"),
      cancel_log_group: ("/aws/lambda/" + $prefix + "-cancel"),
      governor_function: ($prefix + "-governor"),
      governor_role: ($prefix + "-governor-role"),
      governor_policy: ($prefix + "-governor-policy"),
      governor_log_group: ("/aws/lambda/" + $prefix + "-governor"),
      governor_renewal_function: ($prefix + "-renewal"),
      governor_renewal_role: ($prefix + "-renewal-role"),
      governor_renewal_policy: ($prefix + "-renewal-policy"),
      governor_renewal_log_group: ("/aws/lambda/" + $prefix + "-renewal"),
      governor_renewal_schedule: ($prefix + "-renewal"),
      tool_function: ($prefix + "-tool"),
      tool_role: ($prefix + "-tool-role"),
      tool_policy: ($prefix + "-tool-policy"),
      tool_log_group: ("/aws/lambda/" + $prefix + "-tool")
    };
    def network_names($prefix): {
      runtime_boundary_policy: ($prefix + "-runtime-boundary"),
      dns_allow_domain_list: ($prefix + "-dns-allow-domains"),
      dns_block_domain_list: ($prefix + "-dns-block-domains"),
      dns_rule_group: ($prefix + "-dns-rules"),
      dns_allow_rule: ($prefix + "-dns-allow"),
      dns_block_rule: ($prefix + "-dns-block"),
      dns_association: ($prefix + "-dns-association"),
      entry_ip_set: ($prefix + "-entry-addresses"),
      entry_web_acl: ($prefix + "-entry-acl"),
      entry_web_acl_metric: ($prefix + "-entry-acl"),
      entry_allow_rule: ($prefix + "-entry-allow"),
      entry_allow_rule_metric: ($prefix + "-entry-allow")
    };
    def replace_tool_placeholders:
      walk(
        if type == "string" and . == "PLACEHOLDER_ALLOWED_TOOL" then $allowed
        elif type == "string" and . == "PLACEHOLDER_REFUSED_TOOL" then $refused
        elif type == "string" and . == "PLACEHOLDER_NAMED_TOOL" then $probe
        else . end
      );
    def unbound:
      . == null or . == "" or (type == "string" and startswith("PLACEHOLDER_"));
    select(type == "object")
    | .names = names($prefix; $identifier)
    | if .private_network? == null then . else
        .private_network.names = network_names($prefix)
        | .private_network.gateway_path = {mode: "existing"}
      end
    | replace_tool_placeholders
    | if $apiUrl == "" then . else .handler_contract.api_url = $apiUrl end
    | if $backend == "" then .
      elif (.handler_contract.backend_id | unbound) or .handler_contract.backend_id == $backend then
        .handler_contract.backend_id = $backend
      else error("The full tfvars backend ID disagrees with the backend ID produced by registration.")
      end
    | if ([.tools[]?.name | startswith($identifier + "_")] | all) then .
      else error("Every proof tool name must use a run-prefix placeholder.")
      end
  ' "$source" >"$destination.tmp" || {
    rm -f "$destination.tmp"
    echo "The backend tfvars could not be rendered with the run prefix." >&2
    return 2
  }
  chmod 600 "$destination.tmp"
  mv "$destination.tmp" "$destination"
}

render_entry_request() {
  jq -e --arg probe "$PROBE_TOOL" '
    walk(if type == "string" and . == "PLACEHOLDER_NAMED_TOOL" then $probe else . end)
    | if ([.. | strings] | index($probe)) != null then .
      else error("The entry request must contain the named-tool placeholder.")
      end
  ' "$ENTRY_REQUEST_FILE" >"$entry_request.tmp" || {
    rm -f "$entry_request.tmp"
    echo "The entry request could not be rendered with the run prefix." >&2
    return 2
  }
  chmod 600 "$entry_request.tmp"
  mv "$entry_request.tmp" "$entry_request"
}

if [[ "$mode" == "execute" ]]; then
  render_api_tfvars
  render_entry_request
fi

require_evidence_path() {
  local path="$1"
  local resolved
  if [[ -e "$path" ]]; then
    resolved="$(realpath "$path")" || return 1
  else
    resolved="$(realpath "$(dirname -- "$path")")/$(basename -- "$path")" || return 1
  fi
  case "$resolved" in
    "$evidence_dir"/*) ;;
    *) echo "The resume file contains a path outside its evidence directory." >&2; return 1 ;;
  esac
}

validate_resume_state() {
  local stack="$1"
  local path="$2"
  local recorded_exists
  local recorded_digest
  local recorded_lineage
  local current_lineage
  recorded_exists="$(jq -r --arg stack "$stack" '.stateMetadata[$stack].exists' "$manifest_file")"
  recorded_digest="$(jq -r --arg stack "$stack" '.stateMetadata[$stack].digest // ""' "$manifest_file")"
  recorded_lineage="$(jq -r --arg stack "$stack" '.stateMetadata[$stack].lineage // ""' "$manifest_file")"
  if [[ "$recorded_exists" == true ]]; then
    [[ -f "$path" ]] || { echo "The resume file is stale: the $stack state is missing." >&2; return 1; }
    current_lineage="$(jq -r '.lineage // ""' "$path")"
    [[ -n "$current_lineage" && "$current_lineage" == "$recorded_lineage" ]] || {
      echo "The resume file is stale: the $stack state lineage changed." >&2
      return 1
    }
    if [[ "$mode" == "resume" && "$(state_digest "$path")" != "$recorded_digest" ]]; then
      if [[ "$reapply_backend" != true || "$stack" != backend ]]; then
        echo "The resume file is stale: the $stack state changed." >&2
        return 1
      fi
    fi
  elif [[ -e "$path" ]]; then
    echo "The resume file is stale: an unexpected $stack state appeared." >&2
    return 1
  fi
}

if [[ "$mode" == "resume" || "$mode" == "teardown" ]]; then
  recorded_account_id="$(jq -er '.aws.accountId' "$manifest_file")"
  recorded_region="$(jq -er '.aws.region' "$manifest_file")"
  [[ "$aws_account_id" == "$recorded_account_id" ]] || {
    echo "The current AWS account does not match the resume file." >&2
    exit 2
  }
  [[ "$AWS_REGION" == "$recorded_region" ]] || {
    echo "The configured AWS region does not match the resume file." >&2
    exit 2
  }

  api_state="$(jq -er '.paths.states.api' "$manifest_file")"
  kit_state="$(jq -er '.paths.states.kit' "$manifest_file")"
  backend_state="$(jq -er '.paths.states.backend' "$manifest_file")"
  api_tfvars="$(jq -er '.paths.apiTfvars' "$manifest_file")"
  api_data="$(jq -er '.paths.data.api' "$manifest_file")"
  kit_data="$(jq -er '.paths.data.kit' "$manifest_file")"
  backend_data="$(jq -er '.paths.data.backend' "$manifest_file")"
  discovery_tfvars="$(jq -er '.paths.discoveryTfvars' "$manifest_file")"
  full_tfvars="$(jq -er '.paths.fullTfvars' "$manifest_file")"
  flow_grant_request="$(jq -er '.paths.flowGrantRequest' "$manifest_file")"
  entry_request="$(jq -er '.paths.entryRequest' "$manifest_file")"
  backend_destroy_tfvars="$(jq -er '.paths.backendDestroyTfvars' "$manifest_file")"
  for recorded_path in "$api_state" "$kit_state" "$backend_state" "$api_tfvars" "$api_data" "$kit_data" "$backend_data" "$discovery_tfvars" "$full_tfvars" "$flow_grant_request" "$entry_request" "$backend_destroy_tfvars"; do
    require_evidence_path "$recorded_path"
  done
  validate_resume_state api "$api_state"
  validate_resume_state kit "$kit_state"
  validate_resume_state backend "$backend_state"

  api_applied="$(jq -r '.flags.apiApplied' "$manifest_file")"
  kit_applied="$(jq -r '.flags.kitApplied' "$manifest_file")"
  kit_closed="$(jq -r '.flags.kitClosed' "$manifest_file")"
  backend_applied="$(jq -r '.flags.backendApplied' "$manifest_file")"
  governed_runtimes_json="$(jq -c '.values.governedRuntimes' "$manifest_file")"
  runtime_environment_json="$(jq -c '.values.runtimeEnvironment' "$manifest_file")"
  last_passed_step="$(jq -r '.progress.lastPassedStep' "$manifest_file")"
  start_step="$(jq -r '.progress.failedStep' "$manifest_file")"
  if [[ "$reapply_backend" == true ]] && ((start_step < 5)); then start_step=5; fi
  API_URL="$(jq -r '.values.apiUrl // ""' "$manifest_file")"
  enrollment_function="$(jq -r '.values.enrollmentFunction // ""' "$manifest_file")"
  runtime_arn="$(jq -r '.values.runtimeArn // ""' "$manifest_file")"
  GOVERNOR_FUNCTION="$(jq -r '.values.governorFunction // ""' "$manifest_file")"
  GOVERNOR_RENEWAL_FUNCTION="$(jq -r '.values.renewalFunction // ""' "$manifest_file")"
  BACKEND_ID="$(jq -r '.values.backendId // ""' "$manifest_file")"
  agent_id="$(jq -r '.values.agentId // ""' "$manifest_file")"
  closure_json="$(jq -c '.values.closure // null' "$manifest_file")"
  tool_gateway_url="$(jq -r '.values.toolGatewayUrl // ""' "$manifest_file")"
  ENTRY_GATEWAY_ARN="$(jq -r '.values.entryGatewayArn // ""' "$manifest_file")"
  ENTRY_GATEWAY_URL="$(jq -r '.values.entryGatewayUrl // ""' "$manifest_file")"
  CANCEL_URL="$(jq -r '.values.cancelUrl // ""' "$manifest_file")"
  AUTHORITY_TABLE="$(jq -r '.values.authorityTable // ""' "$manifest_file")"
  invocation_path="$(jq -r '.values.invocationPath // ""' "$manifest_file")"
fi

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

save_resume_manifest() {
  local failed_step="$current_step"
  local api_state_metadata
  local kit_state_metadata
  local backend_state_metadata
  if [[ "$mode" == "resume" && "$reapply_backend" == true ]] &&
    ((current_step == 5 && start_step > 5)); then
    failed_step="$start_step"
  fi
  if ((failed_step >= 8 && failed_step <= 10)); then failed_step=8; fi
  state_metadata() {
    local path="$1"
    if [[ -f "$path" ]]; then
      jq -cn \
        --arg digest "$(state_digest "$path")" \
        --arg lineage "$(jq -r '.lineage // ""' "$path")" \
        --argjson serial "$(jq -r '.serial // 0' "$path")" \
        '{exists: true, digest: $digest, lineage: $lineage, serial: $serial}'
    else
      jq -cn '{exists: false, digest: null, lineage: null, serial: null}'
    fi
  }
  api_state_metadata="$(state_metadata "$api_state")"
  kit_state_metadata="$(state_metadata "$kit_state")"
  backend_state_metadata="$(state_metadata "$backend_state")"
  jq -cn \
    --argjson schemaVersion 1 \
    --arg status kept \
    --arg accountId "$aws_account_id" \
    --arg region "$AWS_REGION" \
    --arg runPrefix "$run_prefix_hyphen" \
    --argjson lastPassedStep "$last_passed_step" \
    --argjson failedStep "$failed_step" \
    --arg evidenceDir "$evidence_dir" \
    --arg manifest "$evidence_dir/resume.json" \
    --arg config "$config_file" \
    --arg apiState "$api_state" \
    --arg kitState "$kit_state" \
    --arg backendState "$backend_state" \
    --arg apiTfvars "$api_tfvars" \
    --arg apiData "$api_data" \
    --arg kitData "$kit_data" \
    --arg backendData "$backend_data" \
    --arg discoveryTfvars "$discovery_tfvars" \
    --arg fullTfvars "$full_tfvars" \
    --arg flowGrantRequest "$flow_grant_request" \
    --arg entryRequest "$entry_request" \
    --arg backendDestroyTfvars "$backend_destroy_tfvars" \
    --argjson apiApplied "$api_applied" \
    --argjson kitApplied "$kit_applied" \
    --argjson kitClosed "$kit_closed" \
    --argjson backendApplied "$backend_applied" \
    --argjson apiStateMetadata "$api_state_metadata" \
    --argjson kitStateMetadata "$kit_state_metadata" \
    --argjson backendStateMetadata "$backend_state_metadata" \
    --argjson governedRuntimes "$governed_runtimes_json" \
    --argjson runtimeEnvironment "$runtime_environment_json" \
    --arg apiUrl "${API_URL-}" \
    --arg enrollmentFunction "${enrollment_function-}" \
    --arg runtimeArn "${runtime_arn-}" \
    --arg governorFunction "${GOVERNOR_FUNCTION-}" \
    --arg renewalFunction "${GOVERNOR_RENEWAL_FUNCTION-}" \
    --arg backendId "${BACKEND_ID-}" \
    --arg agentId "${agent_id-}" \
    --argjson closure "${closure_json:-null}" \
    --arg toolGatewayUrl "${tool_gateway_url-}" \
    --arg entryGatewayArn "${ENTRY_GATEWAY_ARN-}" \
    --arg entryGatewayUrl "${ENTRY_GATEWAY_URL-}" \
    --arg cancelUrl "${CANCEL_URL-}" \
    --arg authorityTable "${AUTHORITY_TABLE-}" \
    --arg invocationPath "${invocation_path-}" \
    '{
      schemaVersion: $schemaVersion,
      status: $status,
      aws: {accountId: $accountId, region: $region},
      run: {prefix: $runPrefix},
      progress: {lastPassedStep: $lastPassedStep, failedStep: $failedStep},
      paths: {
        evidenceDir: $evidenceDir,
        manifest: $manifest,
        config: $config,
        states: {api: $apiState, kit: $kitState, backend: $backendState},
        apiTfvars: $apiTfvars,
        data: {api: $apiData, kit: $kitData, backend: $backendData},
        discoveryTfvars: $discoveryTfvars,
        fullTfvars: $fullTfvars,
        flowGrantRequest: $flowGrantRequest,
        entryRequest: $entryRequest,
        backendDestroyTfvars: $backendDestroyTfvars
      },
      flags: {
        apiApplied: $apiApplied,
        kitApplied: $kitApplied,
        kitClosed: $kitClosed,
        backendApplied: $backendApplied
      },
      stateMetadata: {
        api: $apiStateMetadata,
        kit: $kitStateMetadata,
        backend: $backendStateMetadata
      },
      values: {
        governedRuntimes: $governedRuntimes,
        runtimeEnvironment: $runtimeEnvironment,
        apiUrl: $apiUrl,
        enrollmentFunction: $enrollmentFunction,
        runtimeArn: $runtimeArn,
        governorFunction: $governorFunction,
        renewalFunction: $renewalFunction,
        backendId: $backendId,
        agentId: $agentId,
        closure: $closure,
        toolGatewayUrl: $toolGatewayUrl,
        entryGatewayArn: $entryGatewayArn,
        entryGatewayUrl: $entryGatewayUrl,
        cancelUrl: $cancelUrl,
        authorityTable: $authorityTable,
        invocationPath: $invocationPath
      }
    }' >"$evidence_dir/resume.json.tmp"
  chmod 600 "$evidence_dir/resume.json.tmp"
  mv "$evidence_dir/resume.json.tmp" "$evidence_dir/resume.json"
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
  local endpoint_evidence="$evidence_dir/11-vpc-endpoint-sweep.jsonl"
  local endpoint_error="$output.endpoint-error"
  local arn
  local endpoint_id
  local endpoint_state
  local deadline_epoch
  local remaining_seconds
  local sleep_seconds
  echo '[]' >"$output"
  : >"$errors"
  : >"$endpoint_evidence"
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
    | select(.type != "aws_vpc_endpoint")
    | select((.type | startswith("aws_cloudfront_") or startswith("aws_iam_")) | not)
    | .arn] | unique[]' "$created")

  while IFS=$'\t' read -r endpoint_id arn; do
    [[ -n "$endpoint_id" && -n "$arn" ]] || continue
    deadline_epoch="$(($(date +%s) + leftover_settle_timeout_seconds))"
    while :; do
      if aws "${aws_args[@]}" ec2 describe-vpc-endpoints --vpc-endpoint-ids "$endpoint_id" \
        >"$response" 2>"$endpoint_error"; then
        cat "$endpoint_error" >>"$errors"
        endpoint_state="$(jq -r --arg id "$endpoint_id" '.VpcEndpoints[]? | select(.VpcEndpointId == $id) | .State // empty' "$response")"
        jq -cn --arg id "$endpoint_id" --arg arn "$arn" --arg state "$endpoint_state" \
          '{id: $id, arn: $arn, state: (if $state == "" then "unknown" else $state end)}' \
          >>"$endpoint_evidence"
        if [[ "$endpoint_state" != "deleting" ]]; then
          jq -c --arg arn "$arn" '. + [$arn] | unique' "$output" >"$output.next"
          mv "$output.next" "$output"
          break
        fi
        remaining_seconds="$((deadline_epoch - $(date +%s)))"
        if ((remaining_seconds <= 0)); then
          jq -c --arg arn "$arn" '. + [$arn] | unique' "$output" >"$output.next"
          mv "$output.next" "$output"
          break
        fi
        sleep_seconds="$leftover_settle_retry_seconds"
        ((sleep_seconds <= remaining_seconds)) || sleep_seconds="$remaining_seconds"
        sleep "$sleep_seconds"
      else
        cat "$endpoint_error" >>"$errors"
        if grep -q 'InvalidVpcEndpointId.NotFound' "$endpoint_error"; then
          jq -cn --arg id "$endpoint_id" --arg arn "$arn" \
            '{id: $id, arn: $arn, state: "not-found"}' >>"$endpoint_evidence"
        else
          echo "WARNING: leftover sweep failed for $arn; check it by hand."
          jq -c --arg arn "$arn" '. + [$arn] | unique' "$output" >"$output.next"
          mv "$output.next" "$output"
        fi
        break
      fi
    done
  done < <(jq -r '.[]
    | select(.type == "aws_vpc_endpoint")
    | select(.id | type == "string" and length > 0)
    | select(.arn | type == "string" and length > 0)
    | [.id, .arn] | @tsv' "$created" | sort -u)
  rm -f "$response"
  rm -f "$endpoint_error"
  record_kms_deletions
  jq -r '.[] | "GLOBAL \(.arn // .id // .address)"' "$globals"
  jq -r '.[] | "LEFTOVER \(.)"' "$output"
}

teardown() {
  local status=$?
  local cleanup_failed=0
  [[ "$teardown_started" == false ]] || return "$status"
  teardown_started=true
  if ((status != 0)) && [[ "$keep_on_failure" == true ]]; then
    if [[ -n "$entry_pid" ]] && kill -0 "$entry_pid" 2>/dev/null; then
      kill "$entry_pid" || true
      wait "$entry_pid" || true
      entry_pid=""
    fi
    capture_failure_logs || true
    snapshot_teardown_resources || echo "WARNING: not every Terraform state could be recorded for the kept environment."
    save_resume_manifest
    echo "The failed proof environment was kept. Resume state: $evidence_dir/resume.json"
    return "$status"
  fi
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
      if TF_VAR_governance=null TF_VAR_runtime_environment="$runtime_environment_json" TF_DATA_DIR="$kit_data" terraform -chdir="$kit_root" apply -auto-approve -input=false -state="$kit_state" -var-file="$KIT_TFVARS" -var="name_prefix=$run_prefix_underscore"; then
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
      TF_VAR_governance=null TF_VAR_runtime_environment="$runtime_environment_json" TF_DATA_DIR="$kit_data" terraform -chdir="$kit_root" destroy -auto-approve -input=false -state="$kit_state" -var-file="$KIT_TFVARS" -var="name_prefix=$run_prefix_underscore" || cleanup_failed=1
    fi
    if [[ "$api_applied" == true ]]; then
      TF_DATA_DIR="$api_data" terraform -chdir="$api_root" destroy -auto-approve -input=false -state="$api_state" -var-file="$api_tfvars" || cleanup_failed=1
    fi
  } >"$evidence_dir/11-teardown.txt" 2>&1
  sweep_leftover_resources || echo "WARNING: leftover sweep failed; check the account by hand."
  if ((cleanup_failed)); then
    echo "LEFTOVER one or more proof stacks were not destroyed; inspect $evidence_dir/11-teardown.txt."
    status=1
  fi
  return "$status"
}

mark_resume_status() {
  local status="$1"
  jq --arg status "$status" '.status = $status' "$manifest_file" >"$manifest_file.tmp"
  chmod 600 "$manifest_file.tmp"
  mv "$manifest_file.tmp" "$manifest_file"
}

if [[ "$mode" == "teardown" ]]; then
  current_step=11
  teardown
  mark_resume_status torn-down
  echo "Kept proof environment teardown passed."
  exit 0
fi
trap teardown EXIT

if ((start_step <= 1)); then
current_step=1
evidence "${labels[0]}" "$evidence_dir/01-api.txt"
{
  TF_DATA_DIR="$api_data" terraform -chdir="$api_root" init -backend=false -input=false
  api_applied=true
  TF_DATA_DIR="$api_data" terraform -chdir="$api_root" apply -auto-approve -input=false -state="$api_state" -var-file="$api_tfvars"
  API_URL="$(TF_DATA_DIR="$api_data" terraform -chdir="$api_root" output -state="$api_state" -raw function_url)"
  enrollment_function="$(TF_DATA_DIR="$api_data" terraform -chdir="$api_root" output -state="$api_state" -raw private_enrollment_function_name)"
  aws "${aws_args[@]}" lambda invoke --function-name "$enrollment_function" --cli-binary-format raw-in-base64-out --payload '{}' "$evidence_dir/01-enrollment.json"
  jq -e '.success == true' "$evidence_dir/01-enrollment.json" >/dev/null
  render_backend_tfvars "$DISCOVERY_TFVARS" "$discovery_tfvars" "$API_URL"
} >"$evidence_dir/01-api.txt" 2>&1
backend_destroy_tfvars="$discovery_tfvars"
last_passed_step=1
fi

if ((start_step <= 2)); then
current_step=2
evidence "${labels[1]}" "$evidence_dir/02-kit.txt"
{
  TF_DATA_DIR="$kit_data" terraform -chdir="$kit_root" init -backend=false -input=false
  kit_applied=true
  TF_VAR_governance=null TF_VAR_runtime_environment="$runtime_environment_json" TF_DATA_DIR="$kit_data" terraform -chdir="$kit_root" apply -auto-approve -input=false -state="$kit_state" -var-file="$KIT_TFVARS" -var="name_prefix=$run_prefix_underscore"
  runtime_arn="$(TF_DATA_DIR="$kit_data" terraform -chdir="$kit_root" output -state="$kit_state" -raw runtime_arn)"
} >"$evidence_dir/02-kit.txt" 2>&1
if [[ -n "${KIT_RUNTIME_ARN-}" && "$KIT_RUNTIME_ARN" != "$runtime_arn" ]]; then
  echo "The configured Runtime ARN disagrees with the Runtime ARN produced by the kit." >&2
  exit 1
fi
last_passed_step=2
fi

if ((start_step <= 3)); then
current_step=3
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

render_backend_tfvars "$FULL_TFVARS" "$full_tfvars" "$API_URL" "$BACKEND_ID"

jq -e --arg backend "$BACKEND_ID" --arg runtime "$runtime_arn" --arg probe "$PROBE_TOOL" '
  def unbound:
    . == null or . == "" or (type == "string" and startswith("PLACEHOLDER_"));
  def replace_probe_placeholder:
    walk(if type == "string" and . == "PLACEHOLDER_NAMED_TOOL" then $probe else . end);
  select(
    type == "object" and
    (.backendRef | type == "object") and
    (.principal | type == "object") and
    (.principal.agentRef | type == "object")
  ) |
  replace_probe_placeholder |
  if ((.backendRef.id | unbound) or .backendRef.id == $backend) and
     ((.principal.agentRef.id | unbound) or .principal.agentRef.id == $runtime) then
    .backendRef.id = $backend |
    .principal.agentRef.id = $runtime |
    if ([.. | strings] | index($probe)) != null then .
    else error("The FlowGrant template must contain the named-tool placeholder.")
    end
  elif ((.backendRef.id | unbound) | not) and .backendRef.id != $backend then
    error("The FlowGrant backend ID disagrees with the backend ID produced by registration.")
  else
    error("The FlowGrant Runtime ARN disagrees with the Runtime ARN produced by the kit.")
  end
' "$FLOW_GRANT_TEMPLATE" >"$flow_grant_request"
last_passed_step=3
fi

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
      --body-file "$entry_request" \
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

    if [[ "$status_code" == 424 && "$error_type" == "RuntimeClientError" ]] &&
      jq -e '(.message? | strings) | test("^Received error \\([0-9]{3}\\) from runtime\\.")' \
        "$body_file" >/dev/null 2>&1; then
      write_readiness_summary "ready" "$attempt" "$elapsed_seconds" "$status_code" "$error_type"
      return 0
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
    --body-file "$entry_request" \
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

write_authority_wait_summary() {
  local status="$1"
  local attempts="$2"
  local elapsed_seconds="$3"
  local candidate_count="$4"
  jq -cn \
    --arg status "$status" \
    --argjson maximumAttempts "$authority_wait_max_attempts" \
    --argjson timeoutSeconds "$authority_wait_timeout_seconds" \
    --argjson attempts "$attempts" \
    --argjson elapsedSeconds "$elapsed_seconds" \
    --argjson candidateCount "$candidate_count" \
    '{status: $status, maximumAttempts: $maximumAttempts, timeoutSeconds: $timeoutSeconds,
      attempts: $attempts, elapsedSeconds: $elapsedSeconds, candidateCount: $candidateCount}' \
    >"$evidence_dir/08-authority-wait.json"
}

apply_full_backend() {
  local output="$1"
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
  } >"$output" 2>&1
  runtime_environment_json="$(jq -cn --arg gateway "$tool_gateway_url" --arg allowed "$ALLOWED_TOOL" --arg refused "$REFUSED_TOOL" '{
    HYPERSHELL_GATEWAY_URL: $gateway,
    HYPERSHELL_ALLOWED_TOOL: $allowed,
    HYPERSHELL_REFUSED_TOOL: $refused
  }')"
}

backend_reapplied=false
if [[ "$reapply_backend" == true ]]; then
  current_step=5
  governed_runtimes_json="$(jq -cn --arg arn "$runtime_arn" --arg endpoint "$GOVERNED_ENDPOINT_NAME" '[{arn: $arn, endpoint_name: $endpoint}]')"
  render_backend_tfvars "$FULL_TFVARS" "$full_tfvars" "$API_URL" "$BACKEND_ID"
  evidence "05 full-profile backend reapply" "$evidence_dir/05-backend-reapply.txt"
  apply_full_backend "$evidence_dir/05-backend-reapply.txt"
  backend_reapplied=true
fi

if ((start_step <= 4)); then
refresh_portal_headers
current_step=4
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
last_passed_step=4
fi

if ((start_step <= 5)); then
current_step=5
evidence "${labels[4]}" "$evidence_dir/05-backend.txt"
governed_runtimes_json="$(jq -cn --arg arn "$runtime_arn" --arg endpoint "$GOVERNED_ENDPOINT_NAME" '[{arn: $arn, endpoint_name: $endpoint}]')"
if [[ "$backend_reapplied" != true ]]; then
  apply_full_backend "$evidence_dir/05-backend.txt"
fi
  if [[ "$kit_closed" != true ]]; then
    probe_runtime_readiness
  fi
last_passed_step=5
fi

if ((start_step <= 6)); then
current_step=6
evidence "${labels[5]}" "$evidence_dir/06-closure.txt"
kit_closed=true
TF_VAR_governance="$closure_json" TF_VAR_runtime_environment="$runtime_environment_json" TF_DATA_DIR="$kit_data" terraform -chdir="$kit_root" apply -auto-approve -input=false -state="$kit_state" -var-file="$KIT_TFVARS" -var="name_prefix=$run_prefix_underscore" >"$evidence_dir/06-closure.txt" 2>&1
verify_direct_runtime_refusal
refresh_portal_headers
refresh_governed_inventory "$agent_id" "$runtime_arn"
last_passed_step=6
fi

if ((start_step <= 7)); then
current_step=7
evidence "${labels[6]}" "$evidence_dir/07-grant.json"
admission_token="$(<"$ADMISSION_BEARER_FILE")"
curl --fail-with-body --silent --show-error -X POST -H "Authorization: Bearer $admission_token" -H 'Content-Type: application/json' -H "Idempotency-Key: slice-1-$BACKEND_ID" --data-binary "@$flow_grant_request" "${API_URL%/}/api/v1/authority/flow-grants" >"$evidence_dir/07-grant.json"
aws "${aws_args[@]}" --output json lambda invoke --function-name "$GOVERNOR_RENEWAL_FUNCTION" --cli-binary-format raw-in-base64-out --payload '{}' "$evidence_dir/07-sync.json" >"$evidence_dir/07-sync.txt"
if jq -e 'has("FunctionError")' "$evidence_dir/07-sync.txt" >/dev/null; then
  echo "The step 07 authority sync function returned an application error; see 07-sync.txt and 07-sync.json." >&2
  exit 1
fi
last_passed_step=7
fi

if ((start_step <= 8)); then
current_step=8
evidence "${labels[7]}" "$evidence_dir/08-entry-body.json"
entry_started_epoch="$(date +%s)"
authority_deadline_epoch="$((entry_started_epoch + authority_wait_timeout_seconds))"
authority_attempt=0
authority_candidate_count=0
: >"$evidence_dir/08-authority-attempts.jsonl"
jq -cn \
  --arg runtime "$runtime_arn" \
  --argjson startedAt "$entry_started_epoch" \
  '{
    ":runtime": {S: $runtime},
    ":started": {N: ($startedAt | tostring)},
    ":admitted": {S: "admitted"},
    ":running": {S: "running"}
  }' >"$evidence_dir/08-authority-values.json"
jq -cn '{"#state": "state"}' >"$evidence_dir/08-authority-names.json"
python3 "$script_dir/caller.py" invoke --region "$AWS_REGION" --entry-arn "$ENTRY_GATEWAY_ARN" --entry-url "$ENTRY_GATEWAY_URL" --invocation-path "$invocation_path" --body-file "$entry_request" --headers-file "$evidence_dir/08-entry-headers.json" --output "$evidence_dir/08-entry-body.json" &
entry_pid=$!
run_id=""
while ((authority_attempt < authority_wait_max_attempts)) &&
  (($(date +%s) < authority_deadline_epoch)); do
  if ! kill -0 "$entry_pid" 2>/dev/null; then
    wait "$entry_pid"
    echo "The governed entry invocation ended before holding run authority." >&2
    exit 1
  fi
  authority_attempt=$((authority_attempt + 1))
  aws "${aws_args[@]}" dynamodb scan \
    --table-name "$AUTHORITY_TABLE" \
    --consistent-read \
    --projection-expression 'run_id,runtime_arn,#state,created_at' \
    --filter-expression 'runtime_arn = :runtime AND created_at >= :started AND (#state = :admitted OR #state = :running)' \
    --expression-attribute-names "file://$evidence_dir/08-authority-names.json" \
    --expression-attribute-values "file://$evidence_dir/08-authority-values.json" \
    >"$evidence_dir/08-authority-scan.json"
  jq -c --arg runtime "$runtime_arn" --argjson startedAt "$entry_started_epoch" '[
    .Items[]?
    | select(.runtime_arn.S == $runtime)
    | select((.created_at.N? // "0" | tonumber) >= $startedAt)
    | select(.state.S == "admitted" or .state.S == "running")
    | select(.run_id.S | type == "string" and length > 0)
  ]' "$evidence_dir/08-authority-scan.json" >"$evidence_dir/08-authority-candidates.json"
  authority_candidate_count="$(jq -r 'length' "$evidence_dir/08-authority-candidates.json")"
  authority_elapsed_seconds="$(($(date +%s) - entry_started_epoch))"
  jq -cn \
    --argjson attempt "$authority_attempt" \
    --argjson elapsedSeconds "$authority_elapsed_seconds" \
    --argjson candidateCount "$authority_candidate_count" \
    '{attempt: $attempt, elapsedSeconds: $elapsedSeconds, candidateCount: $candidateCount}' \
    >>"$evidence_dir/08-authority-attempts.jsonl"
  if ((authority_candidate_count == 1)); then
    run_id="$(jq -r '.[0].run_id.S' "$evidence_dir/08-authority-candidates.json")"
    write_authority_wait_summary matched "$authority_attempt" "$authority_elapsed_seconds" "$authority_candidate_count"
    break
  fi
  if ((authority_candidate_count > 1)); then
    write_authority_wait_summary ambiguous "$authority_attempt" "$authority_elapsed_seconds" "$authority_candidate_count"
    echo "Step 08 found more than one admitted or running authority created for this invocation window." >&2
    exit 1
  fi
  authority_remaining_seconds="$((authority_deadline_epoch - $(date +%s)))"
  ((authority_attempt < authority_wait_max_attempts && authority_remaining_seconds > 0)) || break
  authority_sleep_seconds="$authority_wait_retry_seconds"
  ((authority_sleep_seconds <= authority_remaining_seconds)) || authority_sleep_seconds="$authority_remaining_seconds"
  sleep "$authority_sleep_seconds"
done
if [[ -z "$run_id" ]]; then
  authority_elapsed_seconds="$(($(date +%s) - entry_started_epoch))"
  write_authority_wait_summary not-found "$authority_attempt" "$authority_elapsed_seconds" "$authority_candidate_count"
  echo "Step 08 did not find this invocation's admitted or running authority after $authority_attempt attempts within ${authority_wait_timeout_seconds} seconds; see 08-authority-wait.json." >&2
  exit 1
fi
printf '%s' "$run_id" >"$evidence_dir/08-run-id.txt"

sleep "$CANCEL_AFTER_SECONDS"
current_step=9
evidence "${labels[8]}" "$evidence_dir/09-cancel.json"
python3 "$script_dir/caller.py" cancel --region "$AWS_REGION" --run-api-url "$CANCEL_URL" --run-id "$run_id" --headers-file "$evidence_dir/09-cancel-headers.json" --output "$evidence_dir/09-cancel.json"
jq -e '.state == "cancelled"' "$evidence_dir/09-cancel.json" >/dev/null
wait "$entry_pid"
entry_pid=""
runtime_session_id="$(jq -er '.["x-amzn-bedrock-agentcore-runtime-session-id"][0]' "$evidence_dir/08-entry-headers.json")"
printf '%s' "$runtime_session_id" >"$evidence_dir/08-runtime-session-id.txt"

current_step=10
evidence "${labels[9]}" "$evidence_dir/10-decisions.json"
jq -e --arg tool "$PROBE_TOOL" '
  .result.calls
  | select(length > 1 and all(.toolName == $tool))
  | map(.decision) as $decisions
  | ($decisions | index("allowed")) as $allowed
  | ($decisions | index("refused")) as $refused
  | select($allowed != null and $refused != null and $allowed < $refused)
' "$evidence_dir/08-entry-body.json" >"$evidence_dir/10-decisions.json"
last_passed_step=10
fi

teardown
trap - EXIT
if [[ "$mode" == "resume" ]]; then
  mark_resume_status torn-down
  echo "Slice-1 resumed iteration passed. Evidence remains only in $evidence_dir."
else
  echo "Slice-1 live proof passed. Evidence remains only in $evidence_dir."
fi
