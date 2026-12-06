# contracts

An earlier, standalone approach: `HybridLeanSphincsAccount`, an ERC-4337 account on EntryPoint **v0.8** validated by leanSPHINCS plus an optional ECDSA owner. A self-call to `disableEcdsa()` makes it PQ-only. The current approach is the Kernel v4 account in [`../sdk`](../sdk); this one stays as a minimal reference.

- `src/`: the account and its CREATE2 factory.
- `test/`: Foundry tests. They sign with the leanSPHINCS C reference signer through FFI.
- `script/build-signer.sh`: builds that signer from `lib/lean-sphincs-evm` into `bin/`.

```sh
git submodule update --init --recursive
./script/build-signer.sh
forge test
```

Dependencies are git submodules in `lib/`: lean-sphincs-evm `284c36c`, account-abstraction `v0.8.0`, OpenZeppelin `v5.1.0` and forge-std `15b2df9`.
