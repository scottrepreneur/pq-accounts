/**
 * The hybrid account scenario on Sepolia through one submission path, on a
 * fresh account (offboarding is one-way): a hybrid transfer, a tampered
 * leanSPHINCS UserOp (refused), ECDSA offboarding, a PQ-only transfer and a
 * hybrid UserOp after offboarding (refused). The account is created by the
 * deployer calling KernelFactory directly: no Staker on Sepolia.
 *
 * Usage (through scripts/sepolia.sh): run <direct|alchemy|alto-safe|alto-unsafe> <account index>
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { kernelEntryPoint } from "@slicekit/wallet/kernel"
import {
  type Address,
  concat,
  createPublicClient,
  createWalletClient,
  type Hex,
  http,
  keccak256,
  parseEther,
  parseEventLogs,
  size,
  toHex
} from "viem"
import {
  type BundlerClient,
  createBundlerClient,
  entryPoint09Abi,
  toPackedUserOperation,
  type UserOperation
} from "viem/account-abstraction"
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"
import {
  getReplaceOwnerCalls,
  type HybridKernelDeployment,
  hybridKernelVerificationGas,
  type LeanSphincsKey,
  loadLeanSphincsSigner,
  toHybridKernelAccount,
  toLeanSphincsKey
} from "../src"
import { createRecorder, env, errorText, outDir, redact, sdkDir, sendThroughBundler, startAlto } from "./sepolia-lib"

type Path = "direct" | "alchemy" | "alto-safe" | "alto-unsafe"
type Call = { to: Address; value?: bigint; data?: Hex }
type Account = Awaited<ReturnType<typeof toHybridKernelAccount>>

const [path, indexArg] = process.argv.slice(2) as [Path, string]
if (!["direct", "alchemy", "alto-safe", "alto-unsafe"].includes(path) || indexArg === undefined)
  throw new Error("Usage: run <direct|alchemy|alto-safe|alto-unsafe> <account index>")
const index = BigInt(indexArg)

const record = createRecorder(resolve(outDir, `results-${path}-${index}.jsonl`), { truncate: true })

const addresses = JSON.parse(readFileSync(resolve(sdkDir, "deployments/sepolia.json"), "utf8"))
const deployment: HybridKernelDeployment = {
  entryPoint: { ...kernelEntryPoint, address: addresses.entryPoint },
  factory: addresses.kernelFactory,
  implementation: addresses.kernelImplementation,
  rootValidator: addresses.weightedValidator,
  staker: null
}

const transport = http(env("SEPOLIA_RPC_URL"))
const publicClient = createPublicClient({ chain: sepolia, transport })
const deployer = privateKeyToAccount(env("DEPLOYER_PRIVATE_KEY") as Hex)
const wallet = createWalletClient({ account: deployer, chain: sepolia, transport })
const ecdsaOwner = mnemonicToAccount(env("DEPLOYER_MNEMONIC"), { addressIndex: 3 })
const lean = toLeanSphincsKey({
  seed: keccak256(concat([env("DEPLOYER_PRIVATE_KEY") as Hex, toHex("pq-accounts sepolia leanSPHINCS")])),
  signer: await loadLeanSphincsSigner()
})
const recipient: Address = deployer.address
const transfer: Call[] = [{ to: recipient, value: parseEther("0.0001") }]

const makeAccount = (overrides: { ecdsa?: Account["address"] | typeof ecdsaOwner; leanSphincs?: LeanSphincsKey; owner?: "hybrid" | "leanSphincs" } = {}) =>
  toHybridKernelAccount({
    client: publicClient,
    deployment,
    ecdsa: overrides.ecdsa ?? ecdsaOwner,
    index,
    leanSphincs: overrides.leanSphincs ?? lean,
    ...(overrides.owner === undefined ? {} : { owner: overrides.owner })
  })

const tamperedLean: LeanSphincsKey = {
  publicKey: lean.publicKey,
  sign: (message) => {
    const signature = lean.sign(message)
    const at = 2 + 2 * 100
    const flipped = (Number.parseInt(signature.slice(at, at + 2), 16) ^ 1).toString(16).padStart(2, "0")
    return `${signature.slice(0, at)}${flipped}${signature.slice(at + 2)}` as Hex
  }
}

const userOperationEvent = (logs: Parameters<typeof parseEventLogs>[0]["logs"]) =>
  parseEventLogs({ abi: entryPoint09Abi, eventName: "UserOperationEvent", logs })[0]?.args

// ---------- submission paths ----------

/** Path (a): the deployer calls EntryPoint.handleOps itself. */
const direct = {
  build: async (account: Account, calls: Call[]) => {
    const fees = await publicClient.estimateFeesPerGas()
    const operation = {
      sender: account.address,
      nonce: await account.getNonce(),
      callData: await account.encodeCalls(calls),
      callGasLimit: 300_000n,
      verificationGasLimit: hybridKernelVerificationGas.validation,
      preVerificationGas: 60_000n,
      maxFeePerGas: fees.maxFeePerGas,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      signature: "0x"
    } as UserOperation<"0.9">
    return { ...operation, signature: await account.signUserOperation(operation) }
  },
  submit: async (step: string, account: Account, calls: Call[]) => {
    const operation = await direct.build(account, calls)
    const hash = await wallet.writeContract({
      address: deployment.entryPoint.address,
      abi: entryPoint09Abi,
      functionName: "handleOps",
      args: [[toPackedUserOperation(operation)], deployer.address]
    })
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    const event = userOperationEvent(receipt.logs)
    record({
      path, step, outcome: event?.success ? "success" : "failed", txHash: hash,
      userOpHash: event?.userOpHash, actualGasUsed: event?.actualGasUsed, actualGasCost: event?.actualGasCost,
      txGasUsed: receipt.gasUsed, effectiveGasPrice: receipt.effectiveGasPrice,
      txCostWei: receipt.gasUsed * receipt.effectiveGasPrice, signatureBytes: size(operation.signature)
    })
  },
  /** Simulates only: a refused operation is never sent. */
  refuse: async (step: string, account: Account, calls: Call[]) => {
    const operation = await direct.build(account, calls)
    const error = await publicClient
      .simulateContract({
        account: deployer,
        address: deployment.entryPoint.address,
        abi: entryPoint09Abi,
        functionName: "handleOps",
        args: [[toPackedUserOperation(operation)], deployer.address]
      })
      .then(() => undefined, (e: unknown) => e)
    const text = error instanceof Error ? redact(error.message) : error === undefined ? "" : String(error)
    record({ path, step, outcome: /AA24 signature error/.test(text) ? "rejected (AA24, eth_call)" : "NOT REJECTED", error: text.split("\n")[0] })
  }
}

