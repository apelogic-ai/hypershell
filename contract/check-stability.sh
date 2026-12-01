#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 3 || $# -gt 4 ]]; then
  echo "Usage: check-stability.sh <full-base-openapi> <revision-openapi> <breaking-exceptions> [stable-base-openapi]" >&2
  exit 2
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
oasdiff_bin="${OASDIFF_BIN:-oasdiff}"
exceptions_file="$3"
temporary_root="$(mktemp -d)"
trap 'rm -rf "${temporary_root}"' EXIT

if [[ ! -f "${exceptions_file}" ]]; then
  echo "Breaking-change exceptions file is missing: ${exceptions_file}" >&2
  exit 1
fi

find_contract_root() {
  local directory
  directory="$(cd "$(dirname "$1")" && pwd)"
  while [[ "${directory}" != "/" ]]; do
    if [[ "$(basename "${directory}")" == "contract" ]]; then
      printf '%s\n' "${directory}"
      return 0
    fi
    directory="$(dirname "${directory}")"
  done
  echo "OpenAPI document is not inside a contract directory: $1" >&2
  return 1
}

prepare() {
  local source_file="$1"
  local target_dir="$2"
  local option="${3:-}"
  local contract_root
  local source_directory
  local source_path
  local relative_source
  local -a prepare_args

  source_directory="$(cd "$(dirname "${source_file}")" && pwd)"
  source_path="${source_directory}/$(basename "${source_file}")"
  contract_root="$(find_contract_root "${source_path}")"
  relative_source="${source_path#"${contract_root}/"}"
  mkdir -p "${target_dir}/contract"
  cp -R "${contract_root}/." "${target_dir}/contract/"
  prepared_source="${target_dir}/contract/${relative_source}"
  prepared_stability="$(dirname "${prepared_source}")/openapi.stability.json"
  prepare_args=(
    "${prepared_source}"
    "${prepared_stability}"
  )
  if [[ -n "${option}" ]]; then
    prepare_args+=("${option}")
  fi
  node "${script_dir}/prepare-stability-spec.mjs" "${prepare_args[@]}"
}

prepare "$1" "${temporary_root}/base" "--allow-unmarked-internal"
base_source="${prepared_source}"
prepare "$2" "${temporary_root}/revision"
revision_source="${prepared_source}"
revision_stability="${prepared_stability}"

"${oasdiff_bin}" breaking \
  --fail-on ERR \
  --err-ignore "${exceptions_file}" \
  "${base_source}" \
  "${revision_source}"

if [[ $# -eq 3 ]]; then
  echo "No contract release tag was provided; skipping the stable compatibility layer."
  exit 0
fi

prepare "$4" "${temporary_root}/stable-base"
stable_stability="${prepared_stability}"

"${oasdiff_bin}" breaking \
  --stability-level stable \
  --fail-on ERR \
  "${stable_stability}" \
  "${revision_stability}"
