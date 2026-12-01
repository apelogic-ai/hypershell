#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "Usage: check-contract-documents.sh <full-base-root> <revision-root> [stable-base-root]" >&2
  exit 2
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
full_base_root="$(cd "$1" && pwd)"
revision_root="$(cd "$2" && pwd)"
stable_base_root=""
if [[ $# -eq 3 ]]; then
  stable_base_root="$(cd "$3" && pwd)"
fi
temporary_root="$(mktemp -d)"
trap 'rm -rf "${temporary_root}"' EXIT
documents_file="${temporary_root}/documents.txt"

list_documents() {
  local root="$1"
  if [[ ! -d "${root}/contract" ]]; then
    return 0
  fi
  find "${root}/contract" -path "${root}/contract/*/v*/openapi.json" -type f |
    while IFS= read -r document; do
      printf '%s\n' "${document#"${root}/"}"
    done
}

{
  list_documents "${full_base_root}"
  list_documents "${revision_root}"
  if [[ -n "${stable_base_root}" ]]; then
    list_documents "${stable_base_root}"
  fi
} | sort -u > "${documents_file}"

if [[ ! -s "${documents_file}" ]]; then
  echo "No versioned OpenAPI contract documents were found." >&2
  exit 1
fi

while IFS= read -r contract; do
  full_base="${full_base_root}/${contract}"
  revision="${revision_root}/${contract}"
  stable_base=""
  if [[ -n "${stable_base_root}" ]]; then
    stable_base="${stable_base_root}/${contract}"
  fi

  exceptions="${revision_root}/$(dirname "${contract}")/breaking-exceptions.txt"
  if [[ -f "${revision}" && ! -f "${exceptions}" ]]; then
    echo "Breaking-change exceptions file is missing: ${exceptions}" >&2
    exit 1
  fi
  if [[ ! -f "${exceptions}" ]]; then
    exceptions="${temporary_root}/empty-exceptions/$(dirname "${contract}")/breaking-exceptions.txt"
    mkdir -p "$(dirname "${exceptions}")"
    : > "${exceptions}"
  fi

  if [[ ! -f "${revision}" ]]; then
    revision="${temporary_root}/removed/$(dirname "${contract}")/openapi.json"
    mkdir -p "$(dirname "${revision}")"
    printf '%s\n' '{"openapi":"3.1.0","info":{"title":"Removed contract","version":"0"},"paths":{}}' > "${revision}"
  fi

  stable_args=()
  if [[ -n "${stable_base}" && -f "${stable_base}" ]]; then
    stable_args+=("${stable_base}")
  fi

  if [[ -f "${full_base}" ]]; then
    OASDIFF_BIN="${OASDIFF_BIN:-oasdiff}" \
      "${script_dir}/check-stability.sh" \
        "${full_base}" "${revision}" "${exceptions}" "${stable_args[@]}"
  elif [[ ${#stable_args[@]} -gt 0 ]]; then
    OASDIFF_BIN="${OASDIFF_BIN:-oasdiff}" \
      "${script_dir}/check-stability.sh" \
        "${revision}" "${revision}" "${exceptions}" "${stable_args[@]}"
  else
    echo "Skipping compatibility layers: ${contract} is new in the revision."
  fi
done < "${documents_file}"
