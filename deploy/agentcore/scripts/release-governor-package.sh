#!/usr/bin/env bash
# Prepares the Governor package release assets and, with --publish, attaches them to the tag's
# GitHub release.
#
# Usage: release-governor-package.sh <tag> <built-package.zip> <output-directory> [--publish]
#
# Without --publish this is a dry run: it writes the asset and SHA256SUMS and prints what it
# would publish. --publish runs only in the release workflow's build of that same tag.
set -euo pipefail

fail() {
  printf 'Governor package release: %s\n' "$1" >&2
  exit 1
}

[[ $# -eq 3 || ( $# -eq 4 && "${4:-}" == "--publish" ) ]] ||
  fail "usage: release-governor-package.sh <tag> <built-package.zip> <output-directory> [--publish]"
tag="$1"
package="$2"
output="$3"
publish="${4:-}"

[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "the release tag must look like v1.2.3."
[[ -f "$package" ]] || fail "there is no package at ${package}."
if [[ -n "$publish" ]] && [[ "${GITHUB_REF_TYPE:-}" != "tag" || "${GITHUB_REF_NAME:-}" != "$tag" ]]; then
  fail "publish runs only from the build of tag ${tag}."
fi

asset="hypershell-agentcore-governor-${tag}-arm64.zip"
mkdir -p "$output"
cp "$package" "${output}/${asset}"
cd "$output"
digest="$(sha256sum "$asset" | cut -d ' ' -f 1)"
printf '%s  %s\n' "$digest" "$asset" > SHA256SUMS
sha256sum --check --strict SHA256SUMS >/dev/null || fail "${asset} does not match SHA256SUMS."

notes="Governor package for AgentCore backends (linux arm64, provided.al2023).

Use it with deploy/agentcore-bootstrap or deploy/agentcore:

    governor_package = {
      version = \"${tag}\"
      sha256  = \"${digest}\"
    }"

if [[ -z "$publish" ]]; then
  printf 'dry run: would publish %s (sha256 %s) and SHA256SUMS to release %s\n' "$asset" "$digest" "$tag"
  exit 0
fi
gh release create "$tag" --verify-tag --title "$tag" --notes "$notes" "$asset" SHA256SUMS