/** Paths (b) and (c): eth_sendUserOperation to a bundler. */
const viaBundler = (bundler: BundlerClient, feeOverride?: () => Promise<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }>) => {
  let fees = feeOverride
  return {
    submit: async (step: string, account: Account, calls: Call[]) => {
      const attempt = async () =>
        sendThroughBundler({
          account,
          bundler,
          calls,
          client: publicClient,
          entryPoint: deployment.entryPoint.address,
          ...(fees === undefined ? {} : { fees: await fees() })
        })
      let sent: Awaited<ReturnType<typeof attempt>>
      try {
        sent = await attempt()
      } catch (error) {
        // Record what the bundler requires, then retry once with its own priority fee.
        record({ path, step, outcome: "refused at submission (default viem fees)", error: errorText(error) })
        if (path !== "alchemy" || fees !== undefined) throw error
        fees = rundlerFees(bundler)
        sent = await attempt()
      }
      const { event, hash, receipt, userOperation } = sent
      record({
        path, step, outcome: event.success ? "success" : "failed", userOpHash: hash,
        txHash: receipt.transactionHash, actualGasUsed: event.actualGasUsed,
        actualGasCost: event.actualGasCost, txGasUsed: receipt.gasUsed, effectiveGasPrice: receipt.effectiveGasPrice,
        signatureBytes: size(userOperation.signature), verificationGasLimit: userOperation.verificationGasLimit,
        callGasLimit: userOperation.callGasLimit, preVerificationGas: userOperation.preVerificationGas,
        maxFeePerGas: userOperation.maxFeePerGas, maxPriorityFeePerGas: userOperation.maxPriorityFeePerGas
      })
    },
    refuse: async (step: string, account: Account, calls: Call[]) => {
      const { account: _, ...operation } = (await bundler.prepareUserOperation({
        account,
        calls,
        ...(fees === undefined ? {} : await fees())
      })) as UserOperation<"0.9"> & { account: unknown }
      const signature = await account.signUserOperation(operation)
      const error = await bundler
        .sendUserOperation({ ...operation, entryPointAddress: deployment.entryPoint.address, signature })
        .then((hash) => new Error(`ACCEPTED ${hash}`), (e: unknown) => e)
      const text = errorText(error)
      record({ path, step, outcome: text.startsWith("ACCEPTED") ? "NOT REJECTED" : "rejected at submission", error: text })
    }
  }
}

