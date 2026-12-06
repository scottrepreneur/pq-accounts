#!/usr/bin/env bash
# Runs the ECDSA + leanSPHINCS hybrid scenarios on Slice's Kernel v4 stack (EntryPoint v0.9),
# using Slice's test harness at a pinned commit.
set -euo pipefail

SLICE_COMMIT=32b522c150aa7321f46c1cdbf7438b3a6ce21786
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
WORK="$HERE/.slice-wallet"

if [ ! -d "$WORK/.git" ]; then
  git clone -q https://github.com/slice-so/wallet "$WORK"
fi
git -C "$WORK" fetch -q --depth 1 origin "$SLICE_COMMIT"
git -C "$WORK" checkout -q "$SLICE_COMMIT"

"$ROOT/contracts/script/build-signer.sh"

cd "$WORK/packages/contracts"
forge soldeer install >/dev/null
mkdir -p test/PqAccounts
cp "$HERE/ecdsa-lean-sphincs-kernel.t.sol" test/PqAccounts/EcdsaLeanSphincsKernel.t.sol

# Slice CI pins forge v1.9.0; dynamic test linking breaks their deploy scripts on older forge.
LEAN_SPHINCS_CLI="$ROOT/contracts/bin/lean-sphincs-cli" FOUNDRY_DYNAMIC_TEST_LINKING=false \
  forge test --ffi --match-path 'test/PqAccounts/*' -vv "$@"
