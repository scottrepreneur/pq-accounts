# pq-accounts

Research into post-quantum ERC-4337 accounts on Ethereum: a hybrid ECDSA + leanSPHINCS owner that can later drop ECDSA, measured locally and on Sepolia.

**Status:** research code. Not audited, not for production use.

## Layout

| Path | What it is |
|---|---|
| [`sdk/`](sdk/) | viem smart account for a hybrid ECDSA + leanSPHINCS owner on Slice's Kernel v4 stack (EntryPoint v0.9), with end-to-end bundler tests and the Sepolia scripts. The current approach. |
| [`contracts/`](contracts/) | An earlier standalone EntryPoint v0.8 account (`HybridLeanSphincsAccount`) with Foundry tests and the leanSPHINCS C signer build. |
| [`experiments/slice-kernel/`](experiments/slice-kernel/) | Our hybrid and offboarding scenarios run on Slice's own test harness. |
| [`experiments/ml-dsa-44/`](experiments/ml-dsa-44/) | Gas benchmark of the Fireblocks and ZKNox ML-DSA-44 verifiers as Kernel owners. |
| [`docs/`](docs/) | Write-ups (below). |

## Docs

- [`docs/investigation.md`](docs/investigation.md): survey of ML-DSA verification on the EVM.
- [`docs/lean-sphincs.md`](docs/lean-sphincs.md): leanSPHINCS for ERC-4337, crypto trade-offs, and the lattice options for an HSM- or TSM-held owner.
- [`docs/slice-kernel.md`](docs/slice-kernel.md): the hybrid owner on Slice's Kernel v4 stack.
- [`docs/sepolia-run.md`](docs/sepolia-run.md): Sepolia deployments and post-Glamsterdam gas measurements.

## Setup

```sh
git clone --recurse-submodules <repo-url>
cp .env.example .env              # only needed for the Sepolia scripts
cp environment.example.sh environment.sh   # then `source ./environment.sh` before running scripts
cd contracts && ./script/build-signer.sh && forge test
```

See [`sdk/README.md`](sdk/README.md) for the SDK and end-to-end tests, and each experiment's `run.sh` for its requirements.

## License

[MIT](LICENSE). Dependencies keep their own licences.
