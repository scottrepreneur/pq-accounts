# Investigation: ERC-4337 accounts on Sepolia validated by ML-DSA

Research snapshot: 2026-12-05. Figures come from repo READMEs, EIPs and blog posts. None have been reproduced here yet. Items marked **[U]** are unverified.

## TL;DR

- **No PQ precompile on Sepolia.**
  - [EIP-8051](https://eips.ethereum.org/EIPS/eip-8051) (ML-DSA-44) and [EIP-8355](https://eips.ethereum.org/EIPS/eip-8355) (ML-DSA-65/87) are drafts with no fork assigned.
  - Glamsterdam (live on Sepolia since Oct 2026) has no PQ precompile.
  - Hegotá scoping (~17 Dec 2026) lists PQ signatures as a candidate.
  - Verification must therefore be pure Solidity/EVM bytecode.
- **ML-DSA-65 verification costs ~1.5M–3.5M gas. ML-DSA-87 costs ~5.2M+.** Both fit under the [EIP-7825](https://eips.ethereum.org/EIPS/eip-7825) per-tx cap of 16,777,216 gas, which bounds the whole `handleOps` tx.
- **Bundlers are the main operational risk.**
  - Rundler (Alchemy) defaults `max_verification_gas` to 5M.
  - Alto (Pimlico) defaults `max-gas-per-user-op` to 16M.
  - Hosted limits are undocumented **[U]**.
  - For a PoC, self-bundle by calling `EntryPoint.handleOps` from an EOA, or run Alto locally.
- **Client side is straightforward.** viem `toSmartAccount` plus `@noble/post-quantum` (`ml_dsa65`/`ml_dsa87`) signs the 32-byte userOpHash.

## Sizes ([FIPS 204](https://csrc.nist.gov/pubs/fips/204/final))

| Param set | Public key | Signature | NIST level |
|---|---|---|---|
| ML-DSA-44 | 1,312 B | 2,420 B | 2 |
| ML-DSA-65 | 1,952 B | 3,309 B | 3 |
| ML-DSA-87 | 2,592 B | 4,627 B | 5 |

## On-chain verifiers

| Project | Sets | FIPS 204 | Verify gas | Key storage | Status |
|---|---|---|---|---|---|
| [ZKNox ETHDILITHIUM](https://github.com/ZKNoxHQ/ETHDILITHIUM) `exp/packed-verifier` | 44, 65 | Yes (SHAKE via Keccak-f helper); also non-standard "ETH" keccak variant | 44: ~1.19M (ETH ~0.84M); 65: ~1.54M | Expanded key as SSTORE2 code; `setKey` ~8.71M gas (one-off) | MIT, unaudited, experimental branch; 65 passes KAT/ACVP per README |
| [eth-act/ml-dsa-fv](https://github.com/eth-act/ml-dsa-fv) | 44, 65, 87 | Yes | 65: ~3.5M; 87: ~5.2M (+~34k per extra 136-B msg block) | **[U]** | Lean 4 formally verified bytecode; README also lists 21.3M/35.7M "as built" figures to clarify **[U]** |
| [skalenetwork/mldsa-solidity](https://github.com/skalenetwork/mldsa-solidity) | 44, 65, (87 opt-in) | Yes | **[U]** | Precomputed key; 87 `registerA` 19.09M (over tx cap → must split) | ACVP-tested |
| [fireblocks-labs/evm-ml-dsa-verifier](https://github.com/fireblocks-labs/evm-ml-dsa-verifier) | 44 only | Yes | ~1.23M | 20,545-B expanded key as code, ~4.1M deploy | Unaudited; ACVP + Wycheproof; Lean proofs |

Notes:
- The "ETH" keccak variants are cheaper but non-standard. They will not verify signatures from standard ML-DSA signers such as noble, HSMs or KMS.
- Expanding the public key (matrix **A** from ρ plus t1 in NTT form) off-chain and storing it as contract code is what makes verification affordable. Expanding on every verify would be far more expensive.

## Related prior art

- [lvingsarcophagus/pq-evm-account](https://github.com/lvingsarcophagus/pq-evm-account)
  - Hybrid and threshold [ERC-4337](https://eips.ethereum.org/EIPS/eip-4337) accounts on EntryPoint v0.8, live on Sepolia, using **SPHINCS- C13** (hash-based, not NIST standard) at ~98k gas verify.
  - A good structural template: hybrid sig layout, threshold policy, Sepolia UserOp flow.
  - Hybrid account: [`0x7CD2f0C30D5e0218e7Eaac535dd19108436a38A9`](https://sepolia.etherscan.io/address/0x7CD2f0C30D5e0218e7Eaac535dd19108436a38A9).
- [krzysu/pq-wallet](https://github.com/krzysu/pq-wallet): Kernel v3.3 [ERC-7579](https://eips.ethereum.org/EIPS/eip-7579) validator using ZKNox Falcon/ML-DSA-ETH verifiers (hybrid).
- [multivmlabs/pq-smart-wallet](https://github.com/multivmlabs/pq-smart-wallet): ERC-7579 validator, ML-DSA-65 on Arbitrum Stylus (not L1-applicable).
- ZKNox/Kohaku hybrid ECDSA + ML-DSA-44 account factory, reported deployed on Sepolia **[U: repo/addresses not pinned]**.
- [ERC-8373](https://eip.tools/eip/8373) (Draft): an off-chain standard binding a secp256k1 key to an ML-DSA/SLH-DSA key.
  - Not an on-chain verification mechanism.
  - Relevant only for proving that a PQ account belongs to an existing EOA.
  - Its conventions are worth matching: pure FIPS 204, empty context, no pre-hash.
- ZK route (e.g. [dilithium5-poseidon](https://github.com/gabrielemorciano/dilithium5-poseidon)): ~208k gas on-chain via Groth16.
  - The Groth16 proof is **not PQ-secure**, so it defeats the purpose.
  - It uses a non-standard hash, and proving takes 370 s at 46 GB.
  - Not recommended.

## Infrastructure on Sepolia

- **EntryPoints** (code confirmed on Sepolia):
  - v0.7 [`0x0000000071727De22E5E9d8BAf0edAc6f37da032`](https://sepolia.etherscan.io/address/0x0000000071727De22E5E9d8BAf0edAc6f37da032)
  - v0.8 [`0x4337084D9E255Ff0702461CF8895CE9E3b5FF108`](https://sepolia.etherscan.io/address/0x4337084D9E255Ff0702461CF8895CE9E3b5FF108)
  - v0.9 [`0x433709009B8330FDa32311DF1C2AFA402eD8D009`](https://sepolia.etherscan.io/address/0x433709009B8330FDa32311DF1C2AFA402eD8D009) (bundler support patchy)
  - Recommend **v0.8**.
- **Gas limits:**
  - Block gas limit 200M.
  - EIP-7825 per-tx cap 2^24 = 16,777,216 (live since Fusaka, Oct 2025; not yet tested with a tx **[U]**).
- **Calldata:** under [EIP-7623](https://eips.ethereum.org/EIPS/eip-7623) floor pricing (~40 gas per nonzero byte), a 3.3–4.6 KB signature adds ~130–185k to preVerificationGas. Small relative to verification, but it must be paid.
- **[ERC-7562](https://eips.ethereum.org/EIPS/eip-7562) validation rules:**
  - Reading the key from an immutable SSTORE2 contract via [`EXTCODECOPY`](https://www.evm.codes/#3c) is allowed. The target must have code, and its code hash must be stable (COD-010).
  - Calling a stateless external verifier is allowed if it has code and uses no banned opcodes.
  - Account-owned storage is always allowed. A 2–2.6 KB key in storage costs ~60–80 cold SLOADs (~150k gas), so code storage is better.
  - LIM-060 specifies a 500k verification-gas ceiling for the canonical mempool **[U: whether bundlers enforce it]**. Large PQ verification likely requires a private or permissive bundler.
- **Bundlers:**
  - Rundler `MAX_VERIFICATION_GAS` (default 5M) and Alto `max-gas-per-user-op` (default 16M) are configurable.
  - Hosted Pimlico/Alchemy caps are unknown and need empirical testing.

## Client side

- `viem@2.58.x`: `toSmartAccount` with a custom `signUserOperation` and a `getStubSignature` of the correct length, sent through `createBundlerClient(...).sendUserOperation`. Supports EntryPoint 0.6–0.9.
- `@noble/post-quantum@0.7.1`:
  - `import { ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js'`
  - `sign(msg, sk, { context?, extraEntropy? })` and `verify(sig, msg, pk, { context? })`.
  - Signing is hedged by default.
  - Formal audit status of the PQ package **[U]**.
- Message: the 32-byte `userOpHash` (EIP-712 based in v0.8), pure ML-DSA, empty context. The Solidity verifier must match exactly.

## Proposed architecture (PoC)

```
PQAccountFactory (CREATE2, salt = keccak256(rawPk) [+ index])
  ├─ deploys PQKey: SSTORE2 blob of expanded pk (ρ-expanded A, t1 NTT, tr)
  └─ deploys PQAccount (minimal, EntryPoint v0.8)
        validateUserOp → MLDSA65Verifier.verify(keyPointer, userOpHash, sig)
                         → SIG_VALIDATION_SUCCESS / FAILED (never revert on bad sig)
        execute / executeBatch (onlyEntryPoint)
        isValidSignature (ERC-1271) → same verifier
```

Sketch only, not decided:
- Keep the verifier as a separate stateless contract behind an interface. That lets us swap ZKNox, eth-act or skale (or a future precompile) without changing the account.
- Key setup may exceed one tx for ML-DSA-87 (skale's `registerA` is 19M). Plan for chunked key registration, or a deployment where the expanded key is precomputed off-chain and deployed as code.

## Plan

1. Pick a verifier. Reproduce its gas for ML-DSA-65 (and 87) in Foundry against noble-generated signatures with an empty context. → verify: noble sig passes on-chain; tampered sig fails; gas measured.
2. Minimal `PQAccount` + factory on v0.8. → verify: Foundry test drives `EntryPoint.handleOps` with a real ML-DSA UserOp.
3. viem client (`toSmartAccount`) + self-bundled `handleOps` on Sepolia. → verify: UserOp tx succeeds on Sepolia.
4. Try hosted bundlers (Pimlico, Alchemy) with a multi-million `verificationGasLimit`; fall back to a self-run Alto. → verify: UserOp accepted via `eth_sendUserOperation`.

## Open questions / decisions

1. ML-DSA-65, 87, or both? 87 limits verifier choice (eth-act/skale) and roughly doubles gas.
2. PQ-only or hybrid (ECDSA + ML-DSA)? Hybrid hedges unaudited verifiers.
3. Verifier: ZKNox (cheapest, experimental) or eth-act (formally verified, ~2× gas)?
4. Minimal custom account or ERC-7579 validator module (Kernel/Nexus/Safe7579)?
5. Is a self-run bundler acceptable, or must this work with hosted bundlers?
