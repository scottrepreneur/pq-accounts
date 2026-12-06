/**
 * The ERC-20 mint/transfer/burn gas benchmark on Sepolia (Glamsterdam): the
 * deployer as an EOA, then Kernel ECDSA, Kernel hybrid and Kernel PQ-only, each
 * through one submission path. Account creation, funding and token setup are
 * recorded as separate setup rows. Without --send it only prints the plan and
 * a spend estimate.
 *
 * Usage (through scripts/sepolia.sh):
 *   erc20 <direct|alto> [--send] [--max-spend 0.02] [--senders eoa,ecdsa,hybrid,pq] [--predeposit]
 */
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { kernelEntryPoint } from "@slicekit/wallet/kernel"
import {
  type Address,
  concat,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  formatEther,
  type Hash,
  type Hex,
  hexToBytes,
  http,
  keccak256,
  parseEther,
  parseEventLogs,
  size,
  toHex
} from "viem"
import {
  createBundlerClient,
  entryPoint09Abi,
  getUserOperationHash,
  type SmartAccount,
  toPackedUserOperation,
  type UserOperation
} from "viem/account-abstraction"
import { mnemonicToAccount, privateKeyToAccount, privateKeyToAddress } from "viem/accounts"
import { sepolia } from "viem/chains"
import { gasTokenAbi, gasTokenBytecode } from "../test/e2e/token/gas-token"
import {
  getReplaceOwnerCalls,
  type HybridKernelDeployment,
  loadLeanSphincsSigner,
  toEcdsaKernelAccount,
  toHybridKernelAccount,
  toLeanSphincsKey
} from "../src"
import { createRecorder, env, errorText, outDir, sdkDir, sendThroughBundler, startAlto } from "./sepolia-lib"
import { writeReport } from "./sepolia-erc20-report"

type Path = "direct" | "alto"
type Call = { to: Address; value?: bigint; data?: Hex }
type Account = SmartAccount & { kernelFactoryCall: { factory: Address; factoryData: Hex } }
type Outcome = {
  txHash: Hash
  txGasUsed: bigint
  effectiveGasPrice: bigint
  userOpHash?: Hash | undefined
  success: boolean
  actualGasUsed?: bigint | undefined
  actualGasCost?: bigint | undefined
  preVerificationGas?: bigint | undefined
  verificationGasLimit?: bigint | undefined
  callGasLimit?: bigint | undefined
  signatureBytes?: number | undefined
  validationEstimateGas?: bigint | undefined
}
type Sender = {
  key: string
  label: string
  account?: Account
  verificationGasLimit: bigint
}

const [pathArg, ...flags] = process.argv.slice(2)
if (pathArg !== "direct" && pathArg !== "alto")
  throw new Error("Usage: erc20 <direct|alto> [--send] [--max-spend 0.02] [--senders eoa,ecdsa,hybrid,pq] [--predeposit]")
const path: Path = pathArg
const option = (name: string) => {
  const at = flags.indexOf(name)
  return at < 0 ? undefined : flags[at + 1]
}
const send = flags.includes("--send")
const predeposit = flags.includes("--predeposit")
const maxSpend = parseEther(option("--max-spend") ?? "0.02")
const selected = (option("--senders") ?? "eoa,ecdsa,hybrid,pq").split(",")

const unit = parseEther("1")
const accountIndex = { ecdsa: 10n, hybrid: 4n, pq: 1n }
const minimumFunding = parseEther("0.005")
const predeposited = parseEther("0.001")
const mask64 = (1n << 64n) - 1n

const deploymentFile = resolve(sdkDir, "deployments/sepolia.json")
const addresses = JSON.parse(readFileSync(deploymentFile, "utf8"))
const deployment: HybridKernelDeployment = {
  entryPoint: { ...kernelEntryPoint, address: addresses.entryPoint },
  factory: addresses.kernelFactory,
  implementation: addresses.kernelImplementation,
  rootValidator: addresses.weightedValidator,
  staker: null
}
const entryPoint = deployment.entryPoint.address
let token = addresses.gasToken as Address | undefined

const record = createRecorder(resolve(outDir, `results-erc20-${path}.jsonl`), { truncate: false })

