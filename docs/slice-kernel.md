# Experiment: hybrid ECDSA + leanSPHINCS on Slice's Kernel v4 stack

Snapshot: 2026-12-05.
- Source: [slice-so/wallet](https://github.com/slice-so/wallet) at `32b522c`.
- To reproduce: `./experiments/slice-kernel/run.sh`

## What Slice provides

- **Account:** ZeroDev Kernel v4 ([ERC-7579](https://eips.ethereum.org/EIPS/eip-7579)) on EntryPoint **v0.9**. The root validator is `WeightedValidator`: weighted owners against a threshold.
- **[ERC-7913](https://eips.ethereum.org/EIPS/eip-7913) verifiers** (stateless, no owner, one [`CREATE2`](https://www.evm.codes/#f5) address on every chain):
  - `LeanSphincsVerifier`: ~140k gas per verify; bytecode formally proved in Lean 4 against leanVM's statement of leanSPHINCS.
  - `P256KeyVerifier`: passkeys.
  - `CompositeKeyVerifier`: threshold-of-members keys. Members are ECDSA addresses or ERC-7913 keys, and can nest.
- **Hybrid = one owner that is a 2-of-2 composite key.** Slice uses passkey + leanSPHINCS per device. We use an ECDSA address + leanSPHINCS.
- **Crypto-agility built in:** a new key type is a new verifier plus `addOwner`, with no new account or module (`test_aNewVerifierReplacesTheOldOneWithoutANewAccount`).
- **Other machinery:** recovery (TimelockPolicy, guardians), scoped permissions, spending limits, multi-chain approvals via Merkle roots, and [ERC-7562](https://eips.ethereum.org/EIPS/eip-7562) opcode-trace tests.
- **TS SDK:** `@slicekit/wallet` 0.2.0 on npm. It embeds leanVM's `lean_sphincs` crate as WASM (`createSliceWalletLeanSphincsSigner`).
- **Status:** "Not for production use yet."
  - AI-only internal reviews; no independent audit.
  - Addresses change with every revision.
  - Nothing is deployed on Sepolia. Only EntryPoint v0.9 and the CREATE2 deployer exist there.

## Results (our scenarios on their harness)

Same scheme: our C signer reproduces Slice's EthLib signer vector byte for byte (keygen and sign). The C signer's signatures are also accepted inside a Kernel UserOp (`test_cSignerInterop`).

| Scenario | Result |
|---|---|
| Counterfactual deploy + act with ECDSA + leanSPHINCS composite | ✅ |
| ECDSA alone, leanSPHINCS alone, composite with one member's signature | ✅ refused (AA24) |
| Tampered leanSPHINCS signature / wrong ECDSA key | ✅ refused |
| Offboard ECDSA: swap composite owner → leanSPHINCS-only owner (hybrid-signed), then PQ-only works and hybrid is refused | ✅ |
| C reference signer interop | ✅ |

### Gas vs our minimal account

| | Our `HybridLeanSphincsAccount` (EP v0.8) | Slice Kernel v4 composite (EP v0.9) |
|---|---|---|
| Validation gas | 128,265 | 167,171 (ECDSA first) / 167,311 (leanSPHINCS first) |
| `handleOps` execution | 286,565 | 345,722 |
| Signature bytes | 7,805 | 7,914 |
| `handleOps` calldata | 8,516 B | 8,740 B |
| Approx. total tx gas | ~436k | ~497k (+14%) |

## TypeScript e2e (viem + vitest, real bundler)

`sdk/`: run with `pnpm install && pnpm test:e2e`.
- **Stack:** anvil (chain 31337) seeded with Slice's `SeedKernel.s.sol`, plus Alto 0.0.21 (EntryPoint v0.9, `--safe-mode false`, so the bundler does not enforce ERC-7562). All submissions go through `eth_sendUserOperation`. 5/5 pass.
- **Account:** `toHybridKernelAccount` (viem `toSmartAccount`). The owner is the composite [ECDSA address, `LeanSphincsVerifier ‖ pk`], with a PQ-only variant for after offboarding.
- **Signing:** ECDSA signs the raw composite digest. leanSPHINCS signs the raw 32-byte digest via the WASM signer (`createSliceWalletLeanSphincsSigner`); `leanSphincs.sign` from `/utils` would sign keccak256(digest) instead.
- **Gas:** `verificationGasLimit` is set explicitly: 300k, or 700k when the UserOp deploys the account.

| UserOp | actualGasUsed | Signature bytes | preVerificationGas |
|---|---|---|---|
| Deploy + transfer (hybrid) | 737,373 | 7,914 | 190,644 |
| Transfer (hybrid) | 425,446 | 7,914 | 186,033 |
| Offboard ECDSA (hybrid) | 470,058 | 7,914 | 189,511 |
| Transfer (PQ-only) | 407,572 | 7,797 | 183,925 |

Rejections (tampered leanSPHINCS signature, wrong ECDSA key, hybrid after offboarding) are refused by both Alto and `handleOps` (AA24). Alto ran with its [EIP-7623](https://eips.ethereum.org/EIPS/eip-7623) floor setting off, which is not binding for a single op at these sizes.

### `@slicekit/wallet` consumability (non-passkey owner)

- **npm `0.2.0` is stale.** It was published before commit `32b522c` under the same version number, and lacks composite-key, leanSPHINCS, `/utils` and `signer.wasm`. We vendor a tarball packed from `32b522c` (`sdk/vendor/`).
- **Its `development` export condition points at unpublished `src/`.** That breaks vitest, which passes `--conditions development`. Worked around with `NODE_ENV=production`.
- **Passkey-only root helpers** (`createSliceWalletLocalRootSigner`, `encodeSliceWalletRootApproval`, `encodeSliceWalletRootInstallData`, `getSliceWalletRootInstallHash`). We reimplemented root install data and hash, composite members, the placeholder approval and the hybrid approval.
- **Internal only:** `createKernelV4Account`, the nonce manager, the root verification gas budget and dummy signature, and the WeightedValidator ABI. Kernel call encoding is exported only from `/server`.
- **Usable:** address prediction, factory and Staker args, the UserOp signing hash, nonces, the deployment resolver, the root approval hash, composite key encoding and digest, key approval encoding, and the raw leanSPHINCS signer.
- **Not implemented in our account yet:** message and typed-data signing ([ERC-1271](https://eips.ethereum.org/EIPS/eip-1271)) and `decodeCalls`. The WASM loader is Node-only (`fs`).

## Finding: placeholder signatures can't make bundlers estimate correctly

Both verifiers exit early on a failed [WOTS+C](https://eprint.iacr.org/2022/778) digit-sum check. That check depends on the real public key and message, so a "real-shaped" signature from a throwaway key fails at the first layer. My earlier assumption was wrong.

| Placeholder signature | Validation gas | Real |
|---|---|---|
| Our account, throwaway-key placeholder | 71,704 | 128,265 |
| Kernel, ECDSA member first, dummy ECDSA | 22,025 | 167,171 |
| Kernel, leanSPHINCS member first, throwaway-key placeholder | 91,218 | 167,311 |

**Consequence for the SDK:**
- Don't rely on `eth_estimateUserOperationGas` for `verificationGasLimit`.
- Set it from a measured constant plus margin. Valid-signature verification cost is near-constant, because WOTS+C fixes the chain steps.
- `CompositeKeyVerifier` stops at the first failing member. Either member order works only if the limit is set explicitly.

## Adopt vs build our own

**Adopt (contracts layer).** It answers most of what our account lacks or a security engineer will ask about:
- Key and verifier rotation without a new address.
- ERC-7579 ecosystem compatibility.
- Formally verified verifier bytecode.
- ERC-7562 trace tests.
- Recovery and guardians.
- A working TS/WASM signer.

**Costs and risks:**
- ~+40k validation / ~+60k execution gas.
- A far larger review surface (Kernel + weighted validator + composite + policies).
- AI-only reviews.
- Moving addresses.
- EP v0.9, which has narrower bundler support; Alchemy lists it.
- Its SDK is shaped around Slice's passkey/Slice ID product.
- Dependence on a fast-moving single-team repo.
- Their CI pins Forge v1.9.0; we're on 1.5.1 and need `FOUNDRY_DYNAMIC_TEST_LINKING=false`.

**Recommendation:**
- Target Slice's contracts (Kernel v4 + `WeightedValidator` + `CompositeKeyVerifier` + `LeanSphincsVerifier`) as the account architecture.
- Keep our minimal account as a baseline for gas and review comparisons.
- Next experiments:
  1. Does `@slicekit/wallet`'s leanSPHINCS signer / viem integration work standalone with an ECDSA + leanSPHINCS composite (no passkeys)?
  2. Deploy Kernel v4 + Slice modules to Sepolia via their CREATE2 scripts and run the same scenarios through Alchemy's bundler, with explicit `verificationGasLimit`.
