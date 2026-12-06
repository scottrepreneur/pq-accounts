#!/usr/bin/env bash
# Runs the e2e suite. Requires SEED_KERNEL_SOURCE_RPC (a Base RPC URL) in the
# environment (see environment.example.sh). The URL stays in the environment only.
set -euo pipefail
sdk_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

: "${SEED_KERNEL_SOURCE_RPC:?Set SEED_KERNEL_SOURCE_RPC (see environment.example.sh)}"

cd "${sdk_dir}"
exec pnpm exec vitest run "$@"