const transport = http(env("SEPOLIA_RPC_URL"))
const publicClient = createPublicClient({ chain: sepolia, transport })
const deployer = privateKeyToAccount(env("DEPLOYER_PRIVATE_KEY") as Hex)
const wallet = createWalletClient({ account: deployer, chain: sepolia, transport })
const ecdsaOwner = mnemonicToAccount(env("DEPLOYER_MNEMONIC"), { addressIndex: 3 })
const lean = toLeanSphincsKey({
  seed: keccak256(concat([env("DEPLOYER_PRIVATE_KEY") as Hex, toHex("pq-accounts sepolia leanSPHINCS")])),
  signer: await loadLeanSphincsSigner()
})
const derive = (label: string) => keccak256(toHex(`pq-accounts sepolia erc20 ${label}`))
const addressOf = (label: string) => privateKeyToAddress(derive(label))

const hybridAt = (index: bigint) =>
  toHybridKernelAccount({ client: publicClient, deployment, ecdsa: ecdsaOwner, index, leanSphincs: lean })
const pqHybrid = await hybridAt(accountIndex.pq)
const senders: Sender[] = [
  { key: "eoa", label: "EOA", verificationGasLimit: 0n },
  {
    key: "ecdsa",
    label: "Kernel ECDSA",
    verificationGasLimit: 500_000n,
    account: await toEcdsaKernelAccount({ client: publicClient, deployment, ecdsa: ecdsaOwner, index: accountIndex.ecdsa })
  },
  { key: "hybrid", label: "Kernel hybrid", verificationGasLimit: 1_000_000n, account: await hybridAt(accountIndex.hybrid) },
  {
    key: "pq",
    label: "Kernel PQ-only",
    verificationGasLimit: 1_000_000n,
    account: await toHybridKernelAccount({
      client: publicClient,
      deployment,
      ecdsa: ecdsaOwner.address,
      index: accountIndex.pq,
      leanSphincs: lean,
      owner: "leanSphincs"
    })
  }
].filter((sender) => selected.includes(sender.key))

const fees = await publicClient.estimateFeesPerGas()
const { maxFeePerGas, maxPriorityFeePerGas } = fees

// ---------- calls ----------

const tokenCall = (functionName: "mint" | "transfer" | "burn", args: readonly unknown[]): Call => ({
  to: token ?? "0x0000000000000000000000000000000000000000",
  data: encodeFunctionData({ abi: gasTokenAbi, functionName, args } as never)
})
const mint = (to: Address, amount = 1000n * unit) => tokenCall("mint", [to, amount])
const transfer = (to: Address) => tokenCall("transfer", [to, unit])
const burn = (amount = unit) => tokenCall("burn", [amount])

const balanceOf = async (account: Address) =>
  token === undefined
    ? 0n
    : publicClient.readContract({ abi: gasTokenAbi, address: token, functionName: "balanceOf", args: [account] })

// ---------- validation gas ----------

const validateUserOpAbi = [
  {
    type: "function",
    name: "validateUserOp",
    stateMutability: "payable",
    inputs: [
      {
        name: "userOp",
        type: "tuple",
        components: [
          { name: "sender", type: "address" },
          { name: "nonce", type: "uint256" },
          { name: "initCode", type: "bytes" },
          { name: "callData", type: "bytes" },
          { name: "accountGasLimits", type: "bytes32" },
          { name: "preVerificationGas", type: "uint256" },
          { name: "gasFees", type: "bytes32" },
          { name: "paymasterAndData", type: "bytes" },
          { name: "signature", type: "bytes" }
        ]
      },
      { name: "userOpHash", type: "bytes32" },
      { name: "missingAccountFunds", type: "uint256" }
    ],
    outputs: [{ name: "validationData", type: "uint256" }]
  }
] as const

/** eth_estimateGas of validateUserOp called by the EntryPoint; omitted (undefined) when the node refuses it. */
const estimateValidation = async (operation: UserOperation<"0.9">) =>
  publicClient
    .estimateGas({
      account: entryPoint,
      to: operation.sender,
      data: encodeFunctionData({
        abi: validateUserOpAbi,
        functionName: "validateUserOp",
        args: [
          toPackedUserOperation(operation),
          getUserOperationHash({ chainId: sepolia.id, entryPointAddress: entryPoint, entryPointVersion: "0.9", userOperation: operation }),
          0n
        ]
      })
    })
    .catch(() => undefined)

// ---------- submission ----------

const userOperationEvent = (logs: Parameters<typeof parseEventLogs>[0]["logs"]) =>
  parseEventLogs({ abi: entryPoint09Abi, eventName: "UserOperationEvent", logs })[0]?.args

