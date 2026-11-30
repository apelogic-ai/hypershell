#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "usage: $0 [--profile PROFILE] --region REGION --api-url URL --governor-function FUNCTION --run-id ID --attempt-id ID --current-step ID --step-name NAME --policy-snapshot-id ID --run-token-file FILE --flow-grant-file FILE --allowed-tool NAME --refused-tool NAME" >&2
  exit 2
}

profile=""
region=""
api_url=""
governor_function=""
run_id=""
attempt_id=""
current_step=""
step_name=""
policy_snapshot_id=""
run_token_file=""
flow_grant_file=""
allowed_tool=""
refused_tool=""

while (($#)); do
  case "$1" in
    --profile) profile="${2-}"; shift 2 ;;
    --region) region="${2-}"; shift 2 ;;
    --api-url) api_url="${2-}"; shift 2 ;;
    --governor-function) governor_function="${2-}"; shift 2 ;;
    --run-id) run_id="${2-}"; shift 2 ;;
    --attempt-id) attempt_id="${2-}"; shift 2 ;;
    --current-step) current_step="${2-}"; shift 2 ;;
    --step-name) step_name="${2-}"; shift 2 ;;
    --policy-snapshot-id) policy_snapshot_id="${2-}"; shift 2 ;;
    --run-token-file) run_token_file="${2-}"; shift 2 ;;
    --flow-grant-file) flow_grant_file="${2-}"; shift 2 ;;
    --allowed-tool) allowed_tool="${2-}"; shift 2 ;;
    --refused-tool) refused_tool="${2-}"; shift 2 ;;
    *) usage ;;
  esac
done

for value in "$region" "$api_url" "$governor_function" "$run_id" "$attempt_id" "$current_step" "$step_name" "$policy_snapshot_id" "$run_token_file" "$flow_grant_file" "$allowed_tool" "$refused_tool"; do
  [[ -n "$value" ]] || usage
done
[[ -f "$run_token_file" && -f "$flow_grant_file" ]] || usage
command -v aws >/dev/null
command -v jq >/dev/null

aws_args=()
[[ -z "$profile" ]] || aws_args+=(--profile "$profile")
aws_args+=(--region "$region")

configured_api_url="$(aws "${aws_args[@]}" lambda get-function-configuration \
  --function-name "$governor_function" \
  --query 'Environment.Variables.HYPERSHELL_API_URL' \
  --output text)"
if [[ "$configured_api_url" != "$api_url" ]]; then
  echo "The deployed Governor is configured for a different API URL." >&2
  exit 1
fi

work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
input_file="$work_dir/input.json"
output_file="$work_dir/output.json"
metadata_file="$work_dir/invoke.json"

jq -n \
  --arg run_id "$run_id" \
  --arg attempt_id "$attempt_id" \
  --arg current_step "$current_step" \
  --arg step_name "$step_name" \
  --arg policy_snapshot_id "$policy_snapshot_id" \
  --rawfile run_token "$run_token_file" \
  --slurpfile flow_grant "$flow_grant_file" \
  '{
    runId: $run_id,
    runToken: ($run_token | gsub("[\\r\\n]"; "")),
    currentStep: $current_step,
    flowGrant: $flow_grant[0],
    payload: {
      attemptId: $attempt_id,
      policySnapshotRef: {id: $policy_snapshot_id},
      stepId: $current_step,
      stepName: $step_name
    }
  }' >"$input_file"

aws "${aws_args[@]}" lambda invoke \
  --function-name "$governor_function" \
  --cli-binary-format raw-in-base64-out \
  --payload "fileb://$input_file" \
  "$output_file" >"$metadata_file"

if jq -e '.FunctionError != null' "$metadata_file" >/dev/null; then
  echo "The Governor invocation failed." >&2
  exit 1
fi

jq -e \
  --arg run_id "$run_id" \
  --arg attempt_id "$attempt_id" \
  --arg allowed_tool "$allowed_tool" \
  --arg refused_tool "$refused_tool" '
    .runId == $run_id and
    .result.attemptId == $attempt_id and
    (.result.events | length) == 3 and
    .result.events[0].eventType == "step" and
    .result.events[0].payload.phase == "completed" and
    .result.events[1].eventType == "toolCall" and
    .result.events[1].payload.toolName == $allowed_tool and
    .result.events[1].payload.decision.effect == "allow" and
    .result.events[1].payload.outcome.status == "succeeded" and
    (.result.events[1].payload.outcome.outputRef | type) == "string" and
    (.result.events[1].payload.outcome.outputRef | length) > 0 and
    .result.events[2].eventType == "toolCall" and
    .result.events[2].payload.toolName == $refused_tool and
    .result.events[2].payload.decision.effect == "deny" and
    .result.events[2].payload.outcome.status == "notExecuted" and
    (.result.events[2].payload.outcome | has("outputRef") | not)
  ' "$output_file" >/dev/null

echo "Governed-loop exit passed: synchronous evidence proves the allowed tool reached the target, the refused tool did not, and the API accepted the run events."
