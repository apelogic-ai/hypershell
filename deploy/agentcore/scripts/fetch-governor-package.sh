#!/usr/bin/env bash
# Downloads a published Governor package and checks it against the expected SHA-256 before use.
#
# Terraform external-data program: reads {"version": "...", "sha256": "..."} on stdin and prints
# {"filename": "...", "base64sha256": "..."}. The package is cached under .terraform/hypershell in
# the Terraform working directory and reused while it still matches the expected hash.
set -euo pipefail

fail() {
  printf 'Governor package: %s\n' "$1" >&2
  exit 1
}

query="$(cat)"
field() {
  printf '%s' "$query" | sed -n "s/.*\"$1\" *: *\"\\([^\"]*\\)\".*/\\1/p"
}
version="$(field version)"
expected="$(field sha256)"

[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "the version must be a release tag such as v1.2.3."
[[ "$expected" =~ ^[0-9a-f]{64}$ ]] || fail "the sha256 must be 64 lowercase hexadecimal characters."

if command -v sha256sum >/dev/null 2>&1; then
  hash_file() { sha256sum "$1" | cut -d ' ' -f 1; }
elif command -v shasum >/dev/null 2>&1; then
  hash_file() { shasum -a 256 "$1" | cut -d ' ' -f 1; }
else
  fail "install sha256sum or shasum to check the package."
fi

asset="hypershell-agentcore-governor-${version}-arm64.zip"
directory=".terraform/hypershell"
filename="${directory}/${asset}"

if [[ ! -f "$filename" || "$(hash_file "$filename")" != "$expected" ]]; then
  command -v curl >/dev/null 2>&1 || fail "install curl to download the package."
  mkdir -p "$directory"
  partial="${filename}.partial"
  rm -f "$partial" "$filename"
  if ! curl --fail --silent --show-error --location --retry 3 --output "$partial" \
    "https://github.com/apelogic-ai/hypershell/releases/download/${version}/${asset}"; then
    rm -f "$partial"
    fail "could not download ${asset}."
  fi
  if [[ "$(hash_file "$partial")" != "$expected" ]]; then
    rm -f "$partial"
    fail "${asset} does not match the expected sha256, so it was not used."
  fi
  mv -f "$partial" "$filename"
fi

# Lambda takes the hash base64-encoded: turn each hex pair into its byte, then encode.
base64sha256="$(printf '%b' "$(printf '%s' "$expected" | sed 's/../\\x&/g')" | base64)"
printf '{"filename":"%s","base64sha256":"%s"}\n' "$filename" "$base64sha256"