const rundlerFees = (bundler: BundlerClient) => async () => {
  const priority = BigInt(await bundler.request({ method: "rundler_maxPriorityFeePerGas" as never }) as Hex)
  const block = await publicClient.getBlock()
  const baseFee = block.baseFeePerGas ?? 0n
  return { maxPriorityFeePerGas: priority, maxFeePerGas: baseFee * 2n + priority }
}

// ---------- scenario ----------

let stopAlto = () => {}
const submitter =
  path === "direct"
    ? direct
    : path === "alchemy"
      ? viaBundler(createBundlerClient({ client: publicClient, transport: http(env("ALCHEMY_BUNDLER_URL")) }))
      : (stopAlto = await startAlto({ entryPoint: deployment.entryPoint.address, label: `${path}-${index}`, safeMode: path === "alto-safe" }),
        viaBundler(createBundlerClient({ client: publicClient, transport: http("http://127.0.0.1:4337") })))

try {
  const hybrid = await makeAccount()
  const { factory, factoryData } = hybrid.kernelFactoryCall
  if (!(await publicClient.getCode({ address: hybrid.address }))) {
    const hash = await wallet.sendTransaction({ to: factory, data: factoryData })
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (!(await publicClient.getCode({ address: hybrid.address })))
      throw new Error(`KernelFactory.deploy did not create the predicted ${hybrid.address}`)
    record({ path, step: "create account (KernelFactory.deploy)", outcome: "success", account: hybrid.address, txHash: hash, txGasUsed: receipt.gasUsed, effectiveGasPrice: receipt.effectiveGasPrice, txCostWei: receipt.gasUsed * receipt.effectiveGasPrice })
  }
  if ((await publicClient.getBalance({ address: hybrid.address })) < parseEther("0.004")) {
    const hash = await wallet.sendTransaction({ to: hybrid.address, value: parseEther("0.005") })
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    record({ path, step: "fund 0.005 ETH", outcome: "success", txHash: hash, txCostWei: receipt.gasUsed * receipt.effectiveGasPrice })
  }

  await submitter.submit("hybrid transfer", hybrid, transfer)
  await submitter.refuse("tampered leanSPHINCS", await makeAccount({ leanSphincs: tamperedLean }), transfer)
  await submitter.submit(
    "offboard ECDSA",
    hybrid,
    getReplaceOwnerCalls({ from: hybrid.hybridOwnerId, to: hybrid.leanSphincsOwnerId, validator: hybrid.rootValidator })
  )
  await submitter.submit("PQ-only transfer", await makeAccount({ ecdsa: ecdsaOwner.address, owner: "leanSphincs" }), transfer)
  await submitter.refuse("hybrid after offboarding", hybrid, transfer)
} finally {
  stopAlto()
}
