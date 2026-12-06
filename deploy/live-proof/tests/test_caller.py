import datetime
import pathlib
import sys
import tempfile
import unittest
import urllib.parse
from email.message import Message
from unittest import mock

from botocore.credentials import Credentials


LIVE_PROOF = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(LIVE_PROOF))

import caller  # noqa: E402


ENTRY_ARN = "arn:aws:bedrock-agentcore:us-west-2:123456789012:gateway/example"
CREDS = Credentials("access-example", "secret-example", "session-example")
FIXED_TIME = datetime.datetime(2026, 1, 2, 3, 4, 5, tzinfo=datetime.timezone.utc)


class FixedDatetime(datetime.datetime):
    @classmethod
    def utcnow(cls):
        return FIXED_TIME.replace(tzinfo=None)


class NetworkResponse:
    def __init__(self, status=200, headers=None, body=b"{}"):
        self.status = status
        self.headers = Message()
        for name, value in (headers or {}).items():
            self.headers.add_header(name, value)
        self._body = body

    def read(self):
        return self._body


class RecordingOpener:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.requests = []
        self.timeouts = []

    def __call__(self, request, timeout=None):
        self.requests.append(request)
        self.timeouts.append(timeout)
        return self.responses.pop(0)


class CallerExampleTests(unittest.TestCase):
    @mock.patch("botocore.auth.datetime.datetime", FixedDatetime)
    def test_identity_header_binds_gateway_region_and_sixty_second_expiry(self):
        headers = caller.entry_headers("us-west-2", ENTRY_ARN, credentials=CREDS)
        other = caller.entry_headers(
            "us-west-2",
            ENTRY_ARN.replace("example", "other"),
            credentials=CREDS,
        )

        self.assertEqual(
            set(headers),
            {
                "accept",
                "content-type",
                "x-hypershell-entry",
                "x-hypershell-aws-identity",
            },
        )
        self.assertEqual(headers["accept"], "application/json")
        self.assertEqual(headers["content-type"], "application/json")
        self.assertEqual(headers["x-hypershell-entry"], ENTRY_ARN)
        identity = urllib.parse.urlsplit(headers["x-hypershell-aws-identity"])
        query = urllib.parse.parse_qs(identity.query)
        self.assertEqual(identity.netloc, "sts.us-west-2.amazonaws.com")
        self.assertEqual(query["Action"], ["GetCallerIdentity"])
        self.assertEqual(query["Version"], ["2011-06-15"])
        self.assertEqual(query["X-Amz-Expires"], ["60"])
        self.assertIn("/us-west-2/sts/aws4_request", query["X-Amz-Credential"][0])
        self.assertIn("x-hypershell-entry", query["X-Amz-SignedHeaders"][0])
        self.assertNotEqual(
            query["X-Amz-Signature"],
            urllib.parse.parse_qs(
                urllib.parse.urlsplit(other["x-hypershell-aws-identity"]).query
            )["X-Amz-Signature"],
        )

    @mock.patch("botocore.auth.datetime.datetime", FixedDatetime)
    def test_invocation_uses_the_identity_headers_and_returns_the_session_run_id(
        self,
    ):
        opener = RecordingOpener(
            NetworkResponse(
                headers={
                    "X-Amzn-Bedrock-AgentCore-Runtime-Session-Id": "run-example"
                },
                body=b'{"result":"accepted"}',
            )
        )

        response = caller.invoke_entry(
            region="us-west-2",
            entry_arn=ENTRY_ARN,
            entry_url="https://entry.example.invalid",
            invocation_path="/target-example/invocations",
            body=b'{"request":"example"}',
            credentials=CREDS,
            opener=opener,
        )

        self.assertEqual(caller.run_id(response), "run-example")
        request = opener.requests[0]
        self.assertEqual(request.full_url, "https://entry.example.invalid/target-example/invocations")
        self.assertEqual(request.method, "POST")
        self.assertEqual(request.data, b'{"request":"example"}')
        self.assertEqual(opener.timeouts, [None])
        self.assertEqual(request.headers["Accept"], "application/json")
        self.assertEqual(request.headers["Content-type"], "application/json")
        self.assertEqual(request.headers["X-hypershell-entry"], ENTRY_ARN)
        self.assertTrue(
            request.headers["X-hypershell-aws-identity"].startswith(
                "https://sts.us-west-2.amazonaws.com/"
            )
        )
        self.assertIn("/bedrock-agentcore/aws4_request", request.headers["Authorization"])

    @mock.patch("botocore.auth.datetime.datetime", FixedDatetime)
    def test_status_and_cancel_sign_the_exact_run_api_paths_without_aws_calls(self):
        opener = RecordingOpener(NetworkResponse(), NetworkResponse())

        caller.read_status(
            region="us-west-2",
            run_api_url="https://run-api.example.invalid/",
            run_id="run/example",
            credentials=CREDS,
            opener=opener,
        )
        caller.cancel_run(
            region="us-west-2",
            run_api_url="https://run-api.example.invalid/",
            run_id="run/example",
            credentials=CREDS,
            opener=opener,
        )

        status, cancel = opener.requests
        self.assertEqual(
            status.full_url,
            "https://run-api.example.invalid/api/v1/runs/run%2Fexample",
        )
        self.assertEqual(status.method, "GET")
        self.assertEqual(
            cancel.full_url,
            "https://run-api.example.invalid/api/v1/runs/run%2Fexample/cancel",
        )
        self.assertEqual(cancel.method, "POST")
        for request in (status, cancel):
            self.assertIn("/lambda/aws4_request", request.headers["Authorization"])

    def test_run_id_refuses_missing_or_ambiguous_session_headers(self):
        for headers in (
            {},
            {caller.SESSION_HEADER: []},
            {caller.SESSION_HEADER: ["run-one", "run-two"]},
        ):
            with self.subTest(headers=headers):
                with self.assertRaisesRegex(ValueError, "session header"):
                    caller.run_id(caller.HttpResponse(200, headers, b"{}"))

    @mock.patch("botocore.auth.datetime.datetime", FixedDatetime)
    def test_direct_runtime_invocation_encodes_the_arn_and_qualifier(self):
        opener = RecordingOpener(NetworkResponse(status=400))

        response = caller.invoke_runtime(
            region="us-west-2",
            runtime_arn="arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/example",
            qualifier="DEFAULT",
            body=b'{"request":"example"}',
            credentials=CREDS,
            opener=opener,
            timeout=17,
        )

        self.assertEqual(response.status, 400)
        request = opener.requests[0]
        self.assertEqual(
            request.full_url,
            "https://bedrock-agentcore.us-west-2.amazonaws.com/"
            "runtimes/arn%3Aaws%3Abedrock-agentcore%3Aus-west-2%3A123456789012%3A"
            "runtime%2Fexample/invocations?qualifier=DEFAULT",
        )
        self.assertEqual(request.method, "POST")
        self.assertEqual(request.data, b'{"request":"example"}')
        self.assertEqual(opener.timeouts, [17])
        self.assertEqual(request.headers["Content-type"], "application/json")
        self.assertEqual(request.headers["Accept"], "application/json")
        self.assertIn(
            "/bedrock-agentcore/aws4_request", request.headers["Authorization"]
        )

    def test_http_refusal_body_and_headers_are_preserved(self):
        response = caller.HttpResponse(
            403,
            {"content-type": ["application/json"]},
            b'{"code":"refused","reason":"The request was not accepted."}',
        )
        with tempfile.TemporaryDirectory() as temporary:
            root = pathlib.Path(temporary)
            headers_file = root / "headers.json"
            output = root / "body.json"

            with self.assertRaisesRegex(SystemExit, "status 403"):
                caller.aws_http.write_response(
                    response,
                    headers_file=headers_file,
                    output=output,
                )

            self.assertEqual(
                headers_file.read_text(encoding="utf-8"),
                '{"content-type": ["application/json"]}',
            )
            self.assertEqual(output.read_bytes(), response.body)


if __name__ == "__main__":
    unittest.main()
