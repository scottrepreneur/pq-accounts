# Investigation: leanSPHINCS for ERC-4337 accounts on Sepolia

Research snapshot: 2026-12-05.
- **Spot-checked directly:** the core parameters (leanVM PR #655) and the EVM verifier (CruzMolina/lean-sphincs-evm).
- **Unverified [U]:** everything else is from a research pass and is marked where it matters.

## What it is

leanSPHINCS is a stateless, hash-based signature scheme in the SPHINCS+ family. It is tuned for cheap EVM and zkVM verification.
- **Source:** Lean Ethereum.
- **Parameters:** [leanEthereum/leanVM#655](https://github.com/leanEthereum/leanVM/pull/655) (Tom Wambsgans, Nov 2026), "following sphincs.art with 2^30 lifetime, uniform, keccak, FORS".
- **Spec:** reference spec, test vectors and Lean 4 proofs are in ethereum/EthLib (`EthLib/Cryptography/Sphincs`).
- **Lineage:** it shares nconsigny's SPHINCS- research with the "SPHINCS- C13" scheme in lvingsarcophagus/pq-evm-account.

| Property | Value |
|---|---|
| Hash | Keccak-256, n = 16 (128-bit truncated nodes) |
| FORS | k = 24 trees, a = 10 |
| Hypertree | 3 layers, heights 8 / 8 / 10 |
| One-time sigs | WOTS+C (v = 64, T = 128) |
| Public key | **32 B** |
| Signature | **7,740 B** |
| Verify cost | 492 Keccak permutations |
| Security claim | 127-bit classical SUF-CMA (random-oracle/permutation model), ~64-bit vs Grover |
| Lifetime | 2^30 signatures per key (bound proven to ~1.18e9) |
| State | Stateless; the 2^30 cap is the caller's responsibility |

The scheme is **not FIPS 205 (SLH-DSA)**: its parameters, the WOTS+C one-time signature, and the Keccak hash are all non-standard. FORS and the address layout follow SPHINCS+/SLH-DSA (checked against the verifier source). The authors call this "not the definitive parameter set", and any parameter change means new keys.

## On-chain verification (Sepolia today)

There is no precompile, so verification needs a contract.
- **[CruzMolina/lean-sphincs-evm](https://github.com/CruzMolina/lean-sphincs-evm)** (MIT, unaudited: "emergency stopgap / research implementation")
  - Yul verifier: **114,556 gas** worst-case execution, 1,867 B of runtime bytecode.
  - Checked against 26 EthLib vectors.
  - Ships `HybridPQAIAccount.sol` ([ERC-1271](https://eips.ethereum.org/EIPS/eip-1271) Safe owner), a Safe guard and `HybridPQAI7702.sol` ([EIP-7702](https://eips.ethereum.org/EIPS/eip-7702) delegation target).
  - No [ERC-4337](https://eips.ethereum.org/EIPS/eip-4337) account. We'd write one around the verifier.
  - Includes a C99 signer that matches EthLib KATs.
- Protocol track (all drafts or devnet-only) [U]:
  - A native leanSPHINCS verify in [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141) frame transactions (~13,200 gas in a Besu issue).
  - [EIP-8288](https://eips.ethereum.org/EIPS/eip-8288) aggregation, which lists 3,000 gas.
  - Nethermind client support.
  - A Bogota devnet planned for 7 Dec.

## UserOp cost estimate

| Component | Approx. gas |
|---|---|
| Verification (`verificationGasLimit`) | ~115k verify + account overhead → ~150–200k |
| Signature calldata (7.7 KB, in `preVerificationGas`) | ~124k standard; up to ~310k under the [EIP-7623](https://eips.ethereum.org/EIPS/eip-7623) floor |
| **Total per UserOp** | **~300–500k** |

The key operational difference from ML-DSA is that verification gas is around 150–200k, compared with 1.5–5M for ML-DSA. That stays within hosted bundler limits (Rundler's default is 5M) and is likely under [ERC-7562](https://eips.ethereum.org/EIPS/eip-7562)'s 500k LIM-060, so we shouldn't need a self-run bundler [U: needs an empirical test].

The public key is 32 bytes, so it fits in a single storage slot. There's no SSTORE2 blob and no key-expansion transaction. A counterfactual address can come from [`CREATE2`](https://www.evm.codes/#f5) with salt = pk.

### Measured (Foundry, `contracts/`, 2026-12-05)

These numbers come from a hybrid ECDSA + leanSPHINCS account on a local EntryPoint v0.8, using the pinned CruzMolina verifier `284c36c` and the C signer through FFI. They do not include a Sepolia run.

| Metric | Value |
|---|---|
| `validateUserOp` (hybrid) | 128,265 gas |
| `handleOps` execution (1 op, ETH transfer) | 286,565 gas |
| `handleOps` calldata | 8,516 B (7,861 non-zero) |
| Intrinsic calldata cost (standard) | 149,396 gas (incl. 21k base) |
| EIP-7623 floor | 341,990 gas (not binding: standard total is higher) |
| **Approx. total tx gas** | **~436k** |

## Off-chain signing

- **C99:** `lean_sphincs_cli.c` in lean-sphincs-evm, ~165 ms per signature.
- **Rust:** [Soubhik-10/lean-sphincs](https://github.com/Soubhik-10/lean-sphincs), 93 ms sign, 39 µs verify, unaudited [U].
- **TypeScript:** no published package [U]. A private `pq-hash` port reportedly matches EthLib vectors and signs in 0.5–0.9 s.
- **Options for viem:**
  1. Port the verifier logic and signer to TS, using `@noble/hashes` keccak.
  2. Compile the C or Rust signer to WASM.
  3. Shell out to the C CLI for a PoC.

## Comparison

| | leanSPHINCS | SPHINCS- C13 (pq-evm-account) | ML-DSA-65 (Solidity) | SLH-DSA-SHA2-128s |
|---|---|---|---|---|
| Standard | No (EF spec + Lean proofs) | No | FIPS 204 | FIPS 205 |
| Signature | 7,740 B | 3,688 B | 3,309 B | 7,856 B |
| Public key on-chain | 32 B | 32 B seed + root | ~20 KB expanded | 32 B |
| Verify gas | ~115k | ~98k | ~1.5–3.5M | not measured on EVM |
| Sigs per key | 2^30 | ~2^20 (~4M) | unlimited | 2^64 |
| Sign time | ~0.1 s native | very slow (~10M hashes) | ms | slow |
| Hosted bundler OK | Likely | Likely | Unlikely without config | — |

## Cryptographic trade-offs: leanSPHINCS vs ML-DSA vs Falcon

Sources:
- Sizes and NIST levels are from FIPS 204/205 and the Falcon spec.
- EVM gas figures are from the repos cited above, plus [ZKNoxHQ/ETHFALCON](https://github.com/ZKNoxHQ/ETHFALCON) (README, 2026-12-05).
- Items marked **[U]** were not verified.

### At a glance (like-for-like security levels)

| | leanSPHINCS | SLH-DSA-128s | ML-DSA-44 | ML-DSA-65 | Falcon-512 | Falcon-1024 |
|---|---|---|---|---|---|---|
| Family | Hash (SPHINCS+-like) | Hash | Module lattice | Module lattice | NTRU lattice | NTRU lattice |
| Hardness assumption | Keccak-f ≈ ideal permutation | Hash function properties | MLWE + MSIS | MLWE + MSIS | NTRU-SIS | NTRU-SIS |
| NIST level (approx.) | ~1 (n = 16) | 1 | 2 | 3 | 1 | 5 |
| Standard | None (EF spec + Lean proofs) | FIPS 205 | FIPS 204 | FIPS 204 | FN-DSA, FIPS 206 **[U: final?]** | FIPS 206 **[U]** |
| Public key | 32 B | 32 B | 1,312 B | 1,952 B | 897 B | 1,793 B |
| Signature | 7,740 B | 7,856 B | 2,420 B | 3,309 B | ~666 B | ~1,280 B |
| Sigs per key | 2^30 | 2^64 | unbounded | unbounded | unbounded | unbounded |
| EVM verify (best known) | **~115k** | not measured | ~1.2M | ~1.5M (unaudited) – 3.5M (formally verified) | ~447k (NIST, experimental); 1.4M ETH variant on main | ~846k (experimental) |
| On-chain key storage | 1 slot | 1 slot | ~20 KB expanded (code) | ~20+ KB expanded (code) | ~1 KB NTT form (SSTORE2) | ~2 KB **[U]** |
| Signing | Deterministic hashing only, ~0.1 s native | Slow (s-variant) | Fast; rejection sampling | Fast; rejection sampling | Fast but needs floating-point Gaussian sampling | Same |
| Precompile path | Frame-tx / aggregation drafts | — | [EIP-8051](https://eips.ethereum.org/EIPS/eip-8051) | [EIP-8355](https://eips.ethereum.org/EIPS/eip-8355) | [EIP-8052](https://eips.ethereum.org/EIPS/eip-8052) | EIP-8052 |

The ML-DSA-65/87 the project originally targeted sits one or two NIST levels above leanSPHINCS. For a like-for-like comparison, use ML-DSA-44 and Falcon-512.

### 1. Security assumptions

- **Hash-based (leanSPHINCS, SLH-DSA)** is the most conservative choice. Security reduces to properties of the hash function alone, with no algebraic structure to attack.
  - Caveat for leanSPHINCS: its proof treats Keccak-f[1600] as an ideal random permutation. That is the standard idealisation for sponge constructions, but stronger than "Keccak-256 is collision resistant".
  - The proofs are machine-checked in Lean, which is unusual and valuable. They have mostly one author, and one counting gap was found and fixed.
  - There is no independent cryptanalysis of these specific parameters.
- **Lattice (ML-DSA, Falcon)** relies on structured-lattice problems: Module-LWE/SIS, and NTRU-SIS for Falcon.
  - These assumptions have been vetted heavily through the NIST process.
  - They are younger than hash assumptions and carry algebraic structure. A structural breakthrough would hit every lattice scheme (and ML-KEM) together.
  - No such attack is known.
- **Net:** leanSPHINCS has the strongest assumption but the least-reviewed concrete design. ML-DSA has a weaker class of assumption but the most-reviewed design.

### 2. Security level

- With n = 16, leanSPHINCS gives 128-bit classical and ~64-bit generic quantum (Grover) security. That is the same posture as SLH-DSA-128 and Falcon-512 (NIST level 1).
- NIST treats level 1 as acceptable because Grover parallelises poorly. It is still below ML-DSA-65 (level 3) and ML-DSA-87 / Falcon-1024 (level 5).
- No "leanSPHINCS-192/256" exists today. Moving up would roughly double signature size and verify cost (compare SLH-DSA-Keccak-256s at ~29.8 KB / ~559k gas).

### 3. Signature budget and statefulness

- All candidates are stateless: no state to corrupt or double-use, unlike XMSS/LMS.
- leanSPHINCS is proven only up to ~1.18e9 signatures (2^30 nominal). Security degrades gradually beyond that rather than collapsing.
  - For a human wallet this is effectively unlimited.
  - For high-frequency agents or bots it is a real limit (100 sig/s exhausts it in ~4 months).
  - The account or wallet should track usage and rotate keys.
- Lattice schemes have no practical limit.

### 4. Implementation and side-channel risk (signing side)

- **leanSPHINCS** signing is only hashing: easy to make constant-time and portable to hardware wallets and WASM.
  - Main known weakness: fault attacks on deterministic SPHINCS-style signing. A glitch during signing can cause one-time-key reuse inside the hypertree ("tree grafting"), enabling forgeries.
  - Mitigation: verify-after-sign or redundant computation.
  - Signing cost (~0.1 s native) is high compared with lattices, and noticeably slow on secure elements **[U: no Ledger benchmark found]**.
- **ML-DSA** signing is fast.
  - Rejection sampling and NTT arithmetic need careful masking against power and EM side channels.
  - Hedged signing (FIPS 204 default) mitigates fault and nonce issues.
  - It is the most widely supported in HSMs, cloud KMS, and libraries such as noble and liboqs **[U: KMS support from memory]**.
- **Falcon** is the hardest to implement safely.
  - Signing needs floating-point discrete Gaussian sampling, which is notoriously hard to make constant-time.
  - Several published side-channel key-recovery attacks exist.
  - Key generation is complex.
  - It is a poor fit for hardware wallets and the weakest choice for user-held signing keys today.

### 5. On-chain economics (Sepolia / L1, no precompile)

- **Verification gas:** leanSPHINCS (~115k) ≪ Falcon-512 (~447k, experimental) < ML-DSA-44 (~1.2M) < ML-DSA-65 (1.5–3.5M).
  - Only leanSPHINCS comfortably fits standard bundler validation limits today.
  - Falcon-512 likely fits **[U: bundler limits]**. ML-DSA needs a permissive or self-run bundler.
- **Calldata:** the ordering reverses. Falcon (~0.7 KB) < ML-DSA (2.4–3.3 KB) < leanSPHINCS (7.7 KB).
  - On L1, leanSPHINCS calldata (~124–310k gas) still costs less than lattice verification.
  - On rollups, where data posting dominates, Falcon and ML-DSA signatures are 3–11× cheaper to post.
- **Key setup:** leanSPHINCS needs one storage slot. Lattice verifiers need an expanded or NTT-form key deployed as code: Falcon ~1 KB, ML-DSA ~20 KB at ~4–9M gas once.
- **With precompiles** (EIP-8051/8052/8355, all drafts), lattice verification falls to ~4.5k–13.5k gas. Falcon's tiny signatures would then win on total cost everywhere. leanSPHINCS's current advantage is specific to the no-precompile world.

#### Lattice options for an HSM/TSM-held owner

For a key held in an HSM or a threshold signer (TSM), the verifier must accept **standard** signatures. ZKNox's Keccak-based "ETH" variants are cheaper because the EVM hashes Keccak natively, but an HSM signs with SHAKE, so those variants can't verify HSM output.

| Option | Verify gas | One-time key setup | Signature / pk | HSM/TSM signing | Notes |
|---|---|---|---|---|---|
| **ML-DSA-44**, [Fireblocks](https://github.com/fireblocks-labs/evm-ml-dsa-verifier) | 1,229,233 (measured) | ~4.43M tx (20,545-B expanded key as code) | 2,420 / 1,312 B | Yes (FIPS 204 final; nShield, Luna; threshold ML-DSA in research) | 44 only. MIT (GitHub shows NOASSERTION because of an appended third-party notice). Unaudited; ACVP + Wycheproof; Lean proofs. |
| **ML-DSA-44**, [ZKNox](https://github.com/ZKNoxHQ/ETHDILITHIUM) `exp/packed-verifier` | 1,191,990 (measured) | ~4.88M tx (`setKey`; README says ~8.71M) | 2,420 / 1,312 B | Yes | MIT, unaudited, experimental branch. Already [ERC-7913](https://eips.ethereum.org/EIPS/eip-7913); no wrapper needed. |
| ML-DSA-65, ZKNox / eth-act | ~1.54M / ~3.5M | as above, larger | 3,309 / 1,952 B | Yes | One NIST level higher; eth-act is formally verified. |
| Falcon-512, [ZKNox](https://github.com/ZKNoxHQ/ETHFALCON) | ~447k (experimental) | ~1 KB key as code | 666 / 897 B | Poor: floating-point Gaussian sampling, side-channel risk; little HSM support; threshold Falcon impractical | FIPS 206 (FN-DSA) not final. |
| *leanSPHINCS (baseline)* | *~115–140k* | *one slot* | *7,740 / 32 B* | *No HSM support* | *Not standardized.* |

- **Most viable custodied lattice option: standard ML-DSA-44.** Its verification costs ~8× leanSPHINCS. That is above most public bundlers' default verification limits, so it needs a permissive or self-hosted bundler until a precompile ships.
- **Falcon-512 is the gas benchmark, not the custody target,** until FIPS 206 is final and HSMs sign it.
##### Measured as a Kernel v4 owner (Foundry, Slice harness, 2026-12-05)

Reproduce with `./experiments/ml-dsa-44/run.sh`. Pinned commits:
- Fireblocks `cca262b`
- ZKNox `f85ca80`
- Slice `32b522c`

Signatures come from `@noble/post-quantum` 0.7.1 `ml_dsa44`: pure ML-DSA, empty context, signing the raw 32-byte digest.

| | leanSPHINCS (ECDSA + PQ) | Fireblocks ML-DSA only | Fireblocks ECDSA + ML-DSA | ZKNox ML-DSA only | ZKNox ECDSA + ML-DSA |
|---|---|---|---|---|---|
| `validateUserOp` gas | 167,171 | 1,242,241 | 1,247,322 | 1,201,253 | 1,211,362 |
| `handleOps` execution (cold, ±2%) | 345,722 | 1,406,752 | 1,394,308 | 1,368,264 | 1,358,348 |
| Signature bytes | 7,914 | 2,465 | 2,582 | 2,465 | 2,582 |
| `handleOps` calldata | 8,740 B | 3,300 B | 3,396 B | 3,300 B | 3,396 B |

- **Validation costs ~7.2–7.5× leanSPHINCS.** Calldata is ~2.6× smaller, which saves only ~70–80k on L1. On a rollup, data posting dominates, so the smaller signature matters more.
- **ZKNox is ~40k cheaper per op than Fireblocks.** It needs no adapter; the Fireblocks ERC-7913 wrapper adds ~5k.
- **Invalid signatures cost the same as valid ones** (~1.2M). Neither verifier exits early on a bad signature, so a griefed or rejected op costs a bundler full price.
- **Tampered signatures are refused with AA24:** flipped c̃, flipped z, a different key's signature, and the composite's wrong-ECDSA or single-member cases.
- **Per-chain setup:** each verifier deploys once (~5.2–5.3M tx) plus a shared Keccak-f helper (~4.7M), and each key needs its own setup (above).
  - All are under the [EIP-7825](https://eips.ethereum.org/EIPS/eip-7825) cap of 2^24.
  - ZKNox's verifier is 24,383 B, only 193 B under the [EIP-170](https://eips.ethereum.org/EIPS/eip-170) code-size limit.
- **Not yet checked:**
  - ERC-7562 compliance. Both verifiers read the key contract's code ([`EXTCODECOPY`](https://www.evm.codes/#3c)) during validation, which some bundlers may restrict.
  - Any real bundler. A `verificationGasLimit` of at least ~1.3M is required.

### 6. Ecosystem trajectory

- **Lattice:** NIST standards, broad industry adoption, three precompile EIPs.
- **leanSPHINCS:** backed by EF/Lean Ethereum, with consensus and aggregation work (leanVM, EIP-8288, frame-tx native verification drafts).
- It is not yet clear which will get a precompile first on L1.

### Recommendation

- **Now (Sepolia PoC):** leanSPHINCS + ECDSA hybrid.
  - It is the only option with verification cheap enough for standard 4337 infrastructure.
  - The hash-based assumption pairs well with ECDSA as a hedge while the leanSPHINCS design matures.
- **Build in crypto-agility:** our minimal account binds `verifier` and `pqPubKey` as immutables, so it can't move to an ML-DSA or Falcon key or precompile later. The Slice Kernel v4 stack ([slice-kernel.md](slice-kernel.md)) solves this. Owners are ERC-7913 `(verifier, key)` pairs, so adding an HSM/TSM-held ML-DSA-44 owner is an `addOwner` signed by the current owner, at the same address. The ECDSA → leanSPHINCS-only swap on Sepolia used this same mechanism. Rotation should sit behind a timelock or guardians.
- **Optional PQ+PQ hybrid** (leanSPHINCS + Falcon-512 or ML-DSA-44): protects against a break in either family, at roughly 0.6–1.3M validation gas. Worth it only for high-value accounts.
- **User-held keys:** prefer leanSPHINCS or ML-DSA over Falcon, given Falcon's signing side-channel risks.

## Key custody: HSMs, TEEs and MPC

Snapshot: 2026-12-05. Vendor support is from vendor announcements and secondary sources. Items marked **[U]** should be confirmed with the vendor.

**The core tension:** guarded signers natively support the NIST schemes (ML-DSA, SLH-DSA), which are expensive or unmeasured to verify on the EVM. The scheme that is cheap on-chain (leanSPHINCS) is supported natively nowhere. Composing keys at the account level (see [slice-kernel.md](slice-kernel.md)) bridges the two.

### HSMs

- **Native PQ support (NIST schemes only):**
  - [Entrust nShield 5](https://www.entrust.com/company/newsroom/entrust-nshield-hsms-achieve-validation-from-nist-cryptographic-algorithm-validation-program) firmware 13.8 has ML-DSA and SLH-DSA (CAVP-validated). Its FIPS 140-3 validation is in the CMVP queue.
  - Thales Luna 7.9 has ML-DSA. SLH-DSA support is disputed **[U]**.
  - Google Cloud KMS lists ML-DSA-65 and SLH-DSA-SHA2-128s.
  - AWS KMS ML-DSA availability is disputed **[U]**.
  - Sources: [encryptionconsulting.com](https://www.encryptionconsulting.com/are-your-hsms-pqc-ready/), [quantumsecuritydefence.com](https://quantumsecuritydefence.com/insights/pqc-vendor-selection-cryptographic-library-providers/).
- **leanSPHINCS** will not be native in any HSM because it isn't standard. It can run as custom code inside the boundary, via Thales Luna Functionality Modules or nShield CodeSafe.
  - The reference signer is small, dependency-free C99 using only Keccak, so it ports easily.
  - Expect seconds per signature on HSM processors versus ~0.1 s natively **[U: estimate, not benchmarked]**.
  - Custom firmware is a heavier certification and operations path than a native algorithm.
- **Statelessness suits HSM clusters.** Stateful XMSS/LMS keys need their counter kept in sync across cluster members and backups. leanSPHINCS/SLH-DSA keys are a seed that replicates freely. Only the 2^30 signature budget needs application-level tracking.
- **Fault attacks** on deterministic hash-based signing are the main hardware threat. Mitigate by verifying each signature before release (Slice's WASM signer already does this).

### TEEs (AWS Nitro Enclaves, Intel TDX)

- This is the most practical guarded home for a leanSPHINCS key today.
- Run the C or WASM signer in an attested enclave that releases signatures only for UserOp hashes that pass policy.
- Blockdaemon Builder Vault already runs its TSM nodes in Nitro on AWS ([AWS Marketplace](https://aws.amazon.com/marketplace/pp/prodview-df3uvv72xxtmw)), so this is operationally familiar.

### MPC / threshold signing (e.g. Blockdaemon Builder Vault TSM)

- **Builder Vault:** no public PQ algorithm support found ([docs](https://docs.blockdaemon.com/docs/what-is-builder-vault-tsm), [product page](https://www.blockdaemon.com/mpc-wallets-and-vaults/builder-vault)).
- **Threshold ML-DSA** is maturing in research, producing signatures that pass unmodified FIPS 204 verification. Nothing found is in production; it is a plausible vendor roadmap item.
  - [Quorus](https://eprint.iacr.org/2025/1163) (USENIX Security 2026): any number of parties.
  - [Celi, del Pino et al.](https://csrc.nist.gov/csrc/media/events/2025/sixth-pqc-standardization-conference/efficient%20threshold%20ml-dsa%20up%20to%206%20parties.pdf): ≤6 parties, ms signing.
  - Trilithium: 2-party.
  - [Triptych](https://eprint.iacr.org/2026/3084.pdf) and [arXiv 2601.20917](https://arxiv.org/pdf/2601.20917) are preprints.
- **Threshold leanSPHINCS / SPHINCS+ is impractical.** Signing evaluates hundreds of thousands of Keccak calls over values derived from the secret seed, and secure multiparty Keccak is very expensive **[U: reasoning, not benchmarked]**. Don't expect hash-based signatures from MPC products.

### Recommended pattern: threshold in the account, not the signer

Slice's weighted owners and composite keys let each key live in the guard that suits it, with the account requiring several:

| Key | Custody | Guards against |
|---|---|---|
| ECDSA | MPC TSM (e.g. Builder Vault) | Single device or insider compromise today |
| leanSPHINCS | HSM custom firmware or Nitro enclave | Quantum break of ECDSA |
| Optional 2nd PQ key / guardian | Separate custodian or HSM | Loss or compromise of one PQ key |

- **Composition:** a composite 2-of-2 or a weighted 2-of-3. Each signer independently signs the same composite digest, and the digest names no key, so orchestration is simple.
- **Policies:** Slice's on-chain policies (spending limits, timelock, scoped calls) can mirror a TSM policy engine and are enforced by the chain.
- **Cost:** about +140k gas and +7.7 KB calldata per additional leanSPHINCS approval.
- **Compliance path:** add an ERC-7913 verifier so an HSM-native ML-DSA or SLH-DSA key can be an owner, with no new account address. ML-DSA verification is ~1.2–3.5M gas; SLH-DSA on the EVM is unmeasured.

### Open questions for vendors

- **Blockdaemon:** is threshold ML-DSA on the roadmap? Can custom signing code run in or alongside the Nitro-hosted TSM?
- **HSM vendor:**
  - Custom firmware support (Luna Functionality Modules, CodeSafe) and its Keccak throughput.
  - Is SLH-DSA in shipping, FIPS-validated firmware?
- **Cloud KMS:** ML-DSA / SLH-DSA general availability in our regions, and the key specs.

## Risks

- No audits of any implementation and no independent cryptanalysis. Only the Lean proofs exist, mostly by one author, and an earlier proof had a counting gap that was later fixed.
- The parameters may still change, which would mean redeploying the verifier and rotating keys.
- Security rests on Keccak-f behaving as an ideal permutation.
- The account must enforce, or the wallet must track, the 2^30 signing budget.
- Calldata dominates cost on L1. The 7.7 KB signature is about 2× C13's.

## Proposed PoC architecture

```
LeanSphincsVerifier (CruzMolina Yul, deployed once)
LeanSphincsAccountFactory (CREATE2, salt = pk)
  └─ LeanSphincsAccount (EntryPoint v0.8)
       pk: bytes32 (single slot)
       validateUserOp → verifier.verify(pk, userOpHash, sig) → 0 / 1 (never revert on bad sig)
       execute / executeBatch (onlyEntryPoint)
       isValidSignature (ERC-1271)
Client: viem toSmartAccount + leanSPHINCS signer (C CLI → WASM/TS later)
```

## Open questions

1. PQ-only, or hybrid with ECDSA? Hybrid hedges an unaudited, non-standard scheme.
2. Signer: shell out to the C CLI for the PoC, or invest in a TS/WASM signer now?
3. Single key, or support key rotation (to handle the 2^30 budget and parameter changes)?
