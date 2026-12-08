import hashlib
import json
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
BASIC_TOOLS = ("cat", "cp", "cut", "mkdir")

# Like the real gh: without --repo it resolves the repository from the git checkout it runs in,
# and fails outside one.
FAKE_GH = """#!{python}
import json, os, sys
from pathlib import Path
argv = sys.argv[1:]
with open(os.environ["FAKE_GH_LOG"], "a") as log:
    log.write(json.dumps({{"cwd": os.getcwd(), "argv": argv}}) + "\\n")
cwd = Path.cwd()
in_checkout = any((parent / ".git").exists() for parent in [cwd, *cwd.parents])
if "--repo" not in argv and not in_checkout:
    sys.exit("failed to run git: fatal: not a git repository (or any of the parent directories): .git")
"""
REPO = "example-org/example-repo"

# Behaves like coreutils sha256sum for the two forms the script uses.
FAKE_SHA256SUM = """#!{python}
import hashlib, sys
args = sys.argv[1:]
if args[:2] == ["--check", "--strict"]:
    for line in open(args[2]):
        digest, name = line.rstrip("\\n").split("  ", 1)
        try:
            actual = hashlib.sha256(open(name, "rb").read()).hexdigest()
        except FileNotFoundError:
            sys.exit(1)
        if actual != digest:
            print(name + ": FAILED")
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
        self.built = self.root / "built"
        self.gh_log = self.root / "gh.log"
        self.gh_log.write_text("")

    def run_script(self, *args: str, **env: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [shutil.which("bash"), SCRIPT, *args],
            capture_output=True,
            text=True,
            cwd=self.root,
            env={
                "PATH": str(self.bin),
                "FAKE_GH_LOG": str(self.gh_log),
                "GITHUB_REPOSITORY": REPO,
                **env,
            },
        )

    def prepare(self) -> None:
        result = self.run_script("prepare", TAG, str(self.package), str(self.built))
        self.assertEqual(result.returncode, 0, result.stderr)

    def publish(self, *extra: str, **env: str) -> subprocess.CompletedProcess:
        return self.run_script("publish", TAG, str(self.built), *extra, **env)

    def gh_calls(self) -> list:
        return [json.loads(line) for line in self.gh_log.read_text().splitlines()]

    def test_prepare_writes_the_asset_and_its_checksum(self) -> None:
        self.prepare()

        self.assertEqual((self.built / ASSET).read_bytes(), PAYLOAD)
        self.assertEqual(
            (self.built / "SHA256SUMS").read_text(),
            f"{hashlib.sha256(PAYLOAD).hexdigest()}  {ASSET}\n",
        )
        self.assertEqual(self.gh_calls(), [])

    def test_dry_run_checks_the_built_assets_without_publishing(self) -> None:
        self.prepare()

        result = self.publish("--dry-run")

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("dry run", result.stdout)
        self.assertIn(hashlib.sha256(PAYLOAD).hexdigest(), result.stdout)
        self.assertIn(f"--repo {REPO}", result.stdout)
        calls = self.gh_calls()
        self.assertEqual([call["argv"] for call in calls], [["release", "list", "--repo", REPO, "--limit", "1"]])
        self.assertEqual(Path(calls[0]["cwd"]).resolve(), self.built.resolve())

    def test_publishes_the_built_assets_to_the_tag_release(self) -> None:
        self.prepare()

        result = self.publish(GITHUB_REF_TYPE="tag", GITHUB_REF_NAME=TAG)

        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.gh_calls()
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0]["argv"], ["release", "list", "--repo", REPO, "--limit", "1"])
        argv = calls[1]["argv"]
        # The assets directory is not a git checkout, as in the release job.
        self.assertEqual(Path(calls[1]["cwd"]).resolve(), self.built.resolve())
        self.assertFalse((self.built / ".git").exists())
        self.assertEqual(argv[:3], ["release", "create", TAG])
        self.assertEqual(argv[argv.index("--repo") + 1], REPO)
        self.assertIn("--verify-tag", argv)
        self.assertEqual(argv[argv.index("--title") + 1], TAG)
        self.assertIn(hashlib.sha256(PAYLOAD).hexdigest(), argv[argv.index("--notes") + 1])
        self.assertEqual(argv[-2:], [ASSET, "SHA256SUMS"])

    def test_refuses_an_asset_that_does_not_match_the_built_checksum(self) -> None:
        self.prepare()
        (self.built / ASSET).write_bytes(b"changed after the build")

        for extra, env in (((), {"GITHUB_REF_TYPE": "tag", "GITHUB_REF_NAME": TAG}), (("--dry-run",), {})):
            result = self.publish(*extra, **env)
            self.assertNotEqual(result.returncode, 0, extra)
            self.assertIn("does not match SHA256SUMS", result.stderr)
        self.assertEqual(self.gh_calls(), [])

    def test_refuses_checksums_that_do_not_list_exactly_the_asset(self) -> None:
        self.prepare()
        digest = hashlib.sha256(PAYLOAD).hexdigest()
        for sums in (
            f"{digest}  other.zip\n",
            f"{digest}  {ASSET}\n{digest}  extra.zip\n",
            "",
        ):
            (self.built / "SHA256SUMS").write_text(sums)
            result = self.publish("--dry-run")
            self.assertNotEqual(result.returncode, 0, sums)
            self.assertIn(f"SHA256SUMS must list exactly {ASSET}", result.stderr)
        self.assertEqual(self.gh_calls(), [])

    def test_refuses_to_publish_outside_the_matching_tag_build(self) -> None:
        self.prepare()
        for env in (
            {},
            {"GITHUB_REF_TYPE": "branch", "GITHUB_REF_NAME": TAG},
            {"GITHUB_REF_TYPE": "tag", "GITHUB_REF_NAME": "v0.2.0"},
        ):
            result = self.publish(**env)
            self.assertNotEqual(result.returncode, 0, env)
            self.assertIn("only from the build of tag", result.stderr)
        self.assertEqual(self.gh_calls(), [])

    def test_refuses_a_missing_or_malformed_repository(self) -> None:
        self.prepare()
        for repository in ("", "not-a-repo", "owner/name/extra", "owner/na me"):
            result = self.publish("--dry-run", GITHUB_REPOSITORY=repository)
            self.assertNotEqual(result.returncode, 0, repository)
            self.assertIn("GITHUB_REPOSITORY", result.stderr)
        self.assertEqual(self.gh_calls(), [])

    def test_fails_clearly_when_the_repository_releases_cannot_be_read(self) -> None:
        self.prepare()
        (self.bin / "gh").write_text("#!/bin/sh\nexit 1\n")

        result = self.publish("--dry-run")

        self.assertNotEqual(result.returncode, 0)
        self.assertIn(f"could not read the releases of {REPO}", result.stderr)

    def test_refuses_malformed_arguments(self) -> None:
        for args, message in (
            (("prepare", "main", str(self.package), str(self.built)), "release tag"),
            (("prepare", TAG, str(self.root / "missing.zip"), str(self.built)), "no package"),
            (("publish", TAG, str(self.root / "missing"), "--dry-run"), "no assets directory"),
            (("publish", TAG, str(self.built), "--force"), "usage"),
            (("release", TAG), "usage"),
        ):
            result = self.run_script(*args)
            self.assertNotEqual(result.returncode, 0, args)
            self.assertIn(message, result.stderr)
        self.assertEqual(self.gh_calls(), [])


if __name__ == "__main__":
    unittest.main()
