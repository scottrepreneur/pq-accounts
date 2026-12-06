/**
 * Deploys, idempotently, what the hybrid Kernel account needs on Sepolia: the
 * Kernel v4 release and Slice's WeightedValidator, CompositeKeyVerifier and
 * LeanSphincsVerifier, each through the CREATE2 deployer at its pinned
 * address. Slice's init code comes from the forge build `pnpm test:e2e` makes
 * (`.cache/forge/out`, solc 0.8.36, osaka). Anything that would land elsewhere
 * is refused. Needs DEPLOYER_PRIVATE_KEY and SEPOLIA_RPC_URL in the environment.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  concat,
  createPublicClient,
  createWalletClient,
  getContractAddress,
  type Hex,
  http,
  isAddressEqual,
  keccak256,
  toHex,
  zeroHash
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"

const sdkDir = resolve(import.meta.dirname, "..")
const contractsDir = resolve(
  process.env.SLICE_WALLET_DIR ?? resolve(sdkDir, "../experiments/slice-kernel/.slice-wallet"),
  "packages/contracts"
)
const create2Deployer = "0x4e59b44847b379578588920cA78FbF26c0B4956C"
const entryPoint = "0x433709009B8330FDa32311DF1C2AFA402eD8D009"

const env = (name: string) => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required.`)
  return value
}

const manifest = JSON.parse(readFileSync(resolve(contractsDir, "deployments/kernel-v0.4.0.json"), "utf8")) as {
  contracts: { name: string; init_code: Hex; expected_address: Hex }[]
}
const sliceAddresses = JSON.parse(readFileSync(resolve(contractsDir, "deployments/addresses.json"), "utf8"))
  .contracts as Record<string, { address: Hex }>
const sliceInitCode = (name: string) =>
  JSON.parse(readFileSync(resolve(sdkDir, `.cache/forge/out/${name}.sol/${name}.json`), "utf8")).bytecode
    .object as Hex

const targets = [
  ...manifest.contracts.map((c) => ({ name: c.name, salt: zeroHash, initCode: c.init_code, expected: c.expected_address })),
  ...(
    [
      ["LeanSphincsVerifier", "leansphincs.verifier", "leanSphincsVerifier"],
      ["CompositeKeyVerifier", "slice.kernel.composite-key-verifier.v1", "compositeKeyVerifier"],
      ["WeightedValidator", "slice.kernel.weighted-validator.v1", "weightedValidator"]
    ] as const
  ).map(([name, label, key]) => ({
    name,
    salt: keccak256(toHex(label)),
    initCode: sliceInitCode(name),
    expected: sliceAddresses[key]?.address as Hex
  }))
]

const transport = http(env("SEPOLIA_RPC_URL"))
const publicClient = createPublicClient({ chain: sepolia, transport })
const wallet = createWalletClient({
  account: privateKeyToAccount(env("DEPLOYER_PRIVATE_KEY") as Hex),
  chain: sepolia,
  transport
})

for (const { name, salt, initCode, expected } of targets) {
  const address = getContractAddress({ opcode: "CREATE2", from: create2Deployer, salt, bytecode: initCode })
  if (!isAddressEqual(address, expected)) throw new Error(`${name} would land at ${address}, not ${expected}.`)
}

const results = []
for (const { name, salt, initCode, expected } of targets) {
  if (await publicClient.getCode({ address: expected })) {
    console.info(`${name}: already at ${expected}`)
    results.push({ name, address: expected, tx: null })
    continue
  }
  const hash = await wallet.sendTransaction({ to: create2Deployer, data: concat([salt, initCode]) })
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  if (receipt.status !== "success" || !(await publicClient.getCode({ address: expected })))
    throw new Error(`${name} deployment failed: ${hash}`)
  console.info(`${name}: deployed at ${expected} (${hash}, gas ${receipt.gasUsed})`)
  results.push({
    name,
    address: expected,
    tx: hash,
    gasUsed: receipt.gasUsed.toString(),
    effectiveGasPrice: receipt.effectiveGasPrice.toString()
  })
}

const byName = Object.fromEntries(results.map((r) => [r.name, r.address]))
mkdirSync(resolve(sdkDir, "deployments"), { recursive: true })
writeFileSync(
  resolve(sdkDir, "deployments/sepolia.json"),
  `${JSON.stringify(
    {
      chainId: sepolia.id,
      entryPoint,
      kernelImplementation: byName.KernelUUPS,
      kernelImmutableEcdsa: byName.KernelImmutableECDSA,
      kernelFactory: byName.KernelFactory,
      weightedValidator: byName.WeightedValidator,
      compositeKeyVerifier: byName.CompositeKeyVerifier,
      leanSphincsVerifier: byName.LeanSphincsVerifier,
      staker: null
    },
    null,
    2
  )}\n`
)
mkdirSync(resolve(sdkDir, ".cache/sepolia"), { recursive: true })
writeFileSync(resolve(sdkDir, ".cache/sepolia/deploy.json"), `${JSON.stringify(results, null, 2)}\n`)
