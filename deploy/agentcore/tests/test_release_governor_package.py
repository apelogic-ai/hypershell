import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).parents[1] / "scripts" / "release-governor-package.sh"
TAG = "v0.1.0"
ASSET = f"hypershell-agentcore-governor-{TAG}-arm64.zip"
PAYLOAD = b"PK\x03\x04 example governor package"
BASIC_TOOLS = ("cat", "cp", "cut", "mkdir", "rm")

FAKE_GH = """#!{python}
import json, os, sys
with open(os.environ["FAKE_GH_LOG"], "a") as log:
    log.write(json.dumps({{"cwd": os.getcwd(), "argv": sys.argv[1:]}}) + "\\n")
"""

FAKE_SHA256SUM = """#!{python}
import hashlib, os, sys
args = sys.argv[1:]
if args[:2] == ["--check", "--strict"]:
    if os.environ.get("FAKE_CHECK_FAIL") == "1":
        sys.exit(1)
    for line in open(args[2]):
        digest, name = line.rstrip("\\n").split("  ", 1)
        if hashlib.sha256(open(name, "rb").read()).hexdigest() != digest:
            sys.exit(1)
    sys.exit(0)
path = args[-1]
print(hashlib.sha256(open(path, "rb").read()).hexdigest() + "  " + path)
"""


class ReleaseGovernorPackageTests(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        for tool in BASIC_TOOLS:
            (self.bin / tool).symlink_to(shutil.which(tool))
        for name, body in (("gh", FAKE_GH), ("sha256sum", FAKE_SHA256SUM)):
            path = self.bin / name
            path.write_text(body.format(python=sys.executable))
            path.chmod(0o755)
        self.package = self.root / "bootstrap.zip"
        self.package.write_bytes(PAYLOAD)
        self.out = self.root / "dist"
        self.gh_log = self.root / "gh.log"
        self.gh_log.write_text("")

    def run_script(self, *args: str, **env: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [shutil.which("bash"), SCRIPT, *args],
            capture_output=True,
            text=True,
            cwd=self.root,
            env={"PATH": str(self.bin), "FAKE_GH_LOG": str(self.gh_log), **env},
        )

    def gh_calls(self) -> list:
        return [json.loads(line) for line in self.gh_log.read_text().splitlines()]

    def test_dry_run_writes_the_asset_and_checksums_without_publishing(self) -> None:
        result = self.run_script(TAG, str(self.package), str(self.out))

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.out / ASSET).read_bytes(), PAYLOAD)
        self.assertEqual(
            (self.out / "SHA256SUMS").read_text(),
            f"{hashlib.sha256(PAYLOAD).hexdigest()}  {ASSET}\n",
        )
        self.assertIn("dry run", result.stdout)
        self.assertEqual(self.gh_calls(), [])

    def test_publishes_the_asset_and_checksums_to_the_tag_release(self) -> None:
        result = self.run_script(
            TAG, str(self.package), str(self.out), "--publish",
            GITHUB_REF_TYPE="tag", GITHUB_REF_NAME=TAG,
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.gh_calls()
        self.assertEqual(len(calls), 1)
        argv = calls[0]["argv"]
        self.assertEqual(Path(calls[0]["cwd"]).resolve(), self.out.resolve())
        self.assertEqual(argv[:3], ["release", "create", TAG])
        self.assertIn("--verify-tag", argv)
        self.assertEqual(argv[argv.index("--title") + 1], TAG)
        self.assertIn(hashlib.sha256(PAYLOAD).hexdigest(), argv[argv.index("--notes") + 1])
        self.assertEqual(argv[-2:], [ASSET, "SHA256SUMS"])

    def test_refuses_to_publish_outside_the_matching_tag_build(self) -> None:
        for env in (
            {},
            {"GITHUB_REF_TYPE": "branch", "GITHUB_REF_NAME": TAG},
            {"GITHUB_REF_TYPE": "tag", "GITHUB_REF_NAME": "v0.2.0"},
        ):
            result = self.run_script(TAG, str(self.package), str(self.out), "--publish", **env)
            self.assertNotEqual(result.returncode, 0, env)
            self.assertIn("only from the build of tag", result.stderr)
        self.assertEqual(self.gh_calls(), [])

    def test_refuses_to_publish_when_the_checksums_do_not_verify(self) -> None:
        result = self.run_script(
            TAG, str(self.package), str(self.out), "--publish",
            GITHUB_REF_TYPE="tag", GITHUB_REF_NAME=TAG, FAKE_CHECK_FAIL="1",
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not match SHA256SUMS", result.stderr)
        self.assertEqual(self.gh_calls(), [])

    def test_refuses_a_malformed_tag_or_a_missing_package(self) -> None:
        for args, message in (
            (("main", str(self.package), str(self.out)), "release tag"),
            ((TAG, str(self.root / "missing.zip"), str(self.out)), "no package"),
            ((TAG, str(self.package)), "usage"),
        ):
            result = self.run_script(*args)
            self.assertNotEqual(result.returncode, 0, args)
            self.assertIn(message, result.stderr)
        self.assertEqual(self.gh_calls(), [])


if __name__ == "__main__":
    unittest.main()
