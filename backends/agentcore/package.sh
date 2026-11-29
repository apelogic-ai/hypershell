#!/usr/bin/env bash
set -euo pipefail

crate_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
workspace_dir="$(cd "${crate_dir}/.." && pwd)"
dist_dir="${crate_dir}/dist"

mkdir -p "${dist_dir}"
cargo lambda build \
  --manifest-path "${workspace_dir}/Cargo.toml" \
  --release \
  --arm64 \
  --bin agentcore-interceptor \
  --bin agentcore-governor \
  --bin agentcore-tool-target

(
  cd "${workspace_dir}/target/lambda/agentcore-interceptor"
  zip -q -j "${dist_dir}/hypershell-agentcore-interceptor.zip" bootstrap
)
(
  cd "${workspace_dir}/target/lambda/agentcore-governor"
  zip -q -j "${dist_dir}/hypershell-agentcore-governor.zip" bootstrap
)
(
  cd "${workspace_dir}/target/lambda/agentcore-tool-target"
  zip -q -j "${dist_dir}/hypershell-agentcore-tool-target.zip" bootstrap
)
