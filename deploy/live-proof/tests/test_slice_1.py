import os
import pathlib
import subprocess
import tempfile
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "deploy" / "live-proof" / "slice-1.sh"


class SliceOneProofTests(unittest.TestCase):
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
                "01 discovery-only install and registration",
                "02 discovery findings and inventory",
                "03 full-profile and kit-agent install",
                "04 FlowGrant registration and local sync",
                "05 governed entry invocation and returned session id",
                "06 allowed and refused tool evidence",
                "07 cancellation",
                "08 post-cancel tool refusal",
                "09 reverse-order teardown",
            ]
            offsets = [result.stdout.index(label) for label in expected]
            self.assertEqual(offsets, sorted(offsets))
            self.assertIn("DRY RUN: no AWS request or deployment was made", result.stdout)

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

    def test_live_evidence_directory_is_git_ignored(self):
        ignores = (ROOT / ".gitignore").read_text(encoding="utf-8").splitlines()
        self.assertIn("/.evidence/", ignores)


if __name__ == "__main__":
    unittest.main()