/** Calldata-priced PreVerificationGas for a single-UserOp bundle: the larger of standard pricing plus bundle overhead and the EIP-7976 floor (16 gas per token). */
const preVerificationGasFor = async (account: Account, operation: UserOperation<"0.9">) => {
  const data = encodeFunctionData({
    abi: entryPoint09Abi,
    functionName: "handleOps",
    args: [[toPackedUserOperation({ ...operation, signature: await account.getStubSignature() })], deployer.address]
  })
  const bytes = hexToBytes(data)
  const zero = bytes.filter((byte) => byte === 0).length
  const tokens = BigInt(zero + 4 * (bytes.length - zero))
  const standard = 4n * tokens + 39_300n
  const floor = 16n * tokens + 21_000n
  return (standard > floor ? standard : floor) + 1_000n
}

const sendDirect = async (sender: Sender, account: Account, calls: readonly Call[]): Promise<Outcome> => {
  const callData = await account.encodeCalls([...calls])
  const callEstimate = await publicClient.estimateGas({ account: entryPoint, to: account.address, data: callData })
  const draft = {
    sender: account.address,
    nonce: await account.getNonce(),
    callData,
    callGasLimit: (callEstimate * 12n) / 10n,
    verificationGasLimit: sender.verificationGasLimit,
    preVerificationGas: 0n,
    maxFeePerGas,
    maxPriorityFeePerGas,
    signature: "0x"
  } as UserOperation<"0.9">
  const unsigned = { ...draft, preVerificationGas: await preVerificationGasFor(account, draft) }
  const operation = { ...unsigned, signature: await account.signUserOperation(unsigned) } as UserOperation<"0.9">
  const validationEstimateGas = await estimateValidation(operation)
  const args = [[toPackedUserOperation(operation)], deployer.address] as const
  const gas = await publicClient.estimateContractGas({
    account: deployer,
    address: entryPoint,
    abi: entryPoint09Abi,
    functionName: "handleOps",
    args
  })
  const txHash = await wallet.writeContract({
    address: entryPoint,
    abi: entryPoint09Abi,
    functionName: "handleOps",
    args,
    gas: (gas * 13n) / 10n
  })
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash })
  const event = userOperationEvent(receipt.logs)
  return {
    txHash,
    txGasUsed: receipt.gasUsed,
    effectiveGasPrice: receipt.effectiveGasPrice,
    userOpHash: event?.userOpHash,
    success: receipt.status === "success" && event?.success === true,
    actualGasUsed: event?.actualGasUsed,
    actualGasCost: event?.actualGasCost,
    preVerificationGas: operation.preVerificationGas,
    verificationGasLimit: operation.verificationGasLimit,
    callGasLimit: operation.callGasLimit,
    signatureBytes: size(operation.signature),
    validationEstimateGas
  }
}

let bundlerClient: ReturnType<typeof createBundlerClient> | undefined
const sendAlto = async (account: Account, calls: readonly Call[]): Promise<Outcome> => {
  if (bundlerClient === undefined) throw new Error("Alto is not running.")
  const { event, hash, receipt, userOperation } = await sendThroughBundler({
    account,
    bundler: bundlerClient,
    calls,
    client: publicClient,
    entryPoint,
    fees: { maxFeePerGas, maxPriorityFeePerGas }
  })
  return {
    txHash: receipt.transactionHash,
    txGasUsed: receipt.gasUsed,
    effectiveGasPrice: receipt.effectiveGasPrice,
    userOpHash: hash,
    success: receipt.status === "success" && event.success,
    actualGasUsed: event.actualGasUsed,
    actualGasCost: event.actualGasCost,
    preVerificationGas: userOperation.preVerificationGas,
    verificationGasLimit: userOperation.verificationGasLimit,
    callGasLimit: userOperation.callGasLimit,
    signatureBytes: size(userOperation.signature),
    validationEstimateGas: await estimateValidation(userOperation)
  }
}

const sendEoa = async (calls: readonly Call[]): Promise<Outcome> => {
  const [call] = calls
  if (call === undefined || calls.length !== 1) throw new Error("The EOA submits one call.")
  const txHash = await wallet.sendTransaction({ to: call.to, data: call.data ?? "0x", ...(call.value === undefined ? {} : { value: call.value }) })
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash })
  return { txHash, txGasUsed: receipt.gasUsed, effectiveGasPrice: receipt.effectiveGasPrice, success: receipt.status === "success" }
}

