import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).parents[1] / "scripts" / "fetch-governor-package.sh"
VERSION = "v0.1.0"
ASSET = f"hypershell-agentcore-governor-{VERSION}-arm64.zip"
FILENAME = f".terraform/hypershell/{ASSET}"
URL = f"https://github.com/apelogic-ai/hypershell/releases/download/{VERSION}/{ASSET}"
PAYLOAD = b"PK\x03\x04 example governor package"
BASIC_TOOLS = ("cat", "cut", "sed", "mkdir", "rm", "mv", "base64")

FAKE_CURL = """#!{python}
import os, shutil, sys
with open(os.environ["FAKE_CURL_LOG"], "a") as log:
    log.write(sys.argv[-1] + "\\n")
if os.environ.get("FAKE_CURL_FAIL") == "1":
    sys.exit(22)
output = sys.argv[sys.argv.index("--output") + 1]
shutil.copyfile(os.environ["FAKE_PAYLOAD"], output)
"""

FAKE_SHA256SUM = """#!{python}
import hashlib, sys
path = sys.argv[-1]
print(hashlib.sha256(open(path, "rb").read()).hexdigest() + "  " + path)
"""

FAKE_SHASUM = """#!{python}
import hashlib, sys
if sys.argv[1:3] != ["-a", "256"]:
    sys.exit("shasum fake expects -a 256")
path = sys.argv[-1]
print(hashlib.sha256(open(path, "rb").read()).hexdigest() + "  " + path)
"""


class FetchGovernorPackageTests(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        self.work = self.root / "work"
        self.work.mkdir()
        self.bin = self.root / "bin"
        self.bin.mkdir()
        for tool in BASIC_TOOLS:
            (self.bin / tool).symlink_to(shutil.which(tool))
        self.payload = self.root / "payload.zip"
        self.payload.write_bytes(PAYLOAD)
        self.curl_log = self.root / "curl.log"
        self.curl_log.write_text("")

    def tool(self, name: str, body: str) -> None:
        path = self.bin / name
        path.write_text(body.format(python=sys.executable))
        path.chmod(0o755)

    def run_script(self, sha256: str, version: str = VERSION, **env: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [shutil.which("bash"), SCRIPT],
            input=json.dumps({"version": version, "sha256": sha256}),
            capture_output=True,
            text=True,
            cwd=self.work,
            env={
                "PATH": str(self.bin),
                "FAKE_CURL_LOG": str(self.curl_log),
                "FAKE_PAYLOAD": str(self.payload),
                **env,
            },
        )

    def assert_verified_result(self, result: subprocess.CompletedProcess) -> None:
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            json.loads(result.stdout),
            {
                "filename": FILENAME,
                "base64sha256": base64.b64encode(hashlib.sha256(PAYLOAD).digest()).decode(),
            },
        )
        self.assertEqual((self.work / FILENAME).read_bytes(), PAYLOAD)

    def test_downloads_and_verifies_the_package_with_sha256sum(self) -> None:
        self.tool("curl", FAKE_CURL)
        self.tool("sha256sum", FAKE_SHA256SUM)

        result = self.run_script(hashlib.sha256(PAYLOAD).hexdigest())

        self.assert_verified_result(result)
        self.assertEqual(self.curl_log.read_text().splitlines(), [URL])

    def test_verifies_the_package_with_shasum_when_sha256sum_is_absent(self) -> None:
        self.tool("curl", FAKE_CURL)
        self.tool("shasum", FAKE_SHASUM)

        result = self.run_script(hashlib.sha256(PAYLOAD).hexdigest())

        self.assert_verified_result(result)

    def test_refuses_a_package_that_does_not_match_the_expected_hash(self) -> None:
        self.tool("curl", FAKE_CURL)
        self.tool("sha256sum", FAKE_SHA256SUM)

        result = self.run_script("0" * 64)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not match the expected sha256", result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertEqual(list((self.work / ".terraform" / "hypershell").iterdir()), [])

    def test_reuses_a_verified_cached_package_without_downloading(self) -> None:
        self.tool("curl", FAKE_CURL)
        self.tool("sha256sum", FAKE_SHA256SUM)
        cached = self.work / FILENAME
        cached.parent.mkdir(parents=True)
        cached.write_bytes(PAYLOAD)

        result = self.run_script(hashlib.sha256(PAYLOAD).hexdigest(), FAKE_CURL_FAIL="1")

        self.assert_verified_result(result)
        self.assertEqual(self.curl_log.read_text(), "")

    def test_replaces_a_cached_package_that_does_not_match(self) -> None:
        self.tool("curl", FAKE_CURL)
        self.tool("sha256sum", FAKE_SHA256SUM)
        cached = self.work / FILENAME
        cached.parent.mkdir(parents=True)
        cached.write_bytes(b"tampered")

        result = self.run_script(hashlib.sha256(PAYLOAD).hexdigest())

        self.assert_verified_result(result)
        self.assertEqual(self.curl_log.read_text().splitlines(), [URL])

    def test_fails_clearly_without_a_hash_tool(self) -> None:
        self.tool("curl", FAKE_CURL)

        result = self.run_script(hashlib.sha256(PAYLOAD).hexdigest())

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("install sha256sum or shasum", result.stderr)
        self.assertEqual(self.curl_log.read_text(), "")

    def test_fails_clearly_without_curl(self) -> None:
        self.tool("sha256sum", FAKE_SHA256SUM)

        result = self.run_script(hashlib.sha256(PAYLOAD).hexdigest())

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("install curl", result.stderr)

    def test_fails_clearly_when_the_download_fails(self) -> None:
        self.tool("curl", FAKE_CURL)
        self.tool("sha256sum", FAKE_SHA256SUM)

        result = self.run_script(hashlib.sha256(PAYLOAD).hexdigest(), FAKE_CURL_FAIL="1")

        self.assertNotEqual(result.returncode, 0)
        self.assertIn(f"could not download {ASSET}", result.stderr)
        self.assertEqual(list((self.work / ".terraform" / "hypershell").iterdir()), [])

    def test_refuses_a_malformed_version_or_hash(self) -> None:
        self.tool("curl", FAKE_CURL)
        self.tool("sha256sum", FAKE_SHA256SUM)

        for version, sha256, message in [
            ("v0.1.0/../../x", hashlib.sha256(PAYLOAD).hexdigest(), "version"),
            ("main", hashlib.sha256(PAYLOAD).hexdigest(), "version"),
            (VERSION, "ABC", "sha256"),
        ]:
            result = self.run_script(sha256, version=version)
            self.assertNotEqual(result.returncode, 0, version)
            self.assertIn(message, result.stderr)
        self.assertEqual(self.curl_log.read_text(), "")


if __name__ == "__main__":
    unittest.main()
