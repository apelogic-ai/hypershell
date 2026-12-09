import base64
import json
from pathlib import Path
import shutil
import subprocess
import sys
import unittest


SCRIPT = Path(__file__).parents[1] / "scripts" / "rsa_public_key_to_jwk.py"


def convert(pem: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, SCRIPT], input=json.dumps({"pem": pem}), capture_output=True, text=True
    )


def decode(value: str) -> int:
    return int.from_bytes(base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)), "big")


@unittest.skipUnless(shutil.which("openssl"), "needs openssl to make a real key")
class RsaPublicKeyConversionTests(unittest.TestCase):
    def public_key(self, *arguments: str) -> tuple[str, str]:
        private = subprocess.run(
            ["openssl", "genpkey", *arguments], capture_output=True, check=True, text=True
        ).stdout
        pem = subprocess.run(
            ["openssl", "pkey", "-pubout"], input=private, capture_output=True, check=True, text=True
        ).stdout
        return private, pem

    def test_converts_a_real_rsa_4096_public_key_to_its_modulus_and_exponent(self) -> None:
        _, pem = self.public_key("-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:4096")
        expected = subprocess.run(
            ["openssl", "rsa", "-pubin", "-noout", "-modulus"], input=pem, capture_output=True, check=True, text=True
        ).stdout.strip().split("=", 1)[1]

        result = convert(pem)

        self.assertEqual(result.returncode, 0, result.stderr)
        jwk = json.loads(result.stdout)
        self.assertEqual(sorted(jwk), ["e", "n"])
        self.assertEqual(decode(jwk["n"]), int(expected, 16))
        self.assertEqual(decode(jwk["n"]).bit_length(), 4096)
        self.assertEqual(decode(jwk["e"]), 65537)
        self.assertNotIn("=", jwk["n"] + jwk["e"])

    def test_refuses_a_key_that_is_not_rsa_and_prints_nothing(self) -> None:
        _, ec_pem = self.public_key("-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256")
        for pem in [ec_pem, "-----BEGIN PUBLIC KEY-----\nMAMCAQE=\n-----END PUBLIC KEY-----", "not a key"]:
            result = convert(pem)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, "")

    def test_never_accepts_a_private_key(self) -> None:
        private, _ = self.public_key("-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048")
        result = convert(private)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")


if __name__ == "__main__":
    unittest.main()
