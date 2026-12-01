#!/usr/bin/env python3
"""Convert a P-256 SubjectPublicKeyInfo PEM into JWK coordinates."""

import base64
import json
import sys


def read_der_value(encoded: bytes, offset: int) -> tuple[int, bytes, int]:
    tag = encoded[offset]
    length = encoded[offset + 1]
    offset += 2
    if length & 0x80:
        length_bytes = length & 0x7F
        length = int.from_bytes(encoded[offset : offset + length_bytes], "big")
        offset += length_bytes
    end = offset + length
    if end > len(encoded):
        raise ValueError("invalid DER length")
    return tag, encoded[offset:end], end


def base64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode()


def main() -> None:
    pem = json.load(sys.stdin)["pem"]
    body = "".join(line for line in pem.splitlines() if "-----" not in line)
    der = base64.b64decode(body, validate=True)
    outer_tag, subject_public_key_info, outer_end = read_der_value(der, 0)
    algorithm_tag, _, point_offset = read_der_value(subject_public_key_info, 0)
    point_tag, bit_string, point_end = read_der_value(subject_public_key_info, point_offset)
    if (
        outer_tag != 0x30
        or outer_end != len(der)
        or algorithm_tag != 0x30
        or point_tag != 0x03
        or point_end != len(subject_public_key_info)
        or len(bit_string) != 66
        or bit_string[:2] != b"\x00\x04"
    ):
        raise ValueError("expected a P-256 SubjectPublicKeyInfo public key")
    point = bit_string[2:]
    json.dump({"x": base64url(point[:32]), "y": base64url(point[32:])}, sys.stdout)


if __name__ == "__main__":
    main()
