#!/usr/bin/env bash
# Prepares and publishes the Governor package release assets.
#
#   release-governor-package.sh prepare <tag> <built-package.zip> <output-directory>
#     Writes hypershell-agentcore-governor-<tag>-arm64.zip and SHA256SUMS (build job).
#
#   release-governor-package.sh publish <tag> <assets-directory> [--dry-run]
#     Checks that SHA256SUMS lists exactly that asset and that the asset matches it, reads the
#     releases of GITHUB_REPOSITORY with gh, then attaches both files to the tag's GitHub release.
#     gh always gets --repo, so this works outside a git checkout. --dry-run runs every step except
#     the final release creation; without it, this runs only in the release workflow's build of
#     that same tag.
set -euo pipefail

fail() {
  printf 'Governor package release: %s\n' "$1" >&2
  exit 1
}

usage="usage: release-governor-package.sh prepare <tag> <built-package.zip> <output-directory> | publish <tag> <assets-directory> [--dry-run]"
command="${1:-}"
tag="${2:-}"
case "$command" in
  prepare) [[ $# -eq 4 ]] || fail "$usage" ;;
  publish) [[ $# -eq 3 || ( $# -eq 4 && "$4" == "--dry-run" ) ]] || fail "$usage" ;;
  *) fail "$usage" ;;
esac
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "the release tag must look like v1.2.3."
asset="hypershell-agentcore-governor-${tag}-arm64.zip"

if [[ "$command" == "prepare" ]]; then
  package="$3"
  output="$4"
  [[ -f "$package" ]] || fail "there is no package at ${package}."
  mkdir -p "$output"
  cp "$package" "${output}/${asset}"
  cd "$output"
  printf '%s  %s\n' "$(sha256sum "$asset" | cut -d ' ' -f 1)" "$asset" > SHA256SUMS
  printf 'prepared %s and SHA256SUMS in %s\n' "$asset" "$output"
  exit 0
fi

assets="$3"
dry_run="${4:-}"
repo="${GITHUB_REPOSITORY:-}"
[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail "GITHUB_REPOSITORY must name the repository as owner/name."
if [[ -z "$dry_run" ]] && [[ "${GITHUB_REF_TYPE:-}" != "tag" || "${GITHUB_REF_NAME:-}" != "$tag" ]]; then
  fail "publish runs only from the build of tag ${tag}."
fi
cd "$assets" 2>/dev/null || fail "there is no assets directory at ${assets}."
[[ -f "$asset" && -f SHA256SUMS ]] || fail "${assets} must contain ${asset} and SHA256SUMS."
sums="$(cat SHA256SUMS)"
[[ "$sums" =~ ^[0-9a-f]{64}\ \ ${asset//./\\.}$ ]] || fail "SHA256SUMS must list exactly ${asset}."
sha256sum --check --strict SHA256SUMS >/dev/null 2>&1 || fail "${asset} does not match SHA256SUMS."
digest="${sums%% *}"

notes="Governor package for AgentCore backends (linux arm64, provided.al2023).

Use it with deploy/agentcore-bootstrap or deploy/agentcore:

    governor_package = {
      version = \"${tag}\"
      sha256  = \"${digest}\"
    }"

gh release list --repo "$repo" --limit 1 >/dev/null || fail "could not read the releases of ${repo} with gh."

if [[ -n "$dry_run" ]]; then
  printf 'dry run: would run gh release create %s --repo %s --verify-tag with %s (sha256 %s) and SHA256SUMS\n' \
    "$tag" "$repo" "$asset" "$digest"
  exit 0
fi
gh release create "$tag" --repo "$repo" --verify-tag --title "$tag" --notes "$notes" "$asset" SHA256SUMS
