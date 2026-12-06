#!/usr/bin/env bash
# Measures standard FIPS 204 ML-DSA-44 verification on-chain (local Foundry only): raw, and as a Kernel v4
# WeightedValidator owner in Slice's harness, for two open-source Solidity verifiers pinned below.
set -euo pipefail

FIREBLOCKS_COMMIT=cca262b537a5ac2ee55efb427e5c61de0308e566
ZKNOX_COMMIT=f85ca80c446c2d59fcd68b5efe565275599bb1f9
SLICE_COMMIT=32b522c150aa7321f46c1cdbf7438b3a6ce21786
export MLDSA_SEED=0x0101010101010101010101010101010101010101010101010101010101010101

HERE="$(cd "$(dirname "$0")" && pwd)"
DEPS="$HERE/.deps"
SLICE="$HERE/../slice-kernel/.slice-wallet"
mkdir -p "$DEPS"

pin() { # name url commit
  [ -d "$DEPS/$1/.git" ] || git clone -q "$2" "$DEPS/$1"
  git -C "$DEPS/$1" fetch -q origin "$3" 2>/dev/null || git -C "$DEPS/$1" fetch -q origin
  git -C "$DEPS/$1" checkout -q "$3"
  git -C "$DEPS/$1" submodule update -q --init --depth 1
}
pin fb https://github.com/fireblocks-labs/evm-ml-dsa-verifier "$FIREBLOCKS_COMMIT"
pin zk https://github.com/ZKNoxHQ/ETHDILITHIUM "$ZKNOX_COMMIT"

if [ ! -d "$SLICE/.git" ]; then
  git clone -q https://github.com/slice-so/wallet "$SLICE"
fi
git -C "$SLICE" fetch -q --depth 1 origin "$SLICE_COMMIT"
git -C "$SLICE" checkout -q "$SLICE_COMMIT"

(cd "$HERE" && pnpm install --ignore-workspace --frozen-lockfile >/dev/null)
export MLDSA_CLI="$HERE/scripts/mldsa.mjs"

# Verifiers are built with their own pinned configs (via-IR, solc 0.8.30), then loaded as artifacts.
(cd "$DEPS/fb" && forge build --skip test --skip script --quiet 2>/dev/null)
(cd "$DEPS/zk" && forge build --skip test --skip script --quiet 2>/dev/null)

FIX="$SLICE/packages/contracts/test/fixtures/ml-dsa-44"
mkdir -p "$FIX"
cp "$DEPS/fb/out/MLDSA44Verifier.sol/MLDSA44Verifier.json" "$FIX/fb.json"
cp "$DEPS/zk/out/ZKNOX_dilithium.sol/ZKNOX_dilithium.json" "$FIX/zk.json"
printf '0x%s' "$(tr -d '\n' < "$DEPS/fb/helpers/f1600_170.hex")" > "$FIX/f1600.hex"
PK="$(node "$MLDSA_CLI" pk "$MLDSA_SEED")"
printf '0x%s' "$(python3 -I "$DEPS/fb/prepare/prepare.py" "${PK#0x}" | tr -d '\n')" > "$FIX/fb-blob.hex"

cd "$SLICE/packages/contracts"
forge soldeer install >/dev/null
mkdir -p test/PqAccountsMlDsa44
cp "$HERE/test/ml-dsa-44.t.sol" test/PqAccountsMlDsa44/MlDsa44.t.sol
cp "$HERE/test/fireblocks-erc7913-verifier.sol" test/PqAccountsMlDsa44/fireblocks-erc7913-verifier.sol

FOUNDRY_DYNAMIC_TEST_LINKING=false forge test --ffi --match-path 'test/PqAccountsMlDsa44/MlDsa44.t.sol' -vv "$@"
