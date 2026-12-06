#!/usr/bin/env bash
# Runs a Sepolia script with secrets from the environment (source environment.sh first), and
# redacts them from everything it prints.
# Usage: scripts/sepolia.sh deploy | scripts/sepolia.sh run <direct|alchemy|alto-safe|alto-unsafe> <account index>
set -euo pipefail
sdk_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
: "${DEPLOYER_MNEMONIC:?}" "${DEPLOYER_PRIVATE_KEY:?}" "${SEPOLIA_RPC_URL:?}" # source environment.sh first
# Alto's executor is mnemonic index 1; its utility key (simulations contract
# deployment only, refills off) is the deployer's. Derived, never stored.
ALTO_EXECUTOR_PRIVATE_KEYS="$(cast wallet private-key --mnemonic "${DEPLOYER_MNEMONIC}" --mnemonic-index 1)"
ALTO_UTILITY_PRIVATE_KEY="${DEPLOYER_PRIVATE_KEY}"
ALTO_RPC_URL="${SEPOLIA_RPC_URL}"
ALTO_V9_EXECUTOR_PRIVATE_KEYS="${ALTO_EXECUTOR_PRIVATE_KEYS}"
export ALTO_EXECUTOR_PRIVATE_KEYS ALTO_V9_EXECUTOR_PRIVATE_KEYS ALTO_UTILITY_PRIVATE_KEY ALTO_RPC_URL
export REDACT="${SEPOLIA_RPC_URL} ${ALCHEMY_BUNDLER_URL} ${SEPOLIA_RPC_URL##*/} ${ALCHEMY_BUNDLER_URL##*/} ${DEPLOYER_PRIVATE_KEY#0x} ${ALTO_EXECUTOR_PRIVATE_KEYS#0x}"
cd "${sdk_dir}"
node_modules/.bin/tsx "scripts/sepolia-$1.ts" "${@:2}" 2>&1 |
  perl -pe 'BEGIN { @s = grep { length > 8 } split / /, $ENV{REDACT} } for my $x (@s) { s/\Q$x\E/<redacted>/g }'
exit "${PIPESTATUS[0]}"
