#!/usr/bin/env bash
# Builds the reference leanSPHINCS C signer used by Foundry FFI tests.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p bin
cc -O3 -std=c99 -Wall -Wextra lib/lean-sphincs-evm/scripts/lean_sphincs_cli.c -o bin/lean-sphincs-cli
