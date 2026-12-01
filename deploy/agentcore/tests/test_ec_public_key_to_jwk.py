import base64
import json
from pathlib import Path
import subprocess
import sys
import unittest


SCRIPT = Path(__file__).parents[1] / "scripts" / "ec_public_key_to_jwk.py"
X = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
Y = "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8"


def der_value(tag: int, value: bytes) -> bytes:
    return bytes([tag, len(value)]) + value


def public_key_pem() -> str:
    algorithm = bytes.fromhex("301306072a8648ce3d020106082a8648ce3d030107")
    decode = lambda value: base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    point = b"\x00\x04" + decode(X) + decode(Y)
    public_key = der_value(0x30, algorithm + der_value(0x03, point))
    encoded = base64.b64encode(public_key).decode()
    return f"-----BEGIN PUBLIC KEY-----\n{encoded}\n-----END PUBLIC KEY-----"


class PublicKeyConversionTests(unittest.TestCase):
    def test_converts_a_p256_public_key_to_jwk_coordinates(self) -> None:
        result = subprocess.run(
            [sys.executable, SCRIPT],
            input=json.dumps({"pem": public_key_pem()}),
            capture_output=True,
            check=True,
            text=True,
        )

        self.assertEqual(json.loads(result.stdout), {"x": X, "y": Y})

    def test_refuses_a_non_p256_public_key(self) -> None:
        result = subprocess.run(
            [sys.executable, SCRIPT],
            input=json.dumps({"pem": "-----BEGIN PUBLIC KEY-----\nMAMCAQE=\n-----END PUBLIC KEY-----"}),
            capture_output=True,
            text=True,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")


if __name__ == "__main__":
    unittest.main()