const submit = (sender: Sender, calls: readonly Call[]) =>
  sender.account === undefined
    ? sendEoa(calls)
    : path === "direct"
      ? sendDirect(sender, sender.account, calls)
      : sendAlto(sender.account, calls)

const log = (kind: "measured" | "setup", sender: string, operation: string, outcome: Outcome) => {
  record({
    kind, sender, operation, path, outcome: outcome.success ? "success" : "failed", ...outcome,
    txCostWei: outcome.txGasUsed * outcome.effectiveGasPrice
  })
  if (!outcome.success) throw new Error(`${sender} ${operation}: reverted (${outcome.txHash})`)
}

const deployerTx = async (sender: string, operation: string, tx: { to: Address; data?: Hex; value?: bigint }) => {
  const txHash = await wallet.sendTransaction({ to: tx.to, data: tx.data ?? "0x", ...(tx.value === undefined ? {} : { value: tx.value }) })
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash })
  log("setup", sender, operation, {
    txHash, txGasUsed: receipt.gasUsed, effectiveGasPrice: receipt.effectiveGasPrice, success: receipt.status === "success"
  })
}

// ---------- plan ----------

type Local = { sender: string; operation: string; txGasUsed: string; actualGasUsed?: string }
const local = JSON.parse(readFileSync(resolve(sdkDir, ".cache/e2e/erc20-gas-default.json"), "utf8")) as Local[]
const localGas = (label: string) =>
  local
    .filter((row) => row.sender === label)
    .reduce((sum, row) => sum + BigInt(label === "EOA" ? row.txGasUsed : (row.actualGasUsed ?? row.txGasUsed)), 0n)

const prefund = (sender: Sender) => (700_000n + sender.verificationGasLimit + 400_000n) * maxFeePerGas
const fundingTarget = (sender: Sender) => (3n * prefund(sender) > minimumFunding ? 3n * prefund(sender) : minimumFunding)

type Line = { item: string; wei: bigint }
const plan = async () => {
  const lines: Line[] = []
  const add = (item: string, wei: bigint) => lines.push({ item, wei })
  const gasWei = (gas: bigint) => gas * maxFeePerGas
  if (token === undefined)
    add("deploy GasToken", gasWei(await publicClient.estimateGas({ account: deployer, data: gasTokenBytecode })))
  for (const sender of senders) {
    add(`${sender.label}: holder mint + reset (deployer tx, 2x 60k gas)`, gasWei(120_000n))
    add(`${sender.label}: operations (local gas x2${path === "direct" ? ", deployer pays handleOps" : ", Alto executor pays"})`, gasWei(2n * localGas(sender.label)))
    if (sender.account === undefined) continue
    const code = await publicClient.getCode({ address: sender.account.address })
    const balance = await publicClient.getBalance({ address: sender.account.address })
    console.info(`${sender.label}: ${sender.account.address} code=${code === undefined ? "none" : "present"} balance=${formatEther(balance)} ETH`)
    if (code === undefined) {
      const { factory, factoryData } = (sender.key === "pq" ? pqHybrid : sender.account).kernelFactoryCall
      add(`${sender.label}: create account (KernelFactory.deploy)`, gasWei(await publicClient.estimateGas({ account: deployer, to: factory, data: factoryData })))
    }
    if (balance < 3n * prefund(sender)) add(`${sender.label}: fund to ${formatEther(fundingTarget(sender))} ETH`, fundingTarget(sender) - balance)
    if (predeposit) add(`${sender.label}: EntryPoint deposit`, predeposited)
  }
  const total = lines.reduce((sum, line) => sum + line.wei, 0n)
  console.info(`gas price: maxFeePerGas ${maxFeePerGas} wei, priority ${maxPriorityFeePerGas} wei`)
  for (const { item, wei } of lines) console.info(`  ${formatEther(wei).padStart(24)} ETH  ${item}`)
  const balance = await publicClient.getBalance({ address: deployer.address })
  console.info(`estimated spend ${formatEther(total)} ETH (cap ${formatEther(maxSpend)}); deployer balance ${formatEther(balance)} ETH`)
  if (total > maxSpend) throw new Error("Estimated spend exceeds --max-spend.")
  if (total > balance) throw new Error("The deployer cannot cover the estimated spend.")
}

// ---------- execution ----------

