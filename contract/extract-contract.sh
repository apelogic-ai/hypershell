#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: extract-contract.sh <git-ref> <output-directory>" >&2
  exit 2
fi

ref="$1"
output_directory="$2"
contract_directory="contract/governor/v0"
openapi_path="${contract_directory}/openapi.json"

if ! git cat-file -e "${ref}:${openapi_path}" 2>/dev/null; then
  echo "${openapi_path} is missing at ${ref}." >&2
  exit 1
fi

while IFS= read -r path; do
  case "${path}" in
    contract/governor/v0/openapi.json|contract/governor/v0/*.schema.json)
      destination="${output_directory}/${path}"
      mkdir -p "$(dirname "${destination}")"
      git show "${ref}:${path}" > "${destination}"
      ;;
  esac
done < <(git ls-tree -r --name-only "${ref}" -- "${contract_directory}")
