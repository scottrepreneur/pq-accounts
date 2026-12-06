# @pq-accounts/sdk

A viem smart account for a hybrid ECDSA + leanSPHINCS owner on Slice's Kernel v4 stack (EntryPoint v0.9, `WeightedValidator` root), plus an end-to-end test that runs it through a real bundler.

`toHybridKernelAccount({ client, ecdsa, leanSphincs, owner?, index? })` creates the account with one root owner: a 2-of-2 composite key `[ECDSA address, LeanSphincsVerifier ‖ pubkey]` checked by `CompositeKeyVerifier`. Pass `owner: "leanSphincs"` after offboarding ECDSA to sign as the PQ-only owner (`LeanSphincsVerifier ‖ pubkey`). In that case `ecdsa` can be just the address. `verificationGasLimit` is set from constants (`hybridKernelVerificationGas`) because leanSPHINCS verifiers exit early on stub signatures, so bundler estimates come out too low. The bundler fills in the other gas fields.

## Run

```sh
pnpm install
pnpm test:e2e        # scripts/test-e2e.sh → vitest run
pnpm type-check
```

Requirements:

- Foundry (`anvil`, `forge`) and Node 24.
- Slice's wallet repo at commit 32b522c, with Solidity deps installed (`forge soldeer install` in `packages/contracts`). The default path is `../experiments/slice-kernel/.slice-wallet`; override it with `SLICE_WALLET_DIR`.
- A Base RPC URL in `SEED_KERNEL_SOURCE_RPC`. `SeedKernel.s.sol` copies EntryPoint, Multicall3 and the P-256 verifiers from Base. When the variable is unset, `source ../environment.sh` resolves it (copy `environment.example.sh` and adapt it to your secret manager). The URL only ever lives in the environment, and the seed log redacts it.
- Ports 8545 (anvil, chain id 31337) and 4337 (Alto) must be free. These are the ports in Slice's dev manifest.

The vitest globalSetup (`test/e2e/global-setup.ts`) does the following:

1. Starts anvil.
2. Seeds it with `SeedKernel.s.sol` (`KERNEL_V4_RELEASE_MANIFEST_JSON` = `deployments/kernel-v0.4.0.json`, `FOUNDRY_DYNAMIC_TEST_LINKING=false` for forge < 1.9). Forge output goes to `.cache/forge`, so the clone itself is never written to.
3. Starts Alto 0.0.21 for EntryPoint v0.9 with `--safe-mode false`, as Slice does. ERC-7562 opcode and storage rules are **not** enforced by this bundler.
4. Stops both process groups on teardown, failure or SIGINT.

Logs and `gas.json` go to `.cache/e2e`, or to `E2E_LOG_DIR` if set. A run killed with SIGKILL can leave anvil or Alto running. The next run then fails with "port in use".

## Covered (`test/e2e/hybrid-kernel-account.test.ts`)

Every UserOp goes through `eth_sendUserOperation`. Each rejection is checked twice: the bundler refuses it, and `EntryPoint.handleOps` reverts with `FailedOp(0, "AA24 signature error")`.

| Test | What it checks |
| --- | --- |
| a | The counterfactual address equals the `AccountDeployed` sender. The first UserOp deploys the account (through Slice's Staker) and sends ETH. |
| b | A second UserOp works on the deployed account. |
| c | A tampered leanSPHINCS signature is rejected. An ECDSA signature from the wrong key is rejected. |
| d | Offboarding: a hybrid-signed `addOwner(leanOnlyId, 1)` + `removeOwner(compositeId)` succeeds. After that, a PQ-only UserOp succeeds and a hybrid-signed one is rejected. |
| e | `actualGasUsed` and signature size are logged for every UserOp. |

## Dependency note

`vendor/slicekit-wallet-0.2.0-32b522c.tgz` is `@slicekit/wallet` built and packed from Slice commit 32b522c. The npm release `@slicekit/wallet@0.2.0` was published before that commit and ships no composite-key or leanSPHINCS primitives, and no `/utils` or `/lean-sphincs/signer.wasm` exports. The code imports only from the package's public entry points (`/protocol`, `/kernel`, `/lean-sphincs/signer.wasm`).
