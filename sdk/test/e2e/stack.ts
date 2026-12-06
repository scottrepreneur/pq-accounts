import { createPublicClient, http } from "viem"
import { createBundlerClient } from "viem/account-abstraction"
import { anvil } from "viem/chains"

export const rpcPort = 8545
export const bundlerPort = 4337
export const entryPointAddress = "0x433709009B8330FDa32311DF1C2AFA402eD8D009"

/** Anvil's default keys: 0 seeds (Slice's Staker owner), 1 executes bundles, 2 refills, 3 funds tests. */
export const anvilKeys = {
  executor: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  utility: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  funder: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6"
} as const

export const publicClient = createPublicClient({
  chain: anvil,
  transport: http(`http://127.0.0.1:${rpcPort}`)
})

export const bundlerClient = createBundlerClient({
  client: publicClient,
  transport: http(`http://127.0.0.1:${bundlerPort}`)
})
