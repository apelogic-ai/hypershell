#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: check-stability.sh <base-openapi> <revision-openapi>" >&2
  exit 2
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
oasdiff_bin="${OASDIFF_BIN:-oasdiff}"
temporary_root="$(mktemp -d)"
trap 'rm -rf "${temporary_root}"' EXIT

prepare() {
  local source_file="$1"
  local target_dir="$2"
  local option="${3:-}"
  local -a prepare_args
  mkdir -p "${target_dir}"
  cp -R "$(dirname "${source_file}")/." "${target_dir}/"
  prepare_args=(
    "${target_dir}/$(basename "${source_file}")"
    "${target_dir}/openapi.stability.json"
  )
  if [[ -n "${option}" ]]; then
    prepare_args+=("${option}")
  fi
  node "${script_dir}/prepare-stability-spec.mjs" "${prepare_args[@]}"
}

prepare "$1" "${temporary_root}/base" "--allow-unmarked-internal"
prepare "$2" "${temporary_root}/revision"

"${oasdiff_bin}" breaking \
  --fail-on ERR \
  --err-ignore "${script_dir}/governor/v0/breaking-exceptions.txt" \
  "${temporary_root}/base/$(basename "$1")" \
  "${temporary_root}/revision/$(basename "$2")"

"${oasdiff_bin}" breaking \
  --stability-level stable \
  --fail-on ERR \
  "${temporary_root}/base/openapi.stability.json" \
  "${temporary_root}/revision/openapi.stability.json"