const ensureToken = async () => {
  if (token !== undefined && (await publicClient.getCode({ address: token }))) return
  const txHash = await wallet.deployContract({ abi: gasTokenAbi, bytecode: gasTokenBytecode })
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash })
  if (receipt.contractAddress == null) throw new Error("GasToken deployment produced no address.")
  token = receipt.contractAddress
  log("setup", "setup", "deploy GasToken", {
    txHash, txGasUsed: receipt.gasUsed, effectiveGasPrice: receipt.effectiveGasPrice, success: receipt.status === "success"
  })
  writeFileSync(deploymentFile, `${JSON.stringify({ ...addresses, gasToken: token }, null, 2)}\n`)
}

const hasPassedFirstOperation = async (account: Account) => ((await account.getNonce()) & mask64) > 0n

const prepareAccount = async (sender: Sender, account: Account) => {
  const setup = `${sender.label} (setup)`
  if (!(await publicClient.getCode({ address: account.address }))) {
    const { factory, factoryData } = (sender.key === "pq" ? pqHybrid : account).kernelFactoryCall
    await deployerTx(setup, "create account (KernelFactory.deploy)", { to: factory, data: factoryData })
    if (!(await publicClient.getCode({ address: account.address })))
      throw new Error(`KernelFactory.deploy did not create the predicted ${account.address}`)
  }
  const balance = await publicClient.getBalance({ address: account.address })
  if (balance < 3n * prefund(sender))
    await deployerTx(setup, `fund ${formatEther(fundingTarget(sender) - balance)} ETH`, { to: account.address, value: fundingTarget(sender) - balance })
  if (predeposit && (await publicClient.readContract({ address: entryPoint, abi: entryPoint09Abi, functionName: "balanceOf", args: [account.address] })) === 0n)
    await deployerTx(setup, "EntryPoint depositTo", {
      to: entryPoint,
      data: encodeFunctionData({ abi: entryPoint09Abi, functionName: "depositTo", args: [account.address] }),
      value: predeposited
    })
  if (await hasPassedFirstOperation(account)) return
  if (sender.key === "pq")
    log("setup", setup, "offboard ECDSA", await submit({ ...sender, account: pqHybrid }, getReplaceOwnerCalls({
      from: pqHybrid.hybridOwnerId, to: pqHybrid.leanSphincsOwnerId, validator: pqHybrid.rootValidator
    })))
  else
    log("setup", setup, "deploy + ETH transfer (warm-up)", await submit(sender, [
      { to: addressOf(`${sender.label} warm-up`), data: "0x", value: 1n }
    ]))
}

const freshRecipient = async (label: string) => {
  for (let n = 0; ; n++) {
    const candidate = addressOf(`${label} fresh ${n}`)
    if ((await balanceOf(candidate)) === 0n) return candidate
  }
}

const runSender = async (sender: Sender) => {
  const self = sender.account?.address ?? deployer.address
  if (sender.account !== undefined) await prepareAccount(sender, sender.account)
  const held = await balanceOf(self)
  if (held > 0n) log("setup", `${sender.label} (setup)`, "reset: burn balance", await submit(sender, [burn(held)]))
  const holder = addressOf(`${sender.label} holder`)
  if ((await balanceOf(holder)) === 0n)
    await deployerTx("setup", `mint 1 token to ${sender.label} holder`, { to: token as Address, data: mint(holder, unit).data ?? "0x" })
  const fresh = await freshRecipient(sender.label)
  const operations: [string, Call[]][] = [
    ["mint (new holder)", [mint(self)]],
    ["mint (existing holder)", [mint(self)]],
    ["transfer (holding recipient)", [transfer(holder)]],
    ["transfer (new recipient)", [transfer(fresh)]],
    ["burn", [burn()]],
    ...(sender.account === undefined ? [] : [["batch mint+transfer+burn", [mint(self), transfer(holder), burn()]] as [string, Call[]]])
  ]
  for (const [operation, calls] of operations) log("measured", sender.label, operation, await submit(sender, calls))
}

console.info(`path ${path}; ${send ? "SEND" : "plan only (add --send to execute)"}; entryPoint ${entryPoint}`)
await plan()
if (!send) process.exit(0)

const stopAlto =
  path === "alto"
    ? await startAlto({ entryPoint, label: "erc20", safeMode: false })
    : () => {}
if (path === "alto")
  bundlerClient = createBundlerClient({ client: publicClient, transport: http("http://127.0.0.1:4337") })

try {
  await ensureToken()
  for (const sender of senders) await runSender(sender)
} catch (error) {
  console.error(errorText(error))
  process.exitCode = 1
} finally {
  stopAlto()
  console.info(`Wrote ${writeReport(path)}`)
}
