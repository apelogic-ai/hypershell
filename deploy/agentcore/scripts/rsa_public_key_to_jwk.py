#!/usr/bin/env python3
"""Convert an RSA SubjectPublicKeyInfo PEM into JWK members."""

import base64
import json
import sys

RSA_ENCRYPTION = bytes.fromhex("300d06092a864886f70d0101010500")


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


def unsigned(integer: bytes) -> bytes:
    if not integer or integer[0] & 0x80:
        raise ValueError("expected a positive DER integer")
    return integer.lstrip(b"\x00") or b"\x00"


def main() -> None:
    pem = json.load(sys.stdin)["pem"]
    body = "".join(line for line in pem.splitlines() if "-----" not in line)
    der = base64.b64decode(body, validate=True)
    outer_tag, subject_public_key_info, outer_end = read_der_value(der, 0)
    algorithm_tag, algorithm, key_offset = read_der_value(subject_public_key_info, 0)
    key_tag, bit_string, key_end = read_der_value(subject_public_key_info, key_offset)
    if (
        outer_tag != 0x30
        or outer_end != len(der)
        or algorithm_tag != 0x30
        or subject_public_key_info[:key_offset] != RSA_ENCRYPTION
        or key_tag != 0x03
        or key_end != len(subject_public_key_info)
        or bit_string[:1] != b"\x00"
    ):
        raise ValueError("expected an RSA SubjectPublicKeyInfo public key")
    sequence_tag, rsa_public_key, sequence_end = read_der_value(bit_string, 1)
    modulus_tag, modulus, exponent_offset = read_der_value(rsa_public_key, 0)
    exponent_tag, exponent, exponent_end = read_der_value(rsa_public_key, exponent_offset)
    if (
        sequence_tag != 0x30
        or sequence_end != len(bit_string)
        or modulus_tag != 0x02
        or exponent_tag != 0x02
        or exponent_end != len(rsa_public_key)
    ):
        raise ValueError("expected an RSA public key with a modulus and an exponent")
    json.dump({"n": base64url(unsigned(modulus)), "e": base64url(unsigned(exponent))}, sys.stdout)


if __name__ == "__main__":
    main()
