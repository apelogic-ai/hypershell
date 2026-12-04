import json
import os
import pathlib
import re
import shutil
import subprocess
import tempfile
import time
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "deploy" / "live-proof" / "slice-1.sh"


class SliceOneProofTests(unittest.TestCase):
    def run_stubbed_live_proof(
        self,
        *,
        fail_backend_destroy=False,
        fail_kit_destroy=False,
        fail_closure_apply=False,
        fail_flow_grant=False,
        fail_sync_function_error=False,
        fail_discovery_function_error=False,
        fail_log_fetch=False,
        fail_protection_disable=False,
        without_firewall_association=False,
        fail_tag_sweep=False,
        leftover_resources=False,
        delayed_log_events=False,
        capture_evidence=False,
        capture_timeout_seconds=None,
        capture_retry_seconds=None,
        expected_backend_id=None,
        expected_runtime_arn=None,
        expire_portal_token_after_phase=False,
        stale_discovery_attempts=0,
        discovery_never_converges=False,
        discovery_max_attempts="3",
        discovery_timeout_seconds="5",
        discovery_retry_seconds="1",
        readiness_cold_start_attempts=1,
        readiness_never_ready=False,
        readiness_nonretryable=False,
        readiness_non_json=False,
        readiness_max_attempts="3",
        readiness_timeout_seconds="5",
        readiness_retry_seconds="1",
        stale_authority_attempts=0,
        authority_never_matches=False,
        ambiguous_authority=False,
        authority_wait_max_attempts="3",
        authority_wait_timeout_seconds="5",
        authority_wait_retry_seconds="1",
        post_closure_status=403,
        post_closure_error_type="AccessDeniedException",
        keep_on_failure=False,
        resume_after_failure=False,
        teardown_after_failure=False,
        resume_mutation=None,
        reapply_backend_after_failure=False,
        fail_backend_reapply=False,
        refresh_backend_artifact=False,
        run_prefix="proof-a",
        vpc_endpoint_state="not-found",
        leftover_settle_timeout_seconds="2",
        leftover_settle_retry_seconds="1",
        missing_botocore=False,
        full_backend_id="PLACEHOLDER_BACKEND_ID",
        grant_backend_id="PLACEHOLDER_BACKEND_ID",
        grant_runtime_arn="PLACEHOLDER_RUNTIME_ARN",
    ):
        with tempfile.TemporaryDirectory() as temporary:
            root = pathlib.Path(temporary)
            bin_dir = root / "bin"
            bin_dir.mkdir()
            log = root / "commands.log"
            closure_attempt = root / "closure-attempt"
            closure_applied = root / "closure-applied"
            readiness_count = root / "readiness-count"
            inventory_count = root / "inventory-count"
            discovery_request_count = root / "discovery-request-count"
            authority_scan_count = root / "authority-scan-count"
            log_fetch_seen = root / "log-fetch-seen"
            cancel_seen = root / "cancel-seen"
            portal_token_count = root / "portal-token-count"
            api_destroyed = root / "api-destroyed"
            kit_destroyed = root / "kit-destroyed"
            backend_destroyed = root / "backend-destroyed"
            vpc_endpoint_describe_count = root / "vpc-endpoint-describe-count"

            terraform = bin_dir / "terraform"
            terraform.write_text(
                """#!/bin/sh
set -eu
printf 'terraform governance=%s %s\\n' "${TF_VAR_governance-unset}" "$*" >>"$STUB_LOG"
case "$*" in
  *" destroy "*) printf 'terraform destroy-region=%s %s\\n' "${AWS_REGION-unset}" "$*" >>"$STUB_LOG" ;;
esac
state_path=''
for argument in "$@"; do
  case "$argument" in -state=*) state_path="${argument#-state=}" ;; esac
done
if [ -n "$state_path" ] && echo "$*" | grep -q ' apply ' && [ ! -e "$state_path" ]; then
  state_name="$(basename "$state_path" .tfstate)"
  printf '{"version":4,"serial":1,"lineage":"%s"}' "$state_name" >"$state_path"
fi
case "$*" in
  *"agentcore apply"*"/full.tfvars.json"*)
    for argument in "$@"; do
      case "$argument" in -var-file=*) printf 'full-tfvars %s\\n' "$(cat "${argument#-var-file=}")" >>"$STUB_LOG" ;; esac
    done
    ;;
esac
if [ "${FAIL_BACKEND_REAPPLY-0}" = 1 ] &&
   echo "$*" | grep -q 'agentcore apply' &&
   echo "$*" | grep -q '/full.tfvars.json'; then
  exit 48
fi
case "$*" in
  *"show -json"*"api.tfstate")
    if [ -e "$API_DESTROYED" ]; then echo '{"values":{"root_module":{"resources":[]}}}'; else echo '{"values":{"root_module":{"resources":[{"address":"aws_cloudwatch_log_group.api","mode":"managed","type":"aws_cloudwatch_log_group","values":{"name":"/aws/lambda/proof-api","arn":"arn:aws:logs:us-east-1:111122223333:log-group:/aws/lambda/proof-api","tags":{"Service":"proof"}}},{"address":"aws_cloudwatch_log_group.private_enrollment","mode":"managed","type":"aws_cloudwatch_log_group","values":{"name":"/aws/lambda/proof-enrollment","arn":"arn:aws:logs:us-east-1:111122223333:log-group:/aws/lambda/proof-enrollment","tags":{"Service":"proof"}}}]}}}'; fi
    ;;
  *"show -json"*"kit.tfstate")
    if [ -e "$KIT_DESTROYED" ]; then echo '{"values":{"root_module":{"resources":[]}}}'; else echo '{"values":{"root_module":{"child_modules":[{"resources":[{"type":"aws_bedrockagentcore_agent_runtime","values":{"agent_runtime_name":"proof_runtime"}}]}]}}}'; fi
    ;;
  *"show -json"*"agentcore.tfstate")
    if [ -e "$BACKEND_DESTROYED" ]; then
      echo '{"values":{"root_module":{"resources":[]}}}'
    else
      if [ "${WITHOUT_FIREWALL_ASSOCIATION-0}" = 1 ]; then association=''; else association='{"type":"aws_route53_resolver_firewall_rule_group_association","values":{"id":"rslvr-frgassoc-proof"}},'; fi
      echo '{"values":{"root_module":{"resources":['"$association"'{"address":"aws_vpc_endpoint.logs","mode":"managed","type":"aws_vpc_endpoint","values":{"arn":"arn:aws:ec2:us-east-1:111122223333:vpc-endpoint/vpce-0123456789abcdef0","id":"vpce-0123456789abcdef0","tags":{"Service":"proof"}}},{"address":"aws_cloudwatch_log_group.governor","mode":"managed","type":"aws_cloudwatch_log_group","values":{"name":"/aws/lambda/proof-governor"}},{"type":"aws_cloudwatch_log_group","values":{"name":"/aws/lambda/proof-renewal"}},{"type":"aws_cloudwatch_log_group","values":{"name":"/aws/lambda/proof-interceptor"}},{"type":"aws_cloudwatch_log_group","values":{"name":"/aws/lambda/proof-admission"}},{"type":"aws_cloudwatch_log_group","values":{"name":"/aws/lambda/proof-cancel"}},{"type":"aws_cloudwatch_log_group","values":{"name":"/aws/lambda/proof-tool"}},{"address":"aws_dynamodb_table.authority","mode":"managed","type":"aws_dynamodb_table","values":{"arn":"arn:aws:dynamodb:us-east-1:111122223333:table/proof-authority","tags":{"Service":"proof"}}},{"address":"aws_kms_key.run_token[0]","mode":"managed","type":"aws_kms_key","values":{"arn":"arn:aws:kms:us-east-1:111122223333:key/00000000-0000-4000-8000-000000000000","tags":{"Service":"proof"}}},{"address":"aws_cloudfront_distribution.run_token_issuer[0]","mode":"managed","type":"aws_cloudfront_distribution","values":{"arn":"arn:aws:cloudfront::111122223333:distribution/EXAMPLE","tags":{"Service":"proof"}}}]}}}'
    fi
    ;;
  *" output "*" -raw function_url") echo 'https://api.example.invalid' ;;
  *" output "*" -raw private_enrollment_function_name") echo 'enrollment' ;;
  *" output "*" -raw runtime_arn") echo 'arn:example:runtime' ;;
  *" output "*" -raw governor_function_name") echo 'governor' ;;
  *" output "*" -raw governor_renewal_function_name") echo 'renewal' ;;
  *" output "*" -json runtime_closure_configuration") echo '{}' ;;
  *" output "*" -raw gateway_url") echo 'https://tools.example.invalid' ;;
  *" output "*" -raw entry_gateway_arn") echo 'arn:example:gateway' ;;
  *" output "*" -raw entry_gateway_url") echo 'https://entry.example.invalid' ;;
  *" output "*" -raw cancel_function_url") echo 'https://cancel.example.invalid' ;;
  *" output "*" -raw authority_table_name") echo 'authority' ;;
  *" output "*" -json governed_runtime_targets") echo '{"arn:example:runtime":{"invocation_path":"/invoke"}}' ;;
esac
if [ "${TF_VAR_governance-unset}" = '{}' ] && echo "$*" | grep -q ' apply '; then
  : >"$CLOSURE_APPLIED"
  if [ "${FAIL_CLOSURE_APPLY-0}" = 1 ] && [ ! -e "$CLOSURE_ATTEMPT" ]; then
      : >"$CLOSURE_ATTEMPT"
      exit 41
  fi
fi
if [ "${FAIL_BACKEND_DESTROY-0}" = 1 ] && echo "$*" | grep -q 'agentcore destroy'; then
  exit 42
fi
if [ "${FAIL_KIT_DESTROY-0}" = 1 ] && echo "$*" | grep -q 'live-proof/kit destroy'; then
  exit 43
fi
case "$*" in
  *"agentcore destroy"*) : >"$BACKEND_DESTROYED" ;;
  *"live-proof/kit destroy"*) : >"$KIT_DESTROYED" ;;
  *"deploy/api destroy"*) : >"$API_DESTROYED" ;;
esac
""",
                encoding="utf-8",
            )
            terraform.chmod(0o755)

            aws = bin_dir / "aws"
            aws.write_text(
                """#!/bin/sh
set -eu
printf 'aws %s\\n' "$*" >>"$STUB_LOG"
for last in "$@"; do :; done
case "$*" in
  *"sts get-caller-identity"*) echo "$CURRENT_ACCOUNT_ID" ;;
  *"logs describe-log-groups"*) echo '{"logGroups":[{"logGroupName":"/aws/bedrock-agentcore/runtimes/proof_runtime-1/DEFAULT"}]}' ;;
  *"logs filter-log-events"*)
    [ "${FAIL_LOG_FETCH-0}" != 1 ] || exit 43
    log_group=''
    previous=''
    for argument in "$@"; do
      [ "$previous" != --log-group-name ] || log_group="$argument"
      previous="$argument"
    done
    if [ "${DELAY_LOG_EVENTS-0}" = 1 ] && ! grep -Fqx "$log_group" "$LOG_FETCH_SEEN" 2>/dev/null; then
      printf '%s\n' "$log_group" >>"$LOG_FETCH_SEEN"
      echo '{"events":[]}'
    else
      echo '{"events":[{"logStreamName":"proof-stream","message":"ready"}]}'
    fi
    ;;
  *"dynamodb scan"*)
    count=0
    [ ! -e "$AUTHORITY_SCAN_COUNT" ] || count="$(cat "$AUTHORITY_SCAN_COUNT")"
    count=$((count + 1))
    printf '%s' "$count" >"$AUTHORITY_SCAN_COUNT"
    if [ "${AUTHORITY_NEVER_MATCHES-0}" = 1 ]; then
      echo '{"Items":[]}'
    elif [ "${AMBIGUOUS_AUTHORITY-0}" = 1 ]; then
      now="$(date +%s)"
      echo '{"Items":[{"run_id":{"S":"run-1"},"runtime_arn":{"S":"arn:example:runtime"},"state":{"S":"admitted"},"created_at":{"N":"'"$now"'"}},{"run_id":{"S":"run-2"},"runtime_arn":{"S":"arn:example:runtime"},"state":{"S":"running"},"created_at":{"N":"'"$now"'"}}]}'
    elif [ "$count" -le "${STALE_AUTHORITY_ATTEMPTS-0}" ]; then
      echo '{"Items":[{"run_id":{"S":"stale-run"},"runtime_arn":{"S":"arn:example:runtime"},"state":{"S":"admitted"},"created_at":{"N":"0"}}]}'
    else
      echo '{"Items":[{"run_id":{"S":"run-1"},"runtime_arn":{"S":"arn:example:runtime"},"state":{"S":"admitted"},"created_at":{"N":"'"$(date +%s)"'"}}]}'
    fi
    ;;
  *"route53resolver update-firewall-rule-group-association"*)
    [ "${FAIL_PROTECTION_DISABLE-0}" != 1 ] || exit 46
    echo '{"FirewallRuleGroupAssociation":{"Status":"UPDATING","MutationProtection":"DISABLED"}}'
    ;;
  *"route53resolver get-firewall-rule-group-association"*) echo '{"FirewallRuleGroupAssociation":{"Status":"COMPLETE","MutationProtection":"DISABLED"}}' ;;
  *"ec2 describe-vpc-endpoints"*)
    count=0
    [ ! -e "$VPC_ENDPOINT_DESCRIBE_COUNT" ] || count="$(cat "$VPC_ENDPOINT_DESCRIBE_COUNT")"
    count=$((count + 1))
    printf '%s' "$count" >"$VPC_ENDPOINT_DESCRIBE_COUNT"
    if [ "$VPC_ENDPOINT_STATE" = available ]; then
      echo '{"VpcEndpoints":[{"VpcEndpointId":"vpce-0123456789abcdef0","State":"available"}]}'
    elif [ "$VPC_ENDPOINT_STATE" = deleting ]; then
      echo '{"VpcEndpoints":[{"VpcEndpointId":"vpce-0123456789abcdef0","State":"deleting"}]}'
    elif [ "$VPC_ENDPOINT_STATE" = gone-after-deleting ] && [ "$count" = 1 ]; then
      echo '{"VpcEndpoints":[{"VpcEndpointId":"vpce-0123456789abcdef0","State":"deleting"}]}'
    else
      echo 'InvalidVpcEndpointId.NotFound' >&2
      exit 255
    fi
    ;;
  *"resourcegroupstaggingapi get-resources"*)
    [ "${FAIL_TAG_SWEEP-0}" != 1 ] || exit 45
    if [ "${LEFTOVER_RESOURCES-0}" = 1 ] && echo "$*" | grep -q 'arn:aws:dynamodb:us-east-1:111122223333:table/proof-authority'; then
      echo '{"ResourceTagMappingList":[{"ResourceARN":"arn:aws:dynamodb:us-east-1:111122223333:table/proof-authority","Tags":[{"Key":"Service","Value":"proof"}]}]}'
    else
      echo '{"ResourceTagMappingList":[]}'
    fi
    ;;
  *"kms describe-key"*) echo '{"KeyMetadata":{"Arn":"arn:aws:kms:us-east-1:111122223333:key/00000000-0000-4000-8000-000000000000","KeyState":"PendingDeletion","DeletionDate":"2026-12-09T00:00:00Z"}}' ;;
  *"01-enrollment.json") echo '{"success":true}' >"$last" ;;
  *"03-registration.json") echo '{"backendId":"backend-produced"}' >"$last" ;;
  *"06-discovery.json")
    if [ "${FAIL_DISCOVERY_FUNCTION_ERROR-0}" = 1 ]; then
      echo '{"errorMessage":"discovery failed"}' >"$last"
      echo '{"StatusCode":200,"FunctionError":"Unhandled"}'
    else
      echo 'null' >"$last"
      echo '{"StatusCode":200}'
    fi
    ;;
  *"07-sync.json")
    if [ "${FAIL_SYNC_FUNCTION_ERROR-0}" = 1 ]; then
      echo '{"errorMessage":"sync failed"}' >"$last"
      echo '{"StatusCode":200,"FunctionError":"Unhandled"}'
    else
      echo '{}' >"$last"
      echo '{"StatusCode":200}'
    fi
    ;;
  *"lambda invoke"*) echo '{}' >"$last" ;;
esac
""",
                encoding="utf-8",
            )
            aws.chmod(0o755)

            curl = bin_dir / "curl"
            curl.write_text(
                """#!/bin/sh
set -eu
printf 'curl %s\\n' "$*" >>"$STUB_LOG"
case "$*" in
  *"/api/v1/auth/token"*)
    count=0
    [ ! -e "$PORTAL_TOKEN_COUNT" ] || count="$(cat "$PORTAL_TOKEN_COUNT")"
    count=$((count + 1))
    printf '%s' "$count" >"$PORTAL_TOKEN_COUNT"
    echo '{"access_token":"token-'"$count"'","expires_in":300}'
    ;;
  *"-X POST"*"/api/v1/backends/backend-produced/discovery-requests")
    count=0
    [ ! -e "$DISCOVERY_REQUEST_COUNT" ] || count="$(cat "$DISCOVERY_REQUEST_COUNT")"
    count=$((count + 1))
    printf '%s' "$count" >"$DISCOVERY_REQUEST_COUNT"
    echo '{"requestId":"request-'"$count"'","status":"pending"}'
    ;;
  *"/api/v1/backends/backend-produced/discovery-requests/request-"*)
    echo '{"requestId":"request","status":"done"}'
    ;;
  *"/api/v1/backends") echo '{"items":[]}' ;;
  *"/api/v1/agents/agent")
    if [ "${EXPIRE_PORTAL_TOKEN_AFTER_PHASE-0}" = 1 ] && [ -e "$INVENTORY_COUNT" ] && ! echo "$*" | grep -q 'Authorization: Bearer token-2'; then
      exit 47
    fi
    requests=0
    [ ! -e "$DISCOVERY_REQUEST_COUNT" ] || requests="$(cat "$DISCOVERY_REQUEST_COUNT")"
    if [ -e "$INVENTORY_COUNT" ] &&
       [ "${DISCOVERY_NEVER_CONVERGES-0}" != 1 ] &&
       [ "$requests" -gt "${STALE_DISCOVERY_ATTEMPTS-0}" ]; then
      echo '{"runtimes":[{"agentRuntimeArn":"arn:example:runtime","authorizerType":"CUSTOM_JWT","executionRoleArn":"arn:example:role","network":{"mode":"VPC"},"resourcePolicy":{"callerRestricted":true},"governanceState":"governed","governanceGaps":[]}],"gateways":[{"targets":[{"targetType":"PASSTHROUGH","detail":{"kind":"HTTP_ENDPOINT","runtimeArn":"arn:example:runtime"}}]}],"credentialProviders":[],"inferenceAccess":[{"executionRoleArn":"arn:example:role","resources":[{"effect":"ALLOW"}]}],"memories":[],"codeInterpreters":[],"browsers":[],"findings":[]}'
    else
      : >"$INVENTORY_COUNT"
      echo '{"runtimes":[{"agentRuntimeArn":"arn:example:runtime","authorizerType":"IAM","executionRoleArn":"arn:example:role","network":{"mode":"PUBLIC"},"resourcePolicy":{"callerRestricted":false},"governanceState":"ungoverned","governanceGaps":[{"kind":"entry-boundary","summary":"The entry boundary is incomplete.","evidence":{"callerRestricted":false}}]}],"gateways":[],"credentialProviders":[],"inferenceAccess":[{"executionRoleArn":"arn:example:role","resources":[{"effect":"ALLOW"}]}],"memories":[],"codeInterpreters":[],"browsers":[],"findings":[{}]}'
    fi
    ;;
  *"/api/v1/agents") echo '{"items":[{"agentRuntimeArn":"arn:example:runtime","agentRuntimeId":"agent"}]}' ;;
  *"/api/v1/authority/flow-grants")
    [ "${FAIL_FLOW_GRANT-0}" != 1 ] || exit 44
    for argument in "$@"; do
      case "$argument" in @*) printf 'flow-grant %s\\n' "$(cat "${argument#@}")" >>"$STUB_LOG" ;; esac
    done
    echo '{}'
    ;;
esac
""",
                encoding="utf-8",
            )
            curl.chmod(0o755)

            python = bin_dir / "python3"
            python.write_text(
                """#!/bin/sh
set -eu
printf 'python3 %s\\n' "$*" >>"$STUB_LOG"
if [ "${1-}" = -c ] && [ "${2-}" = 'import botocore' ]; then
  [ "${MISSING_BOTOCORE-0}" != 1 ] || exit 1
elif [ "${1-}" = - ]; then
  echo 'Y2xpZW50OnNlY3JldA=='
elif [ "${2-}" = runtime ]; then
  output=''
  headers=''
  status_file=''
  previous=''
  for argument in "$@"; do
    [ "$previous" != --output ] || output="$argument"
    [ "$previous" != --headers-file ] || headers="$argument"
    [ "$previous" != --status-file ] || status_file="$argument"
    previous="$argument"
  done
  if [ -e "$CLOSURE_APPLIED" ]; then
    status="$POST_CLOSURE_STATUS"
    error_type="$POST_CLOSURE_ERROR_TYPE"
    body='{"message":"The runtime request was refused."}'
  else
    count=0
    [ ! -e "$READINESS_COUNT" ] || count="$(cat "$READINESS_COUNT")"
    count=$((count + 1))
    printf '%s' "$count" >"$READINESS_COUNT"
    if [ "${READINESS_NON_JSON-0}" = 1 ]; then
      status=503
      error_type=ServiceUnavailableException
      body='<html>Service Unavailable</html>'
    elif [ "${READINESS_NON_RETRYABLE-0}" = 1 ]; then
      status=500
      error_type=InternalServerException
      body='{"message":"The Runtime request failed."}'
    elif [ "${READINESS_NEVER_READY-0}" = 1 ] || [ "$count" -le "${READINESS_COLD_START_ATTEMPTS-0}" ]; then
      status=424
      error_type=RuntimeClientError
      body='{"message":"Runtime health check failed or timed out."}'
    else
      status=424
      error_type=RuntimeClientError
      body='{"message":"Received error (400) from runtime. Please check your CloudWatch logs for more information."}'
    fi
  fi
  printf '%s' "$status" >"$status_file"
  printf '%s' "$body" >"$output"
  printf '%s' '{"content-type":["application/json"]' >"$headers"
  [ -z "$error_type" ] || printf ',"x-amzn-errortype":["%s"]' "$error_type" >>"$headers"
  printf '%s' '}' >>"$headers"
elif [ "${2-}" = invoke ] || [ "${2-}" = cancel ]; then
  output=''
  headers=''
  previous=''
  for argument in "$@"; do
    [ "$previous" != --output ] || output="$argument"
    [ "$previous" != --headers-file ] || headers="$argument"
    previous="$argument"
  done
  if [ "${2-}" = cancel ]; then
    : >"$CANCEL_SEEN"
    printf '%s' '{"state":"cancelled"}' >"$output"
  else
    # A real governed invocation keeps running until it is cancelled; returning at once races the
    # harness check that the invocation is still alive while it waits for run authority.
    waited=0
    while [ ! -e "$CANCEL_SEEN" ] && [ "$waited" -lt 100 ]; do
      sleep 0.1
      waited=$((waited + 1))
    done
    printf '%s' '{"x-amzn-bedrock-agentcore-runtime-session-id":["provider-session-1"]}' >"$headers"
    printf '{"attemptId":"attempt-1","calls":[{"toolName":"%s","decision":"allowed"},{"toolName":"%s","decision":"refused"}]}' "$EXPECTED_PROBE_TOOL" "$EXPECTED_PROBE_TOOL" >"$output"
  fi
fi
""",
                encoding="utf-8",
            )
            python.chmod(0o755)

            files = {}
            for name, content in {
                "api.tfvars.json": json.dumps(
                    {
                        "names": {"function": "legacy-api"},
                        "managed_egress": {
                            "eip_name": "legacy-ip",
                            "nat_gateway_name": "legacy-nat",
                            "route_table_name": "legacy-routes",
                            "private_subnets": [
                                {"name": "legacy-a"},
                                {"name": "legacy-b"},
                            ],
                        },
                        "tags": {"Service": "proof"},
                    }
                ),
                "discovery.tfvars.json": '{"handler_contract":{},"names":{"governor_function":"legacy-governor"},"tags":{"Service":"proof"}}',
                "full.tfvars.json": json.dumps(
                    {
                        "handler_contract": {"backend_id": full_backend_id},
                        "governor_artifact": {"source_code_hash": "old-artifact"},
                        "names": {"governor_function": "legacy-governor"},
                        "private_network": {
                            "names": {"runtime_boundary_policy": "legacy-boundary"}
                        },
                        "tools": [
                            {"name": "PLACEHOLDER_ALLOWED_TOOL"},
                            {"name": "PLACEHOLDER_REFUSED_TOOL"},
                            {"name": "PLACEHOLDER_NAMED_TOOL"},
                        ],
                        "tags": {"Service": "proof"},
                    }
                ),
                "kit.tfvars.json": 'name_prefix = "legacy"\ntags = { Service = "kit-proof" }\n',
                "portal-secret": "secret",
                "admission-bearer": "bearer",
                "flow-grant.json": json.dumps(
                    {
                        "backendRef": {"id": grant_backend_id},
                        "principal": {"agentRef": {"id": grant_runtime_arn}},
                        "toolsByStep": {"step": ["PLACEHOLDER_NAMED_TOOL"]},
                    }
                ),
                "entry-request.json": json.dumps(
                    {"repeatedCall": {"toolName": "PLACEHOLDER_NAMED_TOOL"}}
                ),
            }.items():
                path = root / name
                path.write_text(content, encoding="utf-8")
                files[name] = path

            config = root / "live-proof.env"
            config.write_text(
                "\n".join(
                    [
                        "AWS_REGION=us-east-1",
                        f"RUN_PREFIX={run_prefix}",
                        "ACTING_USER=user",
                        *(
                            [f"BACKEND_ID={expected_backend_id}"]
                            if expected_backend_id is not None
                            else []
                        ),
                        *(
                            [f"KIT_RUNTIME_ARN={expected_runtime_arn}"]
                            if expected_runtime_arn is not None
                            else []
                        ),
                        "PORTAL_CLIENT_ID=client",
                        "GOVERNED_ENDPOINT_NAME=governed",
                        "PROBE_TOOL=probe",
                        "ALLOWED_TOOL=allowed",
                        "REFUSED_TOOL=refused",
                        "CANCEL_AFTER_SECONDS=1",
                        *(
                            f"{variable}='{files[filename]}'"
                            for variable, filename in (
                                ("API_TFVARS", "api.tfvars.json"),
                                ("DISCOVERY_TFVARS", "discovery.tfvars.json"),
                                ("FULL_TFVARS", "full.tfvars.json"),
                                ("KIT_TFVARS", "kit.tfvars.json"),
                                ("PORTAL_CLIENT_SECRET_FILE", "portal-secret"),
                                ("ADMISSION_BEARER_FILE", "admission-bearer"),
                                ("FLOW_GRANT_TEMPLATE", "flow-grant.json"),
                                ("ENTRY_REQUEST_FILE", "entry-request.json"),
                            )
                        ),
                    ]
                ),
                encoding="utf-8",
            )

            evidence_root = ROOT / ".evidence"
            evidence_root.mkdir(exist_ok=True)
            capture_timeout_seconds = capture_timeout_seconds or (
                "1" if fail_log_fetch else "2"
            )
            capture_retry_seconds = capture_retry_seconds or "1"
            with tempfile.TemporaryDirectory(dir=evidence_root) as evidence:
                run_env = {
                    **os.environ,
                    "PATH": f"{bin_dir}:{os.environ['PATH']}",
                    "STUB_LOG": str(log),
                    "CLOSURE_ATTEMPT": str(closure_attempt),
                    "CLOSURE_APPLIED": str(closure_applied),
                    "READINESS_COUNT": str(readiness_count),
                    "INVENTORY_COUNT": str(inventory_count),
                    "DISCOVERY_REQUEST_COUNT": str(discovery_request_count),
                    "AUTHORITY_SCAN_COUNT": str(authority_scan_count),
                    "LOG_FETCH_SEEN": str(log_fetch_seen),
                    "CANCEL_SEEN": str(cancel_seen),
                    "PORTAL_TOKEN_COUNT": str(portal_token_count),
                    "API_DESTROYED": str(api_destroyed),
                    "KIT_DESTROYED": str(kit_destroyed),
                    "BACKEND_DESTROYED": str(backend_destroyed),
                    "VPC_ENDPOINT_DESCRIBE_COUNT": str(vpc_endpoint_describe_count),
                    "VPC_ENDPOINT_STATE": vpc_endpoint_state,
                    "CURRENT_ACCOUNT_ID": "111122223333",
                    "FAIL_BACKEND_DESTROY": "1" if fail_backend_destroy else "0",
                    "FAIL_KIT_DESTROY": "1" if fail_kit_destroy else "0",
                    "FAIL_CLOSURE_APPLY": "1" if fail_closure_apply else "0",
                    "FAIL_FLOW_GRANT": "1" if fail_flow_grant else "0",
                    "FAIL_SYNC_FUNCTION_ERROR": "1"
                    if fail_sync_function_error
                    else "0",
                    "FAIL_DISCOVERY_FUNCTION_ERROR": "1"
                    if fail_discovery_function_error
                    else "0",
                    "FAIL_LOG_FETCH": "1" if fail_log_fetch else "0",
                    "FAIL_PROTECTION_DISABLE": "1" if fail_protection_disable else "0",
                    "FAIL_BACKEND_REAPPLY": "0",
                    "WITHOUT_FIREWALL_ASSOCIATION": "1"
                    if without_firewall_association
                    else "0",
                    "FAIL_TAG_SWEEP": "1" if fail_tag_sweep else "0",
                    "LEFTOVER_RESOURCES": "1" if leftover_resources else "0",
                    "DELAY_LOG_EVENTS": "1" if delayed_log_events else "0",
                    "EXPIRE_PORTAL_TOKEN_AFTER_PHASE": "1"
                    if expire_portal_token_after_phase
                    else "0",
                    "STALE_DISCOVERY_ATTEMPTS": str(stale_discovery_attempts),
                    "DISCOVERY_NEVER_CONVERGES": "1"
                    if discovery_never_converges
                    else "0",
                    "DISCOVERY_CONVERGENCE_MAX_ATTEMPTS": discovery_max_attempts,
                    "DISCOVERY_CONVERGENCE_TIMEOUT_SECONDS": discovery_timeout_seconds,
                    "DISCOVERY_CONVERGENCE_RETRY_SECONDS": discovery_retry_seconds,
                    "RUNTIME_READINESS_MAX_ATTEMPTS": readiness_max_attempts,
                    "RUNTIME_READINESS_TIMEOUT_SECONDS": readiness_timeout_seconds,
                    "RUNTIME_READINESS_RETRY_SECONDS": readiness_retry_seconds,
                    "STALE_AUTHORITY_ATTEMPTS": str(stale_authority_attempts),
                    "AUTHORITY_NEVER_MATCHES": "1"
                    if authority_never_matches
                    else "0",
                    "AMBIGUOUS_AUTHORITY": "1" if ambiguous_authority else "0",
                    "AUTHORITY_WAIT_MAX_ATTEMPTS": authority_wait_max_attempts,
                    "AUTHORITY_WAIT_TIMEOUT_SECONDS": authority_wait_timeout_seconds,
                    "AUTHORITY_WAIT_RETRY_SECONDS": authority_wait_retry_seconds,
                    "READINESS_COLD_START_ATTEMPTS": str(readiness_cold_start_attempts),
                    "READINESS_NEVER_READY": "1" if readiness_never_ready else "0",
                    "READINESS_NON_RETRYABLE": "1"
                    if readiness_nonretryable
                    else "0",
                    "READINESS_NON_JSON": "1" if readiness_non_json else "0",
                    "POST_CLOSURE_STATUS": str(post_closure_status),
                    "POST_CLOSURE_ERROR_TYPE": post_closure_error_type,
                    "EXPECTED_PROBE_TOOL": (
                        f"{run_prefix}-tools-target___"
                        f"{run_prefix.replace('-', '_')}_probe"
                    ),
                    "MISSING_BOTOCORE": "1" if missing_botocore else "0",
                    "FAILURE_LOG_CAPTURE_TIMEOUT_SECONDS": capture_timeout_seconds,
                    "FAILURE_LOG_CAPTURE_RETRY_SECONDS": capture_retry_seconds,
                    "LEFTOVER_SETTLE_TIMEOUT_SECONDS": leftover_settle_timeout_seconds,
                    "LEFTOVER_SETTLE_RETRY_SECONDS": leftover_settle_retry_seconds,
                }
                run_env.pop("AWS_REGION", None)
                result = subprocess.run(
                    [
                        "bash",
                        str(SCRIPT),
                        "--execute",
                        "--approve-aws-writes",
                        *(["--keep-on-failure"] if keep_on_failure else []),
                        "--config",
                        str(config),
                        "--evidence-dir",
                        evidence,
                    ],
                    cwd=ROOT,
                    env=run_env,
                    text=True,
                    capture_output=True,
                    check=False,
                )
                resume_result = None
                if resume_after_failure:
                    manifest_path = pathlib.Path(evidence) / "resume.json"
                    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                    if resume_mutation == "wrong-account":
                        manifest["aws"]["accountId"] = "000000000000"
                    elif resume_mutation == "wrong-region":
                        manifest["aws"]["region"] = "us-west-2"
                    elif resume_mutation == "stale-state":
                        state_path = pathlib.Path(
                            manifest["paths"]["states"]["backend"]
                        )
                        state = json.loads(state_path.read_text(encoding="utf-8"))
                        state["serial"] += 1
                        state_path.write_text(json.dumps(state), encoding="utf-8")
                    elif resume_mutation in {"stale-api-state", "stale-kit-state"}:
                        stack = resume_mutation.removeprefix("stale-").removesuffix("-state")
                        state_path = pathlib.Path(manifest["paths"]["states"][stack])
                        state = json.loads(state_path.read_text(encoding="utf-8"))
                        state["serial"] += 1
                        state_path.write_text(json.dumps(state), encoding="utf-8")
                    elif resume_mutation == "backend-lineage":
                        state_path = pathlib.Path(
                            manifest["paths"]["states"]["backend"]
                        )
                        state = json.loads(state_path.read_text(encoding="utf-8"))
                        state["lineage"] = "different-lineage"
                        state_path.write_text(json.dumps(state), encoding="utf-8")
                    elif resume_mutation == "prefix-mismatch":
                        config.write_text(
                            config.read_text(encoding="utf-8").replace(
                                f"RUN_PREFIX={run_prefix}", "RUN_PREFIX=other-run"
                            ),
                            encoding="utf-8",
                        )
                    elif resume_mutation == "failed-step-four":
                        manifest["progress"]["failedStep"] = 4
                        manifest["flags"]["kitClosed"] = False
                        closure_applied.unlink(missing_ok=True)
                    elif resume_mutation == "failed-step-five-closed":
                        manifest["progress"]["failedStep"] = 5
                    elif resume_mutation == "path-escape":
                        manifest["paths"]["states"]["backend"] = str(root / "outside.tfstate")
                    elif resume_mutation == "unsupported-schema":
                        manifest["schemaVersion"] = 2
                    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
                    if refresh_backend_artifact:
                        full_tfvars = files["full.tfvars.json"]
                        current = json.loads(full_tfvars.read_text(encoding="utf-8"))
                        current["governor_artifact"]["source_code_hash"] = "current-artifact"
                        full_tfvars.write_text(json.dumps(current), encoding="utf-8")
                    with log.open("a", encoding="utf-8") as destination:
                        destination.write("RESUME\n")
                    resumed_env = {
                        **run_env,
                        "FAIL_FLOW_GRANT": "0",
                        "FAIL_BACKEND_REAPPLY": (
                            "1" if fail_backend_reapply else "0"
                        ),
                    }
                    resume_result = subprocess.run(
                        [
                            "bash",
                            str(SCRIPT),
                            "--resume",
                            str(manifest_path),
                            *(
                                ["--reapply-backend"]
                                if reapply_backend_after_failure
                                else []
                            ),
                            "--approve-aws-writes",
                        ],
                        cwd=ROOT,
                        env=resumed_env,
                        text=True,
                        capture_output=True,
                        check=False,
                    )
                teardown_result = None
                if teardown_after_failure:
                    manifest_path = pathlib.Path(evidence) / "resume.json"
                    with log.open("a", encoding="utf-8") as destination:
                        destination.write("TEARDOWN\n")
                    teardown_result = subprocess.run(
                        [
                            "bash",
                            str(SCRIPT),
                            "--teardown",
                            str(manifest_path),
                            "--approve-aws-writes",
                        ],
                        cwd=ROOT,
                        env=run_env,
                        text=True,
                        capture_output=True,
                        check=False,
                    )
                snapshot = {
                    path.name: path.read_text(encoding="utf-8")
                    for path in pathlib.Path(evidence).iterdir()
                    if path.is_file()
                    and (
                        path.name.startswith("failure-log-")
                        or path.name.startswith("11-")
                        or path.name.startswith("05-readiness")
                        or path.name.startswith("06-direct-refusal")
                        or path.name.startswith("08-authority")
                        or path.name in {
                            "08-run-id.txt",
                            "08-runtime-session-id.txt",
                        }
                        or path.name == "resume.json"
                        or path.name == "06-inventory.json"
                        or path.name
                        in {
                            "api.tfvars.json",
                            "discovery.tfvars.json",
                            "full.tfvars.json",
                            "flow-grant.request.json",
                            "entry-request.json",
                        }
                    )
                }
            output = log.read_text(encoding="utf-8") if log.exists() else ""
            if resume_after_failure:
                return result, resume_result, output, snapshot
            if teardown_after_failure:
                return result, teardown_result, output, snapshot
            if capture_evidence:
                return result, output, snapshot
            return result, output

    def test_failure_logs_are_fetched_before_destroy(self):
        result, commands = self.run_stubbed_live_proof(fail_flow_grant=True)

        self.assertNotEqual(result.returncode, 0)
        first_destroy = commands.index(" destroy ")
        for log_group in (
            "/aws/lambda/proof-api",
            "/aws/lambda/proof-enrollment",
            "/aws/lambda/proof-governor",
            "/aws/lambda/proof-renewal",
            "/aws/lambda/proof-interceptor",
            "/aws/lambda/proof-admission",
            "/aws/lambda/proof-cancel",
            "/aws/lambda/proof-tool",
            "/aws/bedrock-agentcore/runtimes/proof_runtime-1/DEFAULT",
        ):
            fetch = commands.index(f"logs filter-log-events --log-group-name {log_group}")
            self.assertLess(fetch, first_destroy)

    def test_log_fetch_failure_never_blocks_teardown(self):
        result, commands = self.run_stubbed_live_proof(
            fail_flow_grant=True,
            fail_log_fetch=True,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("logs filter-log-events", commands)
        backend = commands.index("agentcore destroy")
        kit = commands.index("live-proof/kit destroy")
        api = commands.index("deploy/api destroy")
        self.assertLess(backend, kit)
        self.assertLess(kit, api)

    def test_keep_on_failure_preserves_stacks_and_writes_resume_state(self):
        result, commands, evidence = self.run_stubbed_live_proof(
            fail_flow_grant=True,
            keep_on_failure=True,
            capture_evidence=True,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(" destroy ", commands)
        manifest = json.loads(evidence["resume.json"])
        self.assertEqual(manifest["schemaVersion"], 1)
        self.assertEqual(manifest["status"], "kept")
        self.assertEqual(manifest["progress"]["lastPassedStep"], 6)
        self.assertEqual(manifest["progress"]["failedStep"], 7)
        self.assertEqual(manifest["aws"]["region"], "us-east-1")
        self.assertEqual(manifest["run"]["prefix"], "proof-a")
        self.assertEqual(manifest["paths"]["evidenceDir"], manifest["paths"]["manifest"].removesuffix("/resume.json"))
        self.assertNotIn("secret", evidence["resume.json"])
        self.assertNotIn("bearer", evidence["resume.json"])

    def test_resume_restarts_at_the_failed_phase_and_tears_down_on_success(self):
        first, resumed, commands, evidence = self.run_stubbed_live_proof(
            fail_flow_grant=True,
            keep_on_failure=True,
            resume_after_failure=True,
            capture_evidence=True,
        )

        self.assertNotEqual(first.returncode, 0)
        self.assertEqual(resumed.returncode, 0, resumed.stderr)
        resumed_commands = commands.split("RESUME\n", 1)[1]
        self.assertNotIn(" deploy/api apply ", resumed_commands)
        self.assertNotIn("terraform governance={} ", resumed_commands)
        self.assertNotIn("agentcore apply", resumed_commands)
        self.assertIn("/api/v1/authority/flow-grants", resumed_commands)
        self.assertIn("agentcore destroy", resumed_commands)
        self.assertEqual(json.loads(evidence["resume.json"])["status"], "torn-down")
        self.assertIn("resumed iteration passed", resumed.stdout.lower())
        self.assertNotIn("live proof passed", resumed.stdout.lower())

    def test_resume_reapplies_a_failed_terraform_phase_from_the_current_worktree(self):
        first, resumed, commands, _ = self.run_stubbed_live_proof(
            fail_closure_apply=True,
            keep_on_failure=True,
            resume_after_failure=True,
            capture_evidence=True,
        )

        self.assertNotEqual(first.returncode, 0)
        self.assertEqual(resumed.returncode, 0, resumed.stderr)
        resumed_commands = commands.split("RESUME\n", 1)[1]
        closure_apply = next(
            line
            for line in resumed_commands.splitlines()
            if line.startswith("terraform governance={}") and " apply " in line
        )
        self.assertIn(str(ROOT / "deploy" / "live-proof" / "kit"), closure_apply)
        self.assertNotIn("agentcore apply", resumed_commands)
        self.assertIn("/api/v1/authority/flow-grants", resumed_commands)

    def test_resume_refuses_wrong_identity_region_and_stale_state_before_writes(self):
        for mutation, message in (
            ("wrong-account", "account"),
            ("wrong-region", "region"),
            ("stale-state", "stale: the backend state changed"),
            ("path-escape", "outside its evidence directory"),
            ("unsupported-schema", "unsupported schema"),
        ):
            with self.subTest(mutation=mutation):
                first, resumed, commands, _ = self.run_stubbed_live_proof(
                    fail_flow_grant=True,
                    keep_on_failure=True,
                    resume_after_failure=True,
                    resume_mutation=mutation,
                    capture_evidence=True,
                )

                self.assertNotEqual(first.returncode, 0)
                self.assertNotEqual(resumed.returncode, 0)
                self.assertIn(message, resumed.stderr.lower())
                resumed_commands = commands.split("RESUME\n", 1)[1]
                self.assertNotIn("terraform ", resumed_commands)
                self.assertNotIn("curl ", resumed_commands)

    def test_backend_reapply_accepts_only_backend_digest_drift_and_uses_current_artifacts(self):
        first, resumed, commands, evidence = self.run_stubbed_live_proof(
            fail_flow_grant=True,
            keep_on_failure=True,
            resume_after_failure=True,
            resume_mutation="stale-state",
            reapply_backend_after_failure=True,
            refresh_backend_artifact=True,
            capture_evidence=True,
        )

        self.assertNotEqual(first.returncode, 0)
        self.assertEqual(resumed.returncode, 0, resumed.stderr)
        resumed_commands = commands.split("RESUME\n", 1)[1]
        backend_applies = [
            line
            for line in resumed_commands.splitlines()
            if "agentcore apply" in line and "full.tfvars.json" in line
        ]
        self.assertEqual(len(backend_applies), 1, backend_applies)
        self.assertNotIn(" deploy/api apply ", resumed_commands)
        self.assertNotIn("discovery.tfvars.json", resumed_commands)
        before_grant = resumed_commands.split("/api/v1/authority/flow-grants", 1)[0]
        self.assertNotIn("live-proof/kit apply", before_grant)
        self.assertIn("current-artifact", resumed_commands)
        self.assertNotIn("old-artifact", resumed_commands)
        self.assertEqual(json.loads(evidence["resume.json"])["status"], "torn-down")

    def test_failed_backend_reapply_preserves_the_original_resume_step(self):
        first, resumed, commands, evidence = self.run_stubbed_live_proof(
            authority_never_matches=True,
            keep_on_failure=True,
            resume_after_failure=True,
            reapply_backend_after_failure=True,
            fail_backend_reapply=True,
            capture_evidence=True,
        )

        self.assertNotEqual(first.returncode, 0)
        self.assertNotEqual(resumed.returncode, 0)
        resumed_commands = commands.split("RESUME\n", 1)[1]
        backend_applies = [
            line
            for line in resumed_commands.splitlines()
            if "agentcore apply" in line and "full.tfvars.json" in line
        ]
        self.assertEqual(len(backend_applies), 1, backend_applies)
        manifest = json.loads(evidence["resume.json"])
        self.assertEqual(manifest["progress"]["lastPassedStep"], 7)
        self.assertEqual(manifest["progress"]["failedStep"], 8)

    def test_backend_reapply_skips_readiness_after_closure(self):
        first, resumed, commands, _ = self.run_stubbed_live_proof(
            fail_flow_grant=True,
            keep_on_failure=True,
            resume_after_failure=True,
            resume_mutation="failed-step-five-closed",
            reapply_backend_after_failure=True,
            capture_evidence=True,
        )

        self.assertNotEqual(first.returncode, 0)
        self.assertEqual(resumed.returncode, 0, resumed.stderr)
        resumed_commands = commands.split("RESUME\n", 1)[1]
        runtime_calls = [
            line
            for line in resumed_commands.splitlines()
            if "caller.py runtime" in line
        ]
        self.assertEqual(len(runtime_calls), 1, runtime_calls)

    def test_backend_reapply_keeps_other_state_digests_and_every_lineage_strict(self):
        for mutation, message in (
            ("stale-api-state", "api state changed"),
            ("stale-kit-state", "kit state changed"),
            ("backend-lineage", "backend state lineage changed"),
            ("prefix-mismatch", "run prefix"),
        ):
            with self.subTest(mutation=mutation):
                first, resumed, commands, _ = self.run_stubbed_live_proof(
                    fail_flow_grant=True,
                    keep_on_failure=True,
                    resume_after_failure=True,
                    resume_mutation=mutation,
                    reapply_backend_after_failure=True,
                    capture_evidence=True,
                )

                self.assertNotEqual(first.returncode, 0)
                self.assertNotEqual(resumed.returncode, 0)
                self.assertIn(message, resumed.stderr.lower())
                resumed_commands = commands.split("RESUME\n", 1)[1]
                self.assertNotIn("terraform ", resumed_commands)
                self.assertNotIn("curl ", resumed_commands)

    def test_backend_reapply_never_restarts_before_the_full_backend_phase(self):
        first, resumed, commands, _ = self.run_stubbed_live_proof(
            fail_flow_grant=True,
            keep_on_failure=True,
            resume_after_failure=True,
            resume_mutation="failed-step-four",
            reapply_backend_after_failure=True,
            capture_evidence=True,
        )

        self.assertNotEqual(first.returncode, 0)
        self.assertEqual(resumed.returncode, 0, resumed.stderr)
        resumed_commands = commands.split("RESUME\n", 1)[1]
        self.assertNotIn("discovery.tfvars.json", resumed_commands)
        self.assertNotIn("/api/v1/backends\n", resumed_commands)
        self.assertIn("caller.py runtime", resumed_commands)

    def test_reapply_backend_flag_is_valid_only_with_resume(self):
        for arguments in (
            ["--dry-run", "--reapply-backend"],
            ["--execute", "--reapply-backend", "--approve-aws-writes"],
        ):
            with self.subTest(arguments=arguments):
                result = subprocess.run(
                    ["bash", str(SCRIPT), *arguments],
                    cwd=ROOT,
                    text=True,
                    capture_output=True,
                    check=False,
                )
                self.assertEqual(result.returncode, 2)
                self.assertIn("usage:", result.stderr)

    def test_run_prefix_renders_disjoint_valid_owned_names_without_an_overlap_cap(self):
        rendered = []
        for prefix in ("proof-one", "proof-two", "proof-three", "a" * 39):
            result, _, evidence = self.run_stubbed_live_proof(
                run_prefix=prefix,
                capture_evidence=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            documents = {
                name: json.loads(evidence[name])
                for name in (
                    "api.tfvars.json",
                    "discovery.tfvars.json",
                    "full.tfvars.json",
                    "flow-grant.request.json",
                    "entry-request.json",
                )
            }
            rendered.append(documents)
            api_names = documents["api.tfvars.json"]["names"]
            managed_egress = documents["api.tfvars.json"]["managed_egress"]
            backend_names = documents["full.tfvars.json"]["names"]
            network_names = documents["full.tfvars.json"]["private_network"]["names"]
            tool_names = [tool["name"] for tool in documents["full.tfvars.json"]["tools"]]
            self.assertTrue(
                all(
                    value.startswith(prefix)
                    or value.startswith(f"/aws/lambda/{prefix}")
                    for value in api_names.values()
                )
            )
            for name, value in api_names.items():
                self.assertLessEqual(len(value), 512 if "log_group" in name else 64)
            for name, value in backend_names.items():
                maximum = 512 if "log_group" in name else 128 if "policy" in name else 64
                self.assertLessEqual(len(value), maximum)
            self.assertTrue(
                all(
                    value.startswith(prefix)
                    for value in (
                        managed_egress["eip_name"],
                        managed_egress["nat_gateway_name"],
                        managed_egress["route_table_name"],
                        *(subnet["name"] for subnet in managed_egress["private_subnets"]),
                        *network_names.values(),
                    )
                )
            )
            self.assertTrue(
                all(
                    value.startswith(prefix)
                    or value.startswith(prefix.replace("-", "_"))
                    or value.startswith(f"/aws/lambda/{prefix}")
                    for value in backend_names.values()
                )
            )
            self.assertEqual(
                tool_names,
                [
                    f"{prefix.replace('-', '_')}_allowed",
                    f"{prefix.replace('-', '_')}_refused",
                    f"{prefix.replace('-', '_')}_probe",
                ],
            )
            self.assertTrue(
                all(re.fullmatch(r"[a-z][a-z0-9_]{0,63}", name) for name in tool_names)
            )
            self.assertEqual(
                documents["flow-grant.request.json"]["toolsByStep"]["step"],
                [
                    f"{prefix}-tools-target___"
                    f"{prefix.replace('-', '_')}_probe"
                ],
            )
            self.assertEqual(
                documents["entry-request.json"]["repeatedCall"]["toolName"],
                f"{prefix}-tools-target___{prefix.replace('-', '_')}_probe",
            )
            callable_tools = [
                f"{prefix}-tools-target___{name}" for name in tool_names
            ]
            self.assertTrue(
                all(
                    re.fullmatch(
                        r"[a-z][a-z0-9-]*___[a-z][a-z0-9_]*", name
                    )
                    for name in callable_tools
                )
            )
        rendered_names = [
            set(document["full.tfvars.json"]["names"].values())
            for document in rendered
        ]
        self.assertTrue(rendered_names[0].isdisjoint(rendered_names[1]))
        self.assertTrue(rendered_names[0].isdisjoint(rendered_names[2]))
        self.assertTrue(rendered_names[1].isdisjoint(rendered_names[2]))

    def test_invalid_or_overlong_run_prefix_is_refused_before_external_writes(self):
        for prefix in ("Upper", "ends-", "a" * 40):
            with self.subTest(prefix=prefix):
                result, commands = self.run_stubbed_live_proof(run_prefix=prefix)
                self.assertEqual(result.returncode, 2)
                self.assertIn("run_prefix", result.stderr.lower())
                self.assertEqual(commands, "")

    def test_local_config_exposes_only_the_single_run_naming_input(self):
        example = (
            ROOT / "deploy" / "live-proof" / "slice-1.env.example"
        ).read_text(encoding="utf-8")
        self.assertIn("RUN_PREFIX=", example)
        for old_input in (
            "GOVERNED_ENDPOINT_NAME=",
            "PROBE_TOOL=",
            "ALLOWED_TOOL=",
            "REFUSED_TOOL=",
        ):
            self.assertNotIn(old_input, example)

    def test_default_failure_tears_down_without_writing_resume_state(self):
        result, commands, evidence = self.run_stubbed_live_proof(
            fail_flow_grant=True,
            capture_evidence=True,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn(" destroy ", commands)
        self.assertNotIn("resume.json", evidence)

    def test_explicit_teardown_cleans_a_kept_environment_in_reverse_order(self):
        first, teardown, commands, evidence = self.run_stubbed_live_proof(
            fail_flow_grant=True,
            keep_on_failure=True,
            teardown_after_failure=True,
            capture_evidence=True,
        )

        self.assertNotEqual(first.returncode, 0)
        self.assertEqual(teardown.returncode, 0, teardown.stderr)
        teardown_commands = commands.split("TEARDOWN\n", 1)[1]
        backend = teardown_commands.index("agentcore destroy")
        kit = teardown_commands.index("live-proof/kit destroy")
        api = teardown_commands.index("deploy/api destroy")
        self.assertLess(backend, kit)
        self.assertLess(kit, api)
        self.assertNotIn("/api/v1/authority/flow-grants", teardown_commands)
        self.assertEqual(json.loads(evidence["resume.json"])["status"], "torn-down")

    def test_explicit_teardown_passes_the_recorded_region_to_every_destroy(self):
        first, teardown, commands, _ = self.run_stubbed_live_proof(
            fail_flow_grant=True,
            keep_on_failure=True,
            teardown_after_failure=True,
            capture_evidence=True,
        )

        self.assertNotEqual(first.returncode, 0)
        self.assertEqual(teardown.returncode, 0, teardown.stderr)
        teardown_commands = commands.split("TEARDOWN\n", 1)[1]
        destroy_lines = [
            line
            for line in teardown_commands.splitlines()
            if line.startswith("terraform destroy-region=")
        ]
        self.assertEqual(len(destroy_lines), 3)
        self.assertTrue(
            all(
                line.startswith("terraform destroy-region=us-east-1 ")
                for line in destroy_lines
            ),
            destroy_lines,
        )

    def test_explicit_teardown_reports_a_failed_kit_destroy_as_a_leftover(self):
        first, teardown, commands, evidence = self.run_stubbed_live_proof(
            fail_flow_grant=True,
            fail_kit_destroy=True,
            keep_on_failure=True,
            teardown_after_failure=True,
            capture_evidence=True,
        )

        self.assertNotEqual(first.returncode, 0)
        self.assertNotEqual(teardown.returncode, 0)
        self.assertIn("LEFTOVER", teardown.stdout)
        teardown_commands = commands.split("TEARDOWN\n", 1)[1]
        kit = teardown_commands.index("live-proof/kit destroy")
        api = teardown_commands.index("deploy/api destroy")
        self.assertLess(kit, api)
        self.assertEqual(json.loads(evidence["resume.json"])["status"], "kept")

    def test_delayed_failure_logs_are_captured_before_teardown(self):
        before_run_ms = int(time.time() * 1000)
        result, commands, evidence = self.run_stubbed_live_proof(
            fail_flow_grant=True,
            delayed_log_events=True,
            capture_evidence=True,
        )
        after_run_ms = int(time.time() * 1000)

        self.assertNotEqual(result.returncode, 0)
        fetches = [
            line
            for line in commands.splitlines()
            if "logs filter-log-events" in line
        ]
        self.assertEqual(len(fetches), 18)
        for line in fetches:
            start_time = int(re.search(r"--start-time (\d+)", line).group(1))
            self.assertGreaterEqual(start_time, before_run_ms - 1000)
            self.assertLessEqual(start_time, after_run_ms)
        self.assertLess(
            commands.rindex("logs filter-log-events"), commands.index(" destroy ")
        )

        manifest = evidence["failure-log-manifest.txt"].splitlines()
        self.assertEqual(len(manifest), 9)
        self.assertTrue(all(line.endswith("\tproof-stream") for line in manifest))

    def test_failure_log_capture_timing_is_bounded(self):
        cases = (
            ("0", "1"),
            ("not-a-number", "1"),
            ("61", "1"),
            ("2", "0"),
            ("2", "not-a-number"),
            ("2", "3"),
        )
        for timeout_seconds, retry_seconds in cases:
            with self.subTest(
                timeout_seconds=timeout_seconds,
                retry_seconds=retry_seconds,
            ):
                result, commands = self.run_stubbed_live_proof(
                    fail_flow_grant=True,
                    capture_timeout_seconds=timeout_seconds,
                    capture_retry_seconds=retry_seconds,
                )
                self.assertEqual(result.returncode, 2)
                self.assertIn("Failure-log capture timing", result.stderr)
                self.assertEqual(commands, "")

    def test_runtime_readiness_timing_is_bounded(self):
        cases = (
            ("0", "5", "1"),
            ("not-a-number", "5", "1"),
            ("2", "0", "1"),
            ("2", "not-a-number", "1"),
            ("2", "5", "0"),
            ("2", "5", "not-a-number"),
            ("2", "5", "6"),
        )
        for attempts, timeout_seconds, retry_seconds in cases:
            with self.subTest(
                attempts=attempts,
                timeout_seconds=timeout_seconds,
                retry_seconds=retry_seconds,
            ):
                result, commands = self.run_stubbed_live_proof(
                    readiness_max_attempts=attempts,
                    readiness_timeout_seconds=timeout_seconds,
                    readiness_retry_seconds=retry_seconds,
                )
                self.assertEqual(result.returncode, 2)
                self.assertIn("Runtime readiness", result.stderr)
                self.assertEqual(commands, "")

    def test_leftover_settle_timing_is_bounded(self):
        for timeout_seconds, retry_seconds in (
            ("0", "1"),
            ("not-a-number", "1"),
            ("2", "0"),
            ("2", "not-a-number"),
            ("2", "3"),
        ):
            with self.subTest(
                timeout_seconds=timeout_seconds,
                retry_seconds=retry_seconds,
            ):
                result, commands = self.run_stubbed_live_proof(
                    leftover_settle_timeout_seconds=timeout_seconds,
                    leftover_settle_retry_seconds=retry_seconds,
                )
                self.assertEqual(result.returncode, 2)
                self.assertIn("Leftover settling", result.stderr)
                self.assertEqual(commands, "")

    def test_authority_wait_timing_is_bounded(self):
        for attempts, timeout_seconds, retry_seconds in (
            ("0", "5", "1"),
            ("not-a-number", "5", "1"),
            ("2", "0", "1"),
            ("2", "not-a-number", "1"),
            ("2", "5", "0"),
            ("2", "5", "6"),
        ):
            with self.subTest(
                attempts=attempts,
                timeout_seconds=timeout_seconds,
                retry_seconds=retry_seconds,
            ):
                result, commands = self.run_stubbed_live_proof(
                    authority_wait_max_attempts=attempts,
                    authority_wait_timeout_seconds=timeout_seconds,
                    authority_wait_retry_seconds=retry_seconds,
                )
                self.assertEqual(result.returncode, 2)
                self.assertIn("Authority wait", result.stderr)
                self.assertEqual(commands, "")

    def test_produced_backend_and_runtime_bind_the_full_profile_and_grant(self):
        result, commands = self.run_stubbed_live_proof()

        self.assertEqual(result.returncode, 0, result.stderr)
        compact = re.sub(r"\s+", "", commands)
        self.assertIn(
            'full-tfvars{"handler_contract":{"backend_id":"backend-produced"',
            compact,
        )
        self.assertIn(
            'flow-grant{"backendRef":{"id":"backend-produced"}', compact
        )
        self.assertIn('"agentRef":{"id":"arn:example:runtime"}', compact)

    def test_runtime_is_ready_before_closure_and_direct_access_is_then_refused(self):
        result, commands, evidence = self.run_stubbed_live_proof(
            capture_evidence=True
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        lines = commands.splitlines()
        direct_calls = [
            index
            for index, line in enumerate(lines)
            if "caller.py runtime" in line
        ]
        closure = next(
            index
            for index, line in enumerate(lines)
            if "terraform governance={} " in line and " apply " in line
        )
        self.assertEqual(len(direct_calls), 3)
        self.assertLess(direct_calls[0], direct_calls[1])
        self.assertLess(direct_calls[1], closure)
        self.assertLess(closure, direct_calls[2])

        summary = json.loads(evidence["05-readiness.json"])
        self.assertEqual(summary["maximumAttempts"], 3)
        self.assertEqual(summary["timeoutSeconds"], 5)
        self.assertEqual(summary["attempts"], 2)
        self.assertGreaterEqual(summary["elapsedSeconds"], 0)
        self.assertEqual(summary["statusCode"], 424)
        self.assertEqual(summary["errorType"], "RuntimeClientError")
        self.assertEqual(summary["status"], "ready")
        self.assertEqual(
            json.loads(evidence["05-readiness-body.json"]),
            {
                "message": "Received error (400) from runtime. "
                "Please check your CloudWatch logs for more information."
            },
        )

        refusal = json.loads(evidence["06-direct-refusal.json"])
        self.assertEqual(refusal["statusCode"], 403)
        self.assertEqual(refusal["errorType"], "AccessDeniedException")

    def test_step_08_ignores_a_stale_authority_row_and_records_the_match(self):
        result, commands, evidence = self.run_stubbed_live_proof(
            stale_authority_attempts=1,
            capture_evidence=True,
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        scans = [
            line for line in commands.splitlines() if "dynamodb scan" in line
        ]
        self.assertEqual(len(scans), 2)
        self.assertTrue(all("created_at >= :started" in line for line in scans))
        self.assertTrue(all("#state = :admitted" in line for line in scans))
        attempts = [
            json.loads(line)
            for line in evidence["08-authority-attempts.jsonl"].splitlines()
        ]
        self.assertEqual([attempt["candidateCount"] for attempt in attempts], [0, 1])
        summary = json.loads(evidence["08-authority-wait.json"])
        self.assertEqual(summary["status"], "matched")
        self.assertEqual(summary["attempts"], 2)
        self.assertEqual(summary["maximumAttempts"], 3)
        self.assertEqual(summary["timeoutSeconds"], 5)
        self.assertEqual(evidence["08-run-id.txt"], "run-1")
        self.assertEqual(evidence["08-runtime-session-id.txt"], "provider-session-1")

    def test_step_08_fails_clearly_when_no_authority_arrives_before_the_bound(self):
        result, commands, evidence = self.run_stubbed_live_proof(
            authority_never_matches=True,
            authority_wait_max_attempts="2",
            authority_wait_timeout_seconds="3",
            capture_evidence=True,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "did not find this invocation's admitted or running authority after 2 attempts",
            result.stderr,
        )
        self.assertEqual(commands.count("dynamodb scan"), 2)
        self.assertNotIn("caller.py cancel", commands)
        summary = json.loads(evidence["08-authority-wait.json"])
        self.assertEqual(summary["status"], "not-found")
        self.assertEqual(summary["attempts"], 2)
        self.assertGreaterEqual(summary["elapsedSeconds"], 0)

    def test_step_08_refuses_ambiguous_current_authority_rows(self):
        result, commands, evidence = self.run_stubbed_live_proof(
            ambiguous_authority=True,
            capture_evidence=True,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("more than one admitted or running authority", result.stderr)
        self.assertEqual(commands.count("dynamodb scan"), 1)
        self.assertNotIn("caller.py cancel", commands)
        summary = json.loads(evidence["08-authority-wait.json"])
        self.assertEqual(summary["status"], "ambiguous")
        self.assertEqual(summary["candidateCount"], 2)

    def test_runtime_readiness_stops_at_the_attempt_bound_before_closure(self):
        result, commands, evidence = self.run_stubbed_live_proof(
            readiness_never_ready=True,
            readiness_max_attempts="2",
            capture_evidence=True,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("did not become ready after 2 attempts", result.stderr)
        summary = json.loads(evidence["05-readiness.json"])
        self.assertEqual(summary["maximumAttempts"], 2)
        self.assertEqual(summary["attempts"], 2)
        self.assertEqual(summary["status"], "not-ready")
        self.assertEqual(
            json.loads(evidence["05-readiness-body.json"]),
            {"message": "Runtime health check failed or timed out."},
        )
        self.assertNotIn("terraform governance={} ", commands)

    def test_runtime_readiness_refuses_unexpected_service_errors(self):
        result, commands, evidence = self.run_stubbed_live_proof(
            readiness_nonretryable=True,
            readiness_max_attempts="2",
            capture_evidence=True,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(commands.count("caller.py runtime"), 2)
        summary = json.loads(evidence["05-readiness.json"])
        self.assertEqual(summary["attempts"], 2)
        self.assertEqual(summary["statusCode"], 500)
        self.assertEqual(summary["errorType"], "InternalServerException")
        self.assertEqual(summary["status"], "not-ready")
        self.assertNotIn("terraform governance={} ", commands)

    def test_runtime_readiness_refuses_non_json_responses(self):
        result, commands, evidence = self.run_stubbed_live_proof(
            readiness_non_json=True,
            readiness_max_attempts="2",
            capture_evidence=True,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(commands.count("caller.py runtime"), 2)
        summary = json.loads(evidence["05-readiness.json"])
        self.assertEqual(summary["attempts"], 2)
        self.assertEqual(summary["statusCode"], 503)
        self.assertEqual(summary["errorType"], "ServiceUnavailableException")
        self.assertEqual(summary["status"], "not-ready")
        self.assertEqual(
            evidence["05-readiness-body.json"],
            "<html>Service Unavailable</html>",
        )
        self.assertNotIn("terraform governance={} ", commands)

    def test_post_closure_direct_call_must_be_the_exact_aws_refusal(self):
        cases = (
            (400, ""),
            (403, "OtherException"),
        )
        for status, error_type in cases:
            with self.subTest(status=status, error_type=error_type):
                result, commands, evidence = self.run_stubbed_live_proof(
                    post_closure_status=status,
                    post_closure_error_type=error_type,
                    capture_evidence=True,
                )

                self.assertNotEqual(result.returncode, 0)
                self.assertIn("was not refused after closure", result.stderr)
                refusal = json.loads(evidence["06-direct-refusal.json"])
                self.assertEqual(refusal["statusCode"], status)
                self.assertEqual(refusal["errorType"], error_type or None)
                self.assertNotIn("/api/v1/authority/flow-grants", commands)

    def test_remints_the_portal_token_after_the_long_backend_apply(self):
        result, commands = self.run_stubbed_live_proof(
            expire_portal_token_after_phase=True
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        lines = commands.splitlines()
        token_requests = [
            index
            for index, line in enumerate(lines)
            if "/api/v1/auth/token" in line
        ]
        full_apply = next(
            index
            for index, line in enumerate(lines)
            if "agentcore apply" in line and "full.tfvars.json" in line
        )
        self.assertEqual(len(token_requests), 2)
        self.assertLess(token_requests[0], full_apply)
        self.assertLess(full_apply, token_requests[1])
        self.assertNotIn(
            "04-portal-token.json", SCRIPT.read_text(encoding="utf-8")
        )

    def test_step_07_refuses_a_lambda_function_error_before_entry_invocation(self):
        result, commands = self.run_stubbed_live_proof(
            fail_sync_function_error=True
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("authority sync function returned an application error", result.stderr)
        sync_command = next(
            line for line in commands.splitlines() if "07-sync.json" in line
        )
        self.assertIn("--output json", sync_command)
        self.assertNotIn("caller.py invoke", commands)
        self.assertIn(" destroy ", commands)

    def test_step_06_requests_fresh_inventory_until_governance_converges(self):
        result, commands = self.run_stubbed_live_proof(stale_discovery_attempts=1)

        self.assertEqual(result.returncode, 0, result.stderr)
        lines = commands.splitlines()
        requests = [
            line
            for line in lines
            if "-X POST" in line
            and "/api/v1/backends/backend-produced/discovery-requests" in line
        ]
        invocations = [line for line in lines if "06-discovery.json" in line]
        statuses = [
            line
            for line in lines
            if "/discovery-requests/request-" in line and "-X POST" not in line
        ]
        self.assertEqual(len(requests), 2)
        self.assertEqual(len(invocations), 2)
        self.assertTrue(all("--output json" in line for line in invocations))
        self.assertEqual(len(statuses), 2)
        self.assertIn("/api/v1/authority/flow-grants", commands)

    def test_step_06_accepts_passthrough_target_linked_to_the_runtime(self):
        result, _, evidence = self.run_stubbed_live_proof(capture_evidence=True)

        self.assertEqual(result.returncode, 0, result.stderr)
        target = json.loads(evidence["06-inventory.json"])["gateways"][0]["targets"][0]
        self.assertEqual(target["targetType"], "PASSTHROUGH")
        self.assertEqual(target["detail"]["kind"], "HTTP_ENDPOINT")
        self.assertEqual(target["detail"]["runtimeArn"], "arn:example:runtime")

    def test_step_06_refuses_a_lambda_function_error_before_reading_inventory(self):
        result, commands = self.run_stubbed_live_proof(
            fail_discovery_function_error=True
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("discovery function returned an application error", result.stderr)
        discovery_command = next(
            line for line in commands.splitlines() if "06-discovery.json" in line
        )
        self.assertIn("--output json", discovery_command)
        self.assertNotIn("/api/v1/agents/agent", commands[commands.index(discovery_command) :])
        self.assertNotIn("/api/v1/authority/flow-grants", commands)

    def test_step_06_preserves_the_last_inventory_when_convergence_is_bounded(self):
        result, commands, evidence = self.run_stubbed_live_proof(
            discovery_never_converges=True,
            discovery_max_attempts="2",
            capture_evidence=True,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "did not converge after 2 on-demand scans within 5 seconds",
            result.stderr,
        )
        self.assertIn("06-inventory.json", result.stderr)
        self.assertEqual(
            commands.count("-X POST") - commands.count("/api/v1/auth/token"), 2
        )
        inventory = json.loads(evidence["06-inventory.json"])
        self.assertEqual(inventory["gateways"], [])
        self.assertEqual(inventory["runtimes"][0]["governanceState"], "ungoverned")

    def test_conflicting_prefilled_backend_or_runtime_is_refused(self):
        cases = (
            ({"expected_backend_id": "backend-other"}, "backend ID"),
            ({"expected_runtime_arn": "arn:example:other"}, "Runtime ARN"),
            ({"full_backend_id": "backend-other"}, "backend ID"),
            ({"grant_backend_id": "backend-other"}, "backend ID"),
            ({"grant_runtime_arn": "arn:example:other"}, "Runtime ARN"),
        )
        for arguments, message in cases:
            with self.subTest(arguments=arguments):
                result, commands = self.run_stubbed_live_proof(**arguments)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
                self.assertNotIn("/api/v1/authority/flow-grants", commands)

    def test_dry_run_prints_the_complete_proof_without_calling_external_tools(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = pathlib.Path(temporary)
            bin_dir = root / "bin"
            bin_dir.mkdir()
            marker = root / "external-tool-called"
            for name in ("aws", "curl", "jq", "terraform"):
                executable = bin_dir / name
                executable.write_text(
                    f"#!/bin/sh\ntouch '{marker}'\nexit 99\n", encoding="utf-8"
                )
                executable.chmod(0o755)

            evidence = root / "evidence"
            result = subprocess.run(
                ["bash", str(SCRIPT), "--dry-run", "--evidence-dir", str(evidence)],
                cwd=ROOT,
                env={**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}"},
                text=True,
                capture_output=True,
                check=False,
            )

            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse(marker.exists())
            self.assertTrue(evidence.is_dir())
            expected = [
                "01 API installation and private enrollment",
                "02 kit agent discovery posture",
                "03 discovery-only install and registration",
                "04 discovery findings and inventory",
                "05 full-profile governed target",
                "06 kit-owned runtime closure",
                "07 FlowGrant admission and local sync",
                "08 repeating governed entry invocation",
                "09 governance cancellation",
                "10 allowed then post-cancel refused evidence",
                "11 reverse-order teardown",
            ]
            offsets = [result.stdout.index(label) for label in expected]
            self.assertEqual(offsets, sorted(offsets))
            self.assertIn("DRY RUN: no AWS request or deployment was made", result.stdout)

    def test_dry_run_does_not_require_a_git_checkout(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = pathlib.Path(temporary)
            copied_script = root / "deploy" / "live-proof" / "slice-1.sh"
            copied_script.parent.mkdir(parents=True)
            shutil.copy2(SCRIPT, copied_script)

            result = subprocess.run(
                ["bash", str(copied_script), "--dry-run"],
                cwd=root,
                text=True,
                capture_output=True,
                check=False,
            )

            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("DRY RUN", result.stdout)

    def test_live_mode_requires_the_exact_write_approval_flag(self):
        result = subprocess.run(
            ["bash", str(SCRIPT), "--execute"],
            cwd=ROOT,
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("--approve-aws-writes", result.stderr)

    def test_live_mode_requires_botocore_before_any_aws_write(self):
        result, commands = self.run_stubbed_live_proof(missing_botocore=True)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Python botocore is required", result.stderr)
        self.assertIn("python3 -c import botocore", commands)
        self.assertNotIn("terraform ", commands)
        self.assertNotIn("aws ", commands)
        self.assertNotIn("curl ", commands)

    def test_inventory_records_the_governance_transition(self):
        source = SCRIPT.read_text(encoding="utf-8")

        self.assertIn('.governanceState == "ungoverned"', source)
        self.assertIn('.governanceState == "governed"', source)
        self.assertIn(".authorizerType", source)
        self.assertIn(".executionRoleArn", source)
        self.assertIn(".network.mode", source)
        self.assertIn(".detail.runtimeArn == $arn", source)
        self.assertNotIn('.detail.kind == "AGENTCORE_RUNTIME"', source)

    def test_live_proof_consumes_the_persistent_registry_path(self):
        source = (ROOT / "deploy" / "live-proof" / "kit" / "main.tf").read_text(
            encoding="utf-8"
        )

        self.assertIn('mode = "existing"', source)
        self.assertIn("registry_path", source)

    def test_live_proof_consumes_the_persistent_gateway_path(self):
        result, _, evidence = self.run_stubbed_live_proof(capture_evidence=True)

        self.assertEqual(result.returncode, 0, result.stderr)
        full_tfvars = json.loads(evidence["full.tfvars.json"])
        self.assertEqual(
            full_tfvars["private_network"]["gateway_path"],
            {"mode": "existing"},
        )

    def test_teardown_failure_is_reported_after_later_cleanup_steps_run(self):
        result, commands = self.run_stubbed_live_proof(fail_backend_destroy=True)

        self.assertNotEqual(result.returncode, 0)
        backend = commands.index("agentcore destroy")
        kit = commands.index("live-proof/kit destroy")
        api = commands.index("deploy/api destroy")
        self.assertLess(backend, kit)
        self.assertLess(kit, api)

    def test_exact_state_resources_are_checked_after_teardown(self):
        clean, _ = self.run_stubbed_live_proof(fail_flow_grant=True)
        result, commands, evidence = self.run_stubbed_live_proof(
            fail_flow_grant=True, leftover_resources=True, capture_evidence=True
        )

        self.assertEqual(result.returncode, clean.returncode)
        api_destroy = commands.index("deploy/api destroy")
        sweep = commands.index("resourcegroupstaggingapi get-resources", api_destroy)
        self.assertIn(
            "--resource-arn-list "
            "arn:aws:dynamodb:us-east-1:111122223333:table/proof-authority",
            commands[sweep:],
        )
        self.assertNotIn("--tag-filters", commands[sweep:])
        self.assertIn(
            "LEFTOVER arn:aws:dynamodb:us-east-1:111122223333:table/proof-authority",
            result.stdout,
        )
        self.assertIn(
            "arn:aws:dynamodb:us-east-1:111122223333:table/proof-authority",
            evidence["11-leftover-resources.json"],
        )
        created = json.loads(evidence["11-created-resources.json"])
        authority = next(
            item for item in created if item["address"] == "aws_dynamodb_table.authority"
        )
        self.assertEqual(authority["tags"], {"Service": "proof"})

    def test_deleting_vpc_endpoint_is_not_reported_after_it_disappears(self):
        result, commands, evidence = self.run_stubbed_live_proof(
            fail_flow_grant=True,
            vpc_endpoint_state="gone-after-deleting",
            capture_evidence=True,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertGreaterEqual(commands.count("ec2 describe-vpc-endpoints"), 2)
        self.assertNotIn(
            "resourcegroupstaggingapi get-resources --resource-arn-list "
            "arn:aws:ec2:us-east-1:111122223333:vpc-endpoint/",
            commands,
        )
        self.assertNotIn(
            "arn:aws:ec2:us-east-1:111122223333:vpc-endpoint/",
            evidence["11-leftover-resources.json"],
        )

    def test_available_vpc_endpoint_is_reported_as_a_leftover(self):
        result, commands, evidence = self.run_stubbed_live_proof(
            fail_flow_grant=True,
            vpc_endpoint_state="available",
            capture_evidence=True,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ec2 describe-vpc-endpoints", commands)
        self.assertIn(
            "arn:aws:ec2:us-east-1:111122223333:vpc-endpoint/"
            "vpce-0123456789abcdef0",
            evidence["11-leftover-resources.json"],
        )

    def test_vpc_endpoint_still_deleting_at_the_deadline_is_reported(self):
        started = time.monotonic()
        result, _, evidence = self.run_stubbed_live_proof(
            fail_flow_grant=True,
            vpc_endpoint_state="deleting",
            leftover_settle_timeout_seconds="1",
            leftover_settle_retry_seconds="1",
            capture_evidence=True,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertLess(time.monotonic() - started, 4)
        self.assertIn(
            "arn:aws:ec2:us-east-1:111122223333:vpc-endpoint/"
            "vpce-0123456789abcdef0",
            evidence["11-leftover-resources.json"],
        )

    def test_kms_deletions_and_global_resources_are_separate_evidence(self):
        result, commands, evidence = self.run_stubbed_live_proof(
            fail_flow_grant=True, capture_evidence=True
        )

        self.assertNotEqual(result.returncode, 0)
        api_destroy = commands.index("deploy/api destroy")
        kms_lookup = commands.index("kms describe-key", api_destroy)
        self.assertLess(api_destroy, kms_lookup)
        self.assertNotIn(
            "resourcegroupstaggingapi get-resources --resource-arn-list "
            "arn:aws:kms:",
            commands,
        )
        self.assertNotIn(
            "resourcegroupstaggingapi get-resources --resource-arn-list "
            "arn:aws:cloudfront:",
            commands,
        )
        kms = json.loads(evidence["11-kms-key-deletions.json"])
        self.assertEqual(kms[0]["keyState"], "PendingDeletion")
        self.assertIn("deletionDate", kms[0])
        global_resources = json.loads(evidence["11-global-resources.json"])
        self.assertEqual(
            global_resources[0]["address"],
            "aws_cloudfront_distribution.run_token_issuer[0]",
        )

    def test_clean_teardown_lists_no_leftovers(self):
        result, commands = self.run_stubbed_live_proof()

        self.assertIn("resourcegroupstaggingapi get-resources", commands)
        self.assertNotIn("LEFTOVER", result.stdout)

    def test_leftover_sweep_failure_never_changes_the_run_result(self):
        clean, _ = self.run_stubbed_live_proof(fail_flow_grant=True)
        result, commands = self.run_stubbed_live_proof(
            fail_flow_grant=True, fail_tag_sweep=True
        )

        self.assertEqual(result.returncode, clean.returncode)
        self.assertIn("resourcegroupstaggingapi get-resources", commands)
        self.assertIn("leftover sweep failed", result.stdout)

    def test_firewall_association_protection_is_lifted_just_before_backend_destroy(self):
        result, commands = self.run_stubbed_live_proof(fail_flow_grant=True)

        self.assertNotEqual(result.returncode, 0)
        disable = commands.index(
            "route53resolver update-firewall-rule-group-association "
            "--firewall-rule-group-association-id rslvr-frgassoc-proof "
            "--mutation-protection DISABLED"
        )
        settled = commands.index(
            "route53resolver get-firewall-rule-group-association "
            "--firewall-rule-group-association-id rslvr-frgassoc-proof",
            disable,
        )
        backend = commands.index("agentcore destroy")
        self.assertLess(commands.index("/api/v1/authority/flow-grants"), disable)
        self.assertLess(settled, backend)
        self.assertEqual(commands.count("update-firewall-rule-group-association"), 1)

    def test_backend_without_a_firewall_association_skips_the_protection_change(self):
        _, commands = self.run_stubbed_live_proof(
            fail_flow_grant=True, without_firewall_association=True
        )

        self.assertIn("agentcore destroy", commands)
        self.assertNotIn("firewall-rule-group-association", commands)

    def test_protection_change_failure_still_destroys_and_fails_the_run(self):
        result, commands = self.run_stubbed_live_proof(fail_protection_disable=True)

        self.assertNotEqual(result.returncode, 0)
        disable = commands.index("update-firewall-rule-group-association")
        backend = commands.index("agentcore destroy", disable)
        kit = commands.index("live-proof/kit destroy", backend)
        commands.index("deploy/api destroy", kit)

    def test_partial_closure_apply_is_removed_during_teardown(self):
        result, commands = self.run_stubbed_live_proof(fail_closure_apply=True)

        self.assertNotEqual(result.returncode, 0)
        closure_apply = commands.index("governance={} ")
        closure_removal = commands.index(
            "governance=null -chdir=" + str(ROOT / "deploy" / "live-proof" / "kit") + " apply",
            closure_apply,
        )
        self.assertLess(closure_apply, closure_removal)

    def test_live_evidence_directory_is_git_ignored(self):
        ignores = (ROOT / ".gitignore").read_text(encoding="utf-8").splitlines()
        self.assertIn("/.evidence/", ignores)

    def test_harness_uses_the_api_and_kit_owned_runtime_composition(self):
        source = SCRIPT.read_text(encoding="utf-8")
        self.assertIn('deploy/api', source)
        self.assertIn('deploy/live-proof/kit', source)
        self.assertIn('deploy/agentcore', source)
        self.assertNotIn('POST_CANCEL_PROBE_SCRIPT', source)
        self.assertIn("handler_contract.api_url", source)
        self.assertIn('"$script_dir/caller.py" invoke', source)
        self.assertIn('"$script_dir/caller.py" cancel', source)
        self.assertNotIn('"$script_dir/aws_http.py" presign-identity', source)
        for output_name in (
            "entry_gateway_arn",
            "entry_gateway_url",
            "cancel_function_url",
            "governor_function_name",
            "governor_renewal_function_name",
            "authority_table_name",
        ):
            self.assertIn(f"output -state=\"$backend_state\" -raw {output_name}", source)
        self.assertIn("dynamodb scan", source)

    def test_runbook_inventories_every_terraform_aws_resource(self):
        runbook = (ROOT / "deploy" / "live-proof" / "README.md").read_text(
            encoding="utf-8"
        )
        module_roots = (
            ROOT / "deploy" / "api",
            ROOT / "deploy" / "agentcore",
            ROOT / "deploy" / "kits" / "agentcore-agent",
            ROOT / "deploy" / "agentcore-runtime-closure",
        )
        declarations = set()
        for module_root in module_roots:
            for terraform_file in module_root.glob("*.tf"):
                declarations.update(
                    f"{kind}.{name}"
                    for kind, name in re.findall(
                        r'^resource\s+"(aws_[^"]+)"\s+"([^"]+)"',
                        terraform_file.read_text(encoding="utf-8"),
                        re.MULTILINE,
                    )
                )
        missing = sorted(address for address in declarations if f"`{address}`" not in runbook)
        self.assertEqual(missing, [])
        self.assertIn("closure → backend → kit → API", runbook)


if __name__ == "__main__":
    unittest.main()
