import os
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "deploy/agentcore/scripts/probe-consent-response.sh"
SAFE = {
    "jsonrpc": "2.0",
    "id": 7301,
    "error": {
        "code": -32001,
        "message": "Consent is required before this tool can run.",
    },
}


class ConsentResponseProbeTest(unittest.TestCase):
    def run_probe(self, body: str, **environment: str) -> subprocess.CompletedProcess[str]:
        with tempfile.TemporaryDirectory() as directory:
            fake = Path(directory) / "curl"
            fake.write_text(
                """#!/usr/bin/env python3
import os
import pathlib
import sys

arguments = sys.argv[1:]
output = arguments[arguments.index("--output") + 1]
pathlib.Path(output).write_text(os.environ["FAKE_CURL_BODY"])
print(os.environ.get("FAKE_CURL_STATUS", "200"), end="")
"""
            )
            fake.chmod(fake.stat().st_mode | stat.S_IXUSR)
            variables = {
                **os.environ,
                "PATH": f"{directory}:{os.environ['PATH']}",
                "FAKE_CURL_BODY": body,
                "HYPERSHELL_GATEWAY_URL": "https://gateway.example.invalid/mcp",
                "HYPERSHELL_RUN_TOKEN": "private-run-token",
                "HYPERSHELL_CONSENT_TOOL": "configured-target___consent",
                **environment,
            }
            return subprocess.run(
                ["bash", str(SCRIPT)],
                text=True,
                capture_output=True,
                env=variables,
                check=False,
            )

    def test_accepts_only_the_fixed_safe_replacement(self) -> None:
        import json

        result = self.run_probe(json.dumps(SAFE))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            result.stdout,
            "PASS the RESPONSE interceptor replaced the consent URL with the fixed safe error.\n",
        )

    def test_refuses_the_original_url_or_any_extra_response_data_without_printing_it(self) -> None:
        import json

        private_url = "https://consent.example.invalid/private-value"
        bodies = [
            {
                "jsonrpc": "2.0",
                "id": 7301,
                "error": {
                    "code": -32042,
                    "message": "Open consent.",
                    "data": {"elicitations": [{"url": private_url}]},
                },
            },
            {**SAFE, "error": {**SAFE["error"], "data": {"url": private_url}}},
        ]
        for body in bodies:
            with self.subTest(body=body):
                result = self.run_probe(json.dumps(body))
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn(private_url, result.stdout + result.stderr)
                self.assertNotIn("private-run-token", result.stdout + result.stderr)

    def test_refuses_plain_http_before_calling_the_gateway(self) -> None:
        import json

        result = self.run_probe(
            json.dumps(SAFE), HYPERSHELL_GATEWAY_URL="http://gateway.example.invalid/mcp"
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("must be an HTTPS URL", result.stderr)


if __name__ == "__main__":
    unittest.main()
