import os
import pathlib
import re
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
                "01 API installation and private enrollment",
                "02 kit agent discovery posture",
                "03 discovery-only install and registration",
                "04 discovery findings and inventory",
                "05 full-profile governed target",
                "06 kit-owned runtime closure",
                "07 FlowGrant admission and local sync",
                "08 repeating governed entry invocation",
                "09 cancellation",
                "10 allowed then post-cancel refused evidence",
                "11 reverse-order teardown",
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

    def test_harness_uses_the_api_and_kit_owned_runtime_composition(self):
        source = SCRIPT.read_text(encoding="utf-8")
        self.assertIn('deploy/api', source)
        self.assertIn('deploy/live-proof/kit', source)
        self.assertIn('deploy/agentcore', source)
        self.assertNotIn('POST_CANCEL_PROBE_SCRIPT', source)
        self.assertIn("handler_contract.api_url", source)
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
