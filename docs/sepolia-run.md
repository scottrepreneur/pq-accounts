# Sepolia run: hybrid ECDSA + leanSPHINCS on Kernel v4 (post-Glamsterdam)

Snapshot: 2026-12-05.
- Scripts: `sdk/scripts/sepolia*.ts`, run via `sdk/scripts/sepolia.sh` (secrets loaded at runtime, redacted from output).
- Raw results: `sdk/.cache/sepolia/` (gitignored).
- Sepolia has run **Glamsterdam** since 2026-10-06 13:53 UTC. [`eth_config`](https://eips.ethereum.org/EIPS/eip-7910) reports fork time `1791294816`, ePBS builder system contracts, and no next fork.

## Deployments (CREATE2, match Slice `32b522c` addresses)

| Contract | Address |
|---|---|
| [EntryPoint](https://eips.ethereum.org/EIPS/eip-4337#required-entrypoint-contract-functionality) v0.9 (pre-existing) | [`0x433709009B8330FDa32311DF1C2AFA402eD8D009`](https://sepolia.etherscan.io/address/0x433709009B8330FDa32311DF1C2AFA402eD8D009) |
| KernelUUPS (implementation) | [`0x6250926dd0309d9deaaeb4a2c413da5f3c4de37a`](https://sepolia.etherscan.io/address/0x6250926dd0309d9deaaeb4a2c413da5f3c4de37a) |
| KernelImmutableECDSA | [`0x03e2b3c7aab4080935f1e396337a19e0e5f3389a`](https://sepolia.etherscan.io/address/0x03e2b3c7aab4080935f1e396337a19e0e5f3389a) |
| KernelFactory | [`0x3d6d678742e276b6388fd06c1b8ecd19e2d64c2d`](https://sepolia.etherscan.io/address/0x3d6d678742e276b6388fd06c1b8ecd19e2d64c2d) |
| WeightedValidator | [`0x83c81ad23A7dA2B73Cb81bd14A2D4CeEE3631866`](https://sepolia.etherscan.io/address/0x83c81ad23A7dA2B73Cb81bd14A2D4CeEE3631866) |
| CompositeKeyVerifier | [`0xDFe90F3f030a9DD289DfdbE4a7431B7b56313E3E`](https://sepolia.etherscan.io/address/0xDFe90F3f030a9DD289DfdbE4a7431B7b56313E3E) |
| LeanSphincsVerifier | [`0x911A26244ad217f5992b6540c8171560f86c878b`](https://sepolia.etherscan.io/address/0x911A26244ad217f5992b6540c8171560f86c878b) |
| GasToken (OZ ERC20 + burnable, public mint) | [`0x436ed5a205a867ca7fa843da44b673afa7d0b389`](https://sepolia.etherscan.io/address/0x436ed5a205a867ca7fa843da44b673afa7d0b389) |

- No factory stake. Accounts are created by a direct `KernelFactory.deploy` transaction.
- Deploying the 24 KB Kernel contracts used ~37M gas each, and account creation used 1.22M. Glamsterdam reprices state creation heavily. The txs exceed 2^24, which suggests state gas sits outside the [EIP-7825](https://eips.ethereum.org/EIPS/eip-7825) cap. **[U]**

## Scenarios (account `0x15C1…AEeC`, direct `handleOps`)

| Step | Result | UserOp `actualGasUsed` |
|---|---|---|
| Hybrid transfer | ✅ | 346,262 |
| Tampered leanSPHINCS | ✅ refused (AA24, `eth_call`) | — |
| Offboard ECDSA (owner swap) | ✅ | 482,512 |
| PQ-only transfer | ✅ | 330,446 |
| Hybrid after offboarding | ✅ refused (AA24) | — |

- The first offboarding attempt ran out of gas at `callGasLimit` 150k (it needs ~195k). The run script now estimates `callGasLimit`.

## Submission paths

| Path | Status |
|---|---|
| Direct `handleOps` from the deployer | ✅ |
| Alchemy bundler | ❌ `EntryPoint version 0.9 is not currently enabled`, although `eth_supportedEntryPoints` lists v0.9. Needs enabling on the Alchemy app. |
| Self-hosted Alto 0.0.21 (Aug 2026) | ❌ The bundle tx reverted on-chain with `AA21 didn't pay prefund`. This Alto predates Glamsterdam gas accounting. |
| Self-hosted Alto `0.0.0-main.20261202T095933` with `--glamsterdam-enabled`, safe mode off | ✅ all ERC-20 scenarios |
| Alto safe mode ([ERC-7562](https://eips.ethereum.org/EIPS/eip-7562) tracing) | not run: the Alchemy free tier has no `debug_traceCall` |

Changes needed for the new Alto and the free-tier RPC:
- Executor keys move to `--v9-executor-private-keys` (`ALTO_V9_EXECUTOR_PRIVATE_KEYS`).
- `--max-block-range 9` and `--block-number-cache-ttl 2000` keep `eth_getLogs` within the free tier's 10-block limit.
- The runner reads receipts from `UserOperationEvent` logs itself.
- The runner detects readiness by polling the RPC port; this Alto no longer logs "Server listening".

## ERC-20 gas, post-Glamsterdam

Compares the bundle tx `gasUsed` on Sepolia (what the chain charges) with the local pre-Glamsterdam run (`sdk/test/e2e/erc20-gas.test.ts`). EOA rows are plain transactions.

| Operation | EOA | Kernel ECDSA | Kernel hybrid | Kernel PQ-only |
|---|---:|---:|---:|---:|
| mint (existing holder) | 42,610 (local 34,198) | 150,839 (local 113k) | 574,360 (local ~414k) | 566,168 (local ~397k) |
| transfer (holding recipient) | 42,771 | 151,006 | 574,360 | 566,168 |
| transfer (new recipient) | 140,691 (local 51,471) | 248,914 | 574,360 | 566,168 |
| burn | 42,119 | 150,272 | 572,312 | 564,120 |
| batch mint+transfer+burn | — | 176,867 | 617,368 | 609,176 |

### Finding 1: the calldata floor sets the cost of PQ UserOps

Every leanSPHINCS bundle tx costs exactly **15,000 + 64 gas per calldata byte**:
- 8,740 B → 574,360
- 8,612 B → 566,168

The Glamsterdam calldata floor ([EIP-7976](https://eips.ethereum.org/EIPS/eip-7976) with [EIP-2780](https://eips.ethereum.org/EIPS/eip-2780) intrinsic gas) binds. Validation (~200k) and execution fit under the floor, so the floor sets the cost:
- **Signature size, not verification gas, is what costs gas on L1 now.** The 7.9 KB leanSPHINCS signature alone is ~506k gas.
- **Execution up to the floor is effectively free.** A new-recipient transfer (+98k state gas for an EOA) costs the PQ account nothing extra. A three-op batch adds only ~43k.
- **The comparison with lattice schemes shifts.** ML-DSA-44 stays execution-bound: ~1.36M `handleOps` execution locally against a ~230k floor for 3.4 KB of calldata. So per UserOp it is ~2.5× leanSPHINCS, down from ~3× pre-Glamsterdam. Falcon-512 (0.7 KB signature, ~447k verify) would land in about the same range as leanSPHINCS. **[U: neither measured on Sepolia]**

### Finding 2: 4337 accounting overcharges PQ accounts under the floor

`actualGasUsed`, which the account pays, adds `preVerificationGas` to the measured validation and execution gas. Alto prices `preVerificationGas` at the full calldata floor (~615–627k for hybrid). But on-chain the floor already *covers* validation and execution, so the user pays for both:

| | bundle tx gasUsed | Alto `actualGasUsed` | overcharge |
|---|---:|---:|---:|
| Kernel ECDSA transfer | 151,006 | 186,072 | +35k (23%) |
| Kernel hybrid transfer | 574,360 | 905,846 | +332k (58%) |

The bundler keeps the difference. A bundler that knows the floor binds could price `preVerificationGas` as `floor − (validation + execution)`. Until bundlers do that, PQ users overpay by about the amount of the execution.

### Finding 3: state creation is much more expensive

The first balance for a new holder costs +98k gas for an EOA or an ECDSA Kernel account ([EIP-8037](https://eips.ethereum.org/EIPS/eip-8037) state gas), up from +17k before Glamsterdam. Account creation is 1.22M gas. Pre-Glamsterdam figures for deploys or first-use should not be used for mainnet planning after January.

## Spend

The whole Sepolia pass cost ~0.02 ETH from the deployer, mostly funding test accounts. The deployer has 0.1804 ETH left and the executor 0.0997.

## Next

- Enable EntryPoint v0.9 on the Alchemy app, then rerun the `alchemy` path.
- Use an RPC with `debug_traceCall` to run Alto safe mode (ERC-7562), which also tests whether bundlers accept the verifiers' `EXTCODECOPY`.
- Re-measure ML-DSA-44 and Falcon on Sepolia to quantify Finding 1's shift.
- Report Finding 2 to Pimlico: under the floor, `preVerificationGas` should subtract covered execution.
