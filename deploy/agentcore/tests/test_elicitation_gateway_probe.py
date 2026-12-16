import importlib.util
import json
import os
from pathlib import Path
import signal
import stat
import subprocess
import tempfile
import time
import types
import unittest


ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "deploy/agentcore/scripts/probe-elicitation-gateway.sh"
INTERCEPTOR = ROOT / "deploy/agentcore/probes/elicitation/interceptor.py"
TARGET = ROOT / "deploy/agentcore/probes/elicitation/target.py"


def load(path: Path, name: str) -> types.ModuleType:
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Context:
    aws_request_id = "lambda-request"


class ElicitationProbeAssetsTest(unittest.TestCase):
    def test_target_serves_one_normal_one_consent_and_one_refusal_sentinel(self) -> None:
        target = load(TARGET, "elicitation_target")
        os.environ["PROBE_PATH"] = "private-probe-path"

        refused_path = target.handler({
            "rawPath": "/other-path",
            "body": json.dumps({"jsonrpc": "2.0", "id": 0, "method": "tools/list"}),
            "isBase64Encoded": False,
        }, Context())
        self.assertEqual(refused_path["statusCode"], 404)

        def call(request_id: int | str, method: str, params: dict | None = None) -> dict:
            event = {
                "rawPath": "/private-probe-path",
                "body": json.dumps({"jsonrpc": "2.0", "id": request_id, "method": method, **(
                    {"params": params} if params is not None else {}
                )}),
                "isBase64Encoded": False,
            }
            response = target.handler(event, Context())
            self.assertEqual(response["statusCode"], 200)
            return json.loads(response["body"])

        listed = call(1, "tools/list")
        self.assertEqual([tool["name"] for tool in listed["result"]["tools"]], ["normal", "consent", "refused"])
        self.assertEqual(call(2, "tools/call", {"name": "normal", "arguments": {}})["result"], {
            "content": [{"type": "text", "text": "ordinary-response"}],
        })
        consent = call(3, "tools/call", {"name": "consent", "arguments": {}})
        self.assertEqual(consent["error"]["code"], -32042)
        self.assertEqual(list(consent["error"]["data"]), ["elicitations"])
        self.assertEqual(list(consent["error"]["data"]["elicitations"][0]), ["url"])
        reached = call(4, "tools/call", {"name": "refused", "arguments": {}})
        self.assertEqual(reached["error"]["code"], -32603)

        with self.assertLogs(level="INFO") as records:
            call("private-id", "tools/call", {"name": "normal", "arguments": {}})
        self.assertNotIn("private-id", "\n".join(records.output))

    def test_interceptor_passes_responses_records_only_safe_shape_and_refuses_the_sentinel(self) -> None:
        interceptor = load(INTERCEPTOR, "elicitation_interceptor")
        request = {
            "jsonrpc": "2.0", "id": 8802, "method": "tools/call",
            "params": {"name": "probe-target___consent", "arguments": {"private": "do-not-record"}},
        }
        consent = {
            "jsonrpc": "2.0", "id": 8802,
            "error": {"code": -32042, "message": "Consent required", "data": {
                "elicitations": [{"url": "https://consent.example.invalid/private-value"}],
            }},
        }
        response_event = {"mcp": {
            "gatewayRequest": {"body": request},
            "gatewayResponse": {"statusCode": 200, "body": consent},
        }}

        with self.assertLogs(level="INFO") as records:
            output = interceptor.handler(response_event, Context())
        # These are the production envelopes in backends/agentcore/src/interceptor.rs:
        # passthrough() for requests and deny() for responses.
        self.assertEqual(output, {
            "interceptorOutputVersion": "1.0",
            "mcp": {"transformedGatewayResponse": {
                "statusCode": 200,
                "body": consent,
            }},
        })
        recorded = "\n".join(records.output)
        self.assertIn('"point":"RESPONSE"', recorded)
        self.assertIn('"response_code":-32042', recorded)
        self.assertIn('"has_url":true', recorded)
        self.assertIn('"is_error":false', recorded)
        self.assertNotIn("private-value", recorded)
        self.assertNotIn("do-not-record", recorded)

        private_id_event = json.loads(json.dumps(response_event))
        private_id_event["mcp"]["gatewayRequest"]["body"]["id"] = "private-id"
        private_id_event["mcp"]["gatewayResponse"]["body"]["error"]["code"] = "private-code"
        with self.assertLogs(level="INFO") as private_records:
            interceptor.handler(private_id_event, Context())
        private_recorded = "\n".join(private_records.output)
        self.assertNotIn("private-id", private_recorded)
        self.assertNotIn("private-code", private_recorded)

        allowed_request = json.loads(json.dumps(response_event))
        allowed_request["mcp"]["gatewayResponse"] = None
        allowed_request["mcp"]["gatewayRequest"]["body"]["id"] = 8801
        allowed_request["mcp"]["gatewayRequest"]["body"]["params"]["name"] = "probe-target___normal"
        allowed = interceptor.handler(allowed_request, Context())
        self.assertEqual(allowed, {
            "interceptorOutputVersion": "1.0",
            "mcp": {"transformedGatewayRequest": {
                "body": allowed_request["mcp"]["gatewayRequest"]["body"],
            }},
        })

        refused_request = json.loads(json.dumps(response_event))
        refused_request["mcp"]["gatewayResponse"] = None
        refused_request["mcp"]["gatewayRequest"]["body"]["id"] = 8803
        refused_request["mcp"]["gatewayRequest"]["body"]["params"]["name"] = "probe-target___refused"
        refused = interceptor.handler(refused_request, Context())
        self.assertEqual(refused["mcp"]["transformedGatewayResponse"]["body"]["error"], {
            "code": -32001,
            "message": "Refused by the request-side probe.",
        })


class ElicitationGatewayProbeScriptTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.directory = Path(self.temporary.name)
        self.bin = self.directory / "bin"
        self.bin.mkdir()
        self.calls = self.directory / "calls.jsonl"
        self.curl_calls = self.directory / "curl-calls.jsonl"
        self.marker = self.directory / "blocked"
        self._write_fake_aws()
        self._write_fake_curl()
        self._write_executable("sleep", "#!/bin/sh\nexit 0\n")

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def _write_executable(self, name: str, source: str) -> None:
        path = self.bin / name
        path.write_text(source)
        path.chmod(path.stat().st_mode | stat.S_IXUSR)

    def _write_fake_aws(self) -> None:
        self._write_executable("aws", r'''#!/usr/bin/env python3
import json, os, pathlib, sys, time
import zipfile
args = sys.argv[1:]
key = " ".join(args[:2])
record = {"key": key, "args": args}
for index, value in enumerate(args):
    if value == "--cli-input-json" and index + 1 < len(args):
        source = args[index + 1]
        if source.startswith("file://"):
            record["input"] = json.loads(pathlib.Path(source[7:]).read_text())
if "--zip-file" in args:
    source = args[args.index("--zip-file") + 1]
    record["zipEntries"] = zipfile.ZipFile(source[7:]).namelist()
with pathlib.Path(os.environ["FAKE_CALLS"]).open("a") as output:
    output.write(json.dumps(record) + "\n")
if key == os.environ.get("FAKE_BLOCK_ON"):
    pathlib.Path(os.environ["FAKE_MARKER"]).write_text("blocked")
    time.sleep(30)
if key in {os.environ.get("FAKE_FAIL_DELETE"), os.environ.get("FAKE_FAIL_ON")}:
    print("An error occurred (SimulatedException) when calling the operation: private-value", file=sys.stderr)
    raise SystemExit(1)
if key == "bedrock-agentcore-control get-gateway-target":
    calls = [json.loads(line) for line in pathlib.Path(os.environ["FAKE_CALLS"]).read_text().splitlines()]
    delete_positions = [index for index, call in enumerate(calls) if call["key"] == "bedrock-agentcore-control delete-gateway-target"]
    if delete_positions:
        delete_position = delete_positions[-1]
        deletion_polls = sum(
            call["key"] == "bedrock-agentcore-control get-gateway-target"
            for call in calls[delete_position + 1:]
        )
        if deletion_polls <= int(os.environ.get("FAKE_TARGET_DELETE_POLLS", "0")):
            print(json.dumps({"status": "DELETING"}))
            raise SystemExit(0)
        print("An error occurred (ResourceNotFoundException) when calling the operation: private-value", file=sys.stderr)
        raise SystemExit(1)
name = args[args.index("--role-name") + 1] if "--role-name" in args else ""
function = args[args.index("--function-name") + 1] if "--function-name" in args else ""
responses = {
    "sts get-caller-identity": {"Account": "aws"},
    "iam create-role": {"Role": {"Arn": "arn:aws:iam::aws:role/" + name}},
    "lambda create-function": {"FunctionArn": "arn:aws:lambda:us-east-1:aws:function:" + function},
    "lambda publish-version": {"Version": "1"},
    "lambda create-alias": {"AliasArn": "arn:aws:lambda:us-east-1:aws:function:" + function + ":live"},
    "lambda create-function-url-config": {"FunctionUrl": "https://target.example.invalid/"},
    "bedrock-agentcore-control create-gateway": {
        "gatewayId": "probe-gateway-abcdefghij",
        "gatewayUrl": "https://gateway.example.invalid/mcp",
        "status": "READY",
    },
    "bedrock-agentcore-control get-gateway": {"status": "READY"},
    "bedrock-agentcore-control create-gateway-target": {"targetId": "target-abcdefghij", "status": "READY"},
    "bedrock-agentcore-control get-gateway-target": {"status": "READY"},
    "logs filter-log-events": {"events": [
        {"message": "PROBE " + json.dumps({"point":"REQUEST","id":8801,"case":"normal"})},
        {"message": "PROBE " + json.dumps({"point":"RESPONSE","id":8801,"case":"normal","response_kind":"result","response_code":None,"has_url":False})},
        {"message": "PROBE " + json.dumps({"point":"REQUEST","id":8802,"case":"consent"})},
        {"message": "PROBE " + json.dumps({"point":"RESPONSE","id":8802,"case":"consent","response_kind":"error","response_code":-32042,"has_url":True})},
        {"message": "PROBE " + json.dumps({"point":"REQUEST","id":8803,"case":"refused","refused":True})},
        {"message": "PROBE " + json.dumps({"point":"RESPONSE","id":8803,"case":"refused","response_kind":"error","response_code":-32001,"has_url":False})},
    ]},
}
if key == "logs filter-log-events" and any("-target" in value for value in args):
    responses[key] = {"events": [
        {"message": "PROBE " + json.dumps({"id":8801,"case":"normal"})},
        {"message": "PROBE " + json.dumps({"id":8802,"case":"consent"})},
    ]}
if key == "logs filter-log-events" and os.environ.get("FAKE_INTERCEPTOR_CONSENT_RESULT") == "true" and not any("-target" in value for value in args):
    responses[key]["events"][3] = {"message": "PROBE " + json.dumps({
        "point":"RESPONSE","id":8802,"case":"consent",
        "response_kind":"result","response_code":None,"has_url":False,"is_error":True,
    })}
if key == "logs filter-log-events" and os.environ.get("FAKE_DROP_OPTIONAL_RESPONSES") == "true" and not any("-target" in value for value in args):
    responses[key]["events"] = [
        event for event in responses[key]["events"]
        if not (
            (payload := json.loads(event["message"].split("PROBE ", 1)[1]))["point"] == "RESPONSE"
            and payload["id"] in {8802, 8803}
        )
    ]
if key == "logs filter-log-events" and os.environ.get("FAKE_TARGET_MISMATCH") == "true" and any("-target" in value for value in args):
    responses[key] = {"events": [
        {"message": "PROBE " + json.dumps({"id":8801,"case":"normal"})},
        {"message": "PROBE " + json.dumps({"id":8801,"case":"normal"})},
    ]}
if os.environ.get("FAKE_NULL_GATEWAY_ID") == "true":
    responses["bedrock-agentcore-control create-gateway"]["gatewayId"] = None
    if key == "bedrock-agentcore-control list-gateways":
        calls = [json.loads(line) for line in pathlib.Path(os.environ["FAKE_CALLS"]).read_text().splitlines()]
        created = next(call for call in calls if call["key"] == "bedrock-agentcore-control create-gateway")
        responses[key] = {"items": [{
            "name": created["input"]["name"],
            "gatewayId": "probe-gateway-abcdefghij",
        }]}
print(json.dumps(responses.get(key, {})))
''')

    def _write_fake_curl(self) -> None:
        self._write_executable("curl", r'''#!/usr/bin/env python3
import json, os, pathlib, sys
args = sys.argv[1:]
request = json.loads(args[args.index("--data") + 1])
method = request["method"]
with pathlib.Path(os.environ["FAKE_CURL_CALLS"]).open("a") as output:
    output.write(json.dumps({"method": method, "args": args}) + "\n")
status = "200"
if method == "initialize":
    value = {"jsonrpc":"2.0","id":request["id"],"result":{
        "protocolVersion":"2025-11-25","capabilities":{"tools":{}},
        "serverInfo":{"name":"gateway","version":"1"},
    }}
elif method == "notifications/initialized":
    status = "202"
    value = None
elif method == "tools/list":
    aws_calls = [json.loads(line) for line in pathlib.Path(os.environ["FAKE_CALLS"]).read_text().splitlines()]
    target = next(call for call in aws_calls if call["key"] == "bedrock-agentcore-control create-gateway-target")
    target_name = target["input"]["name"]
    value = {"jsonrpc":"2.0","id":request["id"],"result":{"tools":[
        {"name":target_name + "___normal"},
        {"name":target_name + "___consent"},
        {"name":target_name + "___refused"},
    ]}}
else:
    name = request["params"]["name"].rsplit("___", 1)[-1]
if method == "tools/call" and name == "normal":
    value = {"jsonrpc":"2.0","id":request["id"],"result":{"content":[{"type":"text","text":"ordinary-response"}]}}
elif method == "tools/call" and name == "consent":
    value = {"jsonrpc":"2.0","id":request["id"],"error":{"code":-32042,"message":"Consent required","data":{"elicitations":[{"url":"https://consent.example.invalid/continue"}]}}}
elif method == "tools/call":
    value = {"jsonrpc":"2.0","id":request["id"],"error":{"code":-32001,"message":"Refused by the request-side probe."}}
if method == "tools/call" and name == "normal" and os.environ.get("FAKE_BAD_NORMAL") == "true":
    value["result"]["content"][0]["text"] = "private-value"
    value["result"]["extra"] = "private-result"
    value["extra"] = "private-top"
if method == "tools/call" and name == "consent" and os.environ.get("FAKE_CONSENT_RESULT") == "true":
    consent_text = "private-value"
    if os.environ.get("FAKE_CONSENT_RESULT_WITH_URL", "true") == "true":
        consent_text += " https://different.example.invalid/path"
    value = {"jsonrpc":"2.0","id":request["id"],"result":{
        "content":[{"type":"text","text":consent_text}],
        "isError":True,
    }}
    if os.environ.get("FAKE_CONSENT_RESULT_WITH_ERROR") == "true":
        value["error"] = {"code":-32042,"message":"Consent required"}
content_type = "text/event-stream" if os.environ.get("FAKE_SSE") == "true" else "application/json"
encoded = "" if value is None else json.dumps(value)
if value is not None and content_type == "text/event-stream":
    encoded = "event: message\ndata: " + encoded + "\n\n"
if "--dump-header" in args:
    headers = "HTTP/1.1 " + status + " Probe\r\nContent-Type: " + content_type + "\r\n"
    if method == "initialize":
        headers += "Mcp-Session-Id: session-private\r\n"
    pathlib.Path(args[args.index("--dump-header") + 1]).write_text(headers + "\r\n")
if "--output" in args:
    pathlib.Path(args[args.index("--output") + 1]).write_text(encoded)
if "--write-out" in args:
    print(status, end="")
elif "--output" not in args:
    print(encoded)
''')

    def environment(self, **extra: str) -> dict[str, str]:
        return {
            **os.environ,
            "PATH": f"{self.bin}:{os.environ['PATH']}",
            "AWS_REGION": "us-east-1",
            "FAKE_CALLS": str(self.calls),
            "FAKE_CURL_CALLS": str(self.curl_calls),
            "FAKE_MARKER": str(self.marker),
            "FAKE_CONSENT_RESULT": "true",
            "FAKE_CONSENT_RESULT_WITH_URL": "false",
            "FAKE_INTERCEPTOR_CONSENT_RESULT": "true",
            **extra,
        }

    def run_probe(self, *arguments: str, **environment: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["bash", str(SCRIPT), *arguments],
            cwd=ROOT,
            env=self.environment(**environment),
            text=True,
            capture_output=True,
            check=False,
        )

    def recorded_calls(self) -> list[dict]:
        if not self.calls.exists():
            return []
        return [json.loads(line) for line in self.calls.read_text().splitlines()]

    def recorded_curl_calls(self) -> list[dict]:
        if not self.curl_calls.exists():
            return []
        return [json.loads(line) for line in self.curl_calls.read_text().splitlines()]

    def test_default_is_a_dry_run_with_no_aws_call(self) -> None:
        result = self.run_probe()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.recorded_calls(), [])
        self.assertIn("DRY RUN", result.stdout)
        self.assertIn("--run", result.stdout)
        self.assertIn("Gateway with REQUEST and RESPONSE interception", result.stdout)

    def test_run_parses_the_real_gateway_id_shape_proves_all_paths_and_cleans_everything(self) -> None:
        result = self.run_probe("--run", FAKE_TARGET_DELETE_POLLS="2")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("PASS ordinary allowed tool response passed through unchanged", result.stdout)
        self.assertIn(
            "PASS AgentCore converted the consent error to isError and removed its URL before the caller",
            result.stdout,
        )
        self.assertIn("PASS request-side refusal remained refused with RESPONSE interception", result.stdout)
        self.assertIn("LEFTOVER none", result.stdout)
        self.assertNotIn("private-value", result.stdout + result.stderr)

        calls = self.recorded_calls()
        gateway = next(call for call in calls if call["key"] == "bedrock-agentcore-control create-gateway")
        self.assertEqual(gateway["input"]["interceptorConfigurations"][0]["interceptionPoints"], [
            "REQUEST", "RESPONSE",
        ])
        target = next(call for call in calls if call["key"] == "bedrock-agentcore-control create-gateway-target")
        self.assertIn("mcpServer", target["input"]["targetConfiguration"]["mcp"])
        functions = [call for call in calls if call["key"] == "lambda create-function"]
        self.assertEqual([call["zipEntries"] for call in functions], [["target.py"], ["interceptor.py"]])
        permissions = [
            call["args"][call["args"].index("--action") + 1]
            for call in calls if call["key"] == "lambda add-permission"
        ]
        self.assertEqual(permissions, ["lambda:InvokeFunctionUrl", "lambda:InvokeFunction"])
        keys = [call["key"] for call in calls]
        get_gateway = next(call for call in calls if call["key"] == "bedrock-agentcore-control get-gateway")
        self.assertEqual(
            get_gateway["args"][get_gateway["args"].index("--gateway-identifier") + 1],
            "probe-gateway-abcdefghij",
        )
        self.assertNotIn("null", " ".join(argument for call in calls for argument in call["args"]))
        self.assertLess(keys.index("bedrock-agentcore-control delete-gateway-target"),
                        keys.index("bedrock-agentcore-control delete-gateway"))
        delete_target = keys.index("bedrock-agentcore-control delete-gateway-target")
        delete_gateway = keys.index("bedrock-agentcore-control delete-gateway")
        self.assertGreaterEqual(
            keys[delete_target + 1:delete_gateway].count("bedrock-agentcore-control get-gateway-target"),
            3,
        )
        self.assertIn("lambda delete-function", keys)
        self.assertIn("iam delete-role", keys)
        curl_calls = self.recorded_curl_calls()
        self.assertEqual([call["method"] for call in curl_calls], [
            "initialize",
            "notifications/initialized",
            "tools/list",
            "tools/call",
            "tools/call",
            "tools/call",
        ])
        for call in curl_calls[1:]:
            self.assertIn("mcp-session-id: session-private", call["args"])
            self.assertIn("mcp-protocol-version: 2025-11-25", call["args"])

    def test_run_accepts_sse_framing_by_content_type(self) -> None:
        result = self.run_probe("--run", FAKE_SSE="true")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("PASS ordinary allowed tool response passed through unchanged", result.stdout)
        self.assertIn("LEFTOVER none", result.stdout)

    def test_unknown_argument_refuses_before_any_aws_call(self) -> None:
        result = self.run_probe("--now")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.recorded_calls(), [])

    def test_null_gateway_id_is_treated_as_unknown_and_discovered_by_name(self) -> None:
        result = self.run_probe("--run", FAKE_NULL_GATEWAY_ID="true")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.recorded_calls()
        self.assertIn("bedrock-agentcore-control list-gateways", [call["key"] for call in calls])
        self.assertNotIn("null", " ".join(argument for call in calls for argument in call["args"]))

    def test_cleanup_failure_is_reported_with_only_the_leftover_identifier(self) -> None:
        result = self.run_probe("--run", FAKE_FAIL_DELETE="bedrock-agentcore-control delete-gateway")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("LEFTOVER gateway probe-gateway-abcdefghij", result.stdout)
        self.assertIn(
            "FAIL step=bedrock-agentcore-control delete-gateway aws_error=SimulatedException",
            result.stderr,
        )
        self.assertNotIn("private-value", result.stdout + result.stderr)

    def test_aws_failure_reports_only_the_step_and_error_code_before_cleanup(self) -> None:
        result = self.run_probe(
            "--run",
            FAKE_FAIL_ON="bedrock-agentcore-control create-gateway-target",
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "FAIL step=bedrock-agentcore-control create-gateway-target aws_error=SimulatedException",
            result.stderr,
        )
        self.assertNotIn("private-value", result.stdout + result.stderr)
        self.assertIn("LEFTOVER none", result.stdout)

    def test_ordinary_failure_prints_only_json_rpc_and_content_shape(self) -> None:
        result = self.run_probe("--run", FAKE_BAD_NORMAL="true")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("SAFE_SHAPE ordinary", result.stderr)
        self.assertIn(
            'SAFE_HTTP ordinary status=200 content_type=application/json top_keys=["extra","id","jsonrpc","result"]',
            result.stderr,
        )
        self.assertIn('"key":"jsonrpc","type":"string"', result.stderr)
        self.assertIn('"key":"content","type":"array"', result.stderr)
        self.assertIn('"key":"text","type":"string"', result.stderr)
        self.assertNotIn("private-value", result.stdout + result.stderr)
        self.assertNotIn("private-result", result.stdout + result.stderr)
        self.assertNotIn("private-top", result.stdout + result.stderr)
        self.assertIn("LEFTOVER none", result.stdout)

    def test_any_url_shaped_string_in_the_caller_body_is_refused(self) -> None:
        result = self.run_probe(
            "--run",
            FAKE_CONSENT_RESULT_WITH_URL="true",
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("SAFE_SHAPE consent", result.stderr)
        self.assertIn('"key":"isError","type":"boolean"', result.stderr)
        self.assertIn('"key":"text","type":"string"', result.stderr)
        self.assertIn('"is_error":true', result.stderr)
        self.assertIn(
            "SAFE_CONSENT caller_has_jsonrpc_error=false caller_has_url=true interceptor_saw_ordinary_response=true interceptor_saw_error_32042=false interceptor_saw_result=true interceptor_saw_result_is_error=true",
            result.stderr,
        )
        self.assertNotIn("private-value", result.stdout + result.stderr)
        self.assertNotIn("different.example.invalid/path", result.stdout + result.stderr)
        self.assertIn("LEFTOVER none", result.stdout)

    def test_any_json_rpc_error_in_an_otherwise_valid_converted_result_is_refused(self) -> None:
        result = self.run_probe(
            "--run",
            FAKE_CONSENT_RESULT_WITH_ERROR="true",
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "SAFE_CONSENT caller_has_jsonrpc_error=true caller_has_url=false interceptor_saw_ordinary_response=true interceptor_saw_error_32042=false interceptor_saw_result=true interceptor_saw_result_is_error=true",
            result.stderr,
        )
        self.assertIn(
            "FAIL step=validate elicitation conversion aws_error=UnexpectedResponse",
            result.stderr,
        )
        self.assertNotIn("consent.example.invalid/continue", result.stdout + result.stderr)
        self.assertIn("LEFTOVER none", result.stdout)

    def test_missing_consent_and_refusal_response_events_do_not_mask_the_finding(self) -> None:
        result = self.run_probe(
            "--run",
            FAKE_CONSENT_RESULT="true",
            FAKE_CONSENT_RESULT_WITH_URL="false",
            FAKE_DROP_OPTIONAL_RESPONSES="true",
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "SAFE_CONSENT caller_has_jsonrpc_error=false caller_has_url=false interceptor_saw_ordinary_response=true interceptor_saw_error_32042=false interceptor_saw_result=false interceptor_saw_result_is_error=false",
            result.stderr,
        )
        self.assertIn(
            "FAIL step=validate elicitation observation aws_error=UnexpectedObservation",
            result.stderr,
        )
        self.assertNotIn("FAIL step=validate refusal observation", result.stderr)
        self.assertNotIn("private-value", result.stdout + result.stderr)
        self.assertIn("LEFTOVER none", result.stdout)

    def test_sigterm_runs_cleanup_for_every_resource_created_so_far(self) -> None:
        process = subprocess.Popen(
            ["bash", str(SCRIPT), "--run"],
            cwd=ROOT,
            env=self.environment(FAKE_BLOCK_ON="bedrock-agentcore-control create-gateway"),
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True,
        )
        deadline = time.time() + 10
        while not self.marker.exists() and time.time() < deadline:
            time.sleep(0.05)
        self.assertTrue(self.marker.exists(), "probe did not reach the blocking create call")
        os.killpg(process.pid, signal.SIGTERM)
        stdout, stderr = process.communicate(timeout=10)
        self.assertNotEqual(process.returncode, 0, stdout + stderr)
        keys = [call["key"] for call in self.recorded_calls()]
        self.assertIn("lambda delete-function", keys)
        self.assertIn("iam delete-role", keys)


if __name__ == "__main__":
    unittest.main()
