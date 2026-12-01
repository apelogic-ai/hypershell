#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: extract-contract.sh <git-ref> <output-directory>" >&2
  exit 2
fi

ref="$1"
output_directory="$2"
found_document=0

while IFS= read -r path; do
  case "${path}" in
    contract/*/v*/openapi.json)
      found_document=1
      destination="${output_directory}/${path}"
      mkdir -p "$(dirname "${destination}")"
      git show "${ref}:${path}" > "${destination}"
      ;;
    contract/*/v*/*.schema.json|contract/*/v*/breaking-exceptions.txt)
      destination="${output_directory}/${path}"
      mkdir -p "$(dirname "${destination}")"
      git show "${ref}:${path}" > "${destination}"
      ;;
  esac
done < <(git ls-tree -r --name-only "${ref}" -- contract)

if [[ "${found_document}" -eq 0 ]]; then
  echo "No versioned OpenAPI contract documents were found at ${ref}." >&2
  exit 1
fi
