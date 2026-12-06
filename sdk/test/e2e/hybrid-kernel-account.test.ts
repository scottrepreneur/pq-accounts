import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  type Address,
  createWalletClient,
  type Hex,
  http,
  isAddressEqual,
  keccak256,
  type LocalAccount,
  parseEther,
  parseEventLogs,
  size,
  toHex
} from "viem"
import {
  entryPoint09Abi,
  type SmartAccount,
  toPackedUserOperation,
  type UserOperation
} from "viem/account-abstraction"
import { privateKeyToAccount } from "viem/accounts"
import { anvil } from "viem/chains"
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest"
import {
  getReplaceOwnerCalls,
  type LeanSphincsKey,
  loadLeanSphincsSigner,
  toHybridKernelAccount,
  toLeanSphincsKey
} from "../../src"
import { anvilKeys, bundlerClient, entryPointAddress, publicClient, rpcPort } from "./stack"

const ecdsaOwner = privateKeyToAccount(keccak256(toHex("pq-accounts ecdsa owner")))
const attacker = privateKeyToAccount(keccak256(toHex("pq-accounts attacker")))
const funder = privateKeyToAccount(anvilKeys.funder)
const recipient: Address = "0x000000000000000000000000000000000000bEEF"
const transfer = [{ to: recipient, value: parseEther("0.01") }]

type GasRow = {
  label: string
  actualGasUsed: bigint
  signatureBytes: number
  verificationGasLimit: bigint
  callGasLimit: bigint
  preVerificationGas: bigint
}
const gasRows: GasRow[] = []

let lean: LeanSphincsKey
let hybrid: Awaited<ReturnType<typeof toHybridKernelAccount>>

const send = async (label: string, account: SmartAccount, calls: readonly { to: Address; value?: bigint; data?: Hex }[]) => {
  const hash = await bundlerClient.sendUserOperation({ account, calls })
  const receipt = await bundlerClient.waitForUserOperationReceipt({ hash })
  const { userOperation } = await bundlerClient.getUserOperation({ hash })
  const row = {
    label,
    actualGasUsed: receipt.actualGasUsed,
    signatureBytes: size(userOperation.signature),
    verificationGasLimit: userOperation.verificationGasLimit,
    callGasLimit: userOperation.callGasLimit,
    preVerificationGas: userOperation.preVerificationGas
  }
  gasRows.push(row)
  console.info(`[gas] ${label}: actualGasUsed=${row.actualGasUsed} signature=${row.signatureBytes}B`)
  return receipt
}

/** Signed by `account`, refused by EntryPoint (AA24) and by the bundler. */
const expectRejected = async (account: SmartAccount, calls: readonly { to: Address; value?: bigint }[]) => {
  const { account: _, ...userOperation } = (await bundlerClient.prepareUserOperation({ account, calls })) as UserOperation<"0.9"> & { account: SmartAccount }
  const signature = await account.signUserOperation(userOperation)

  const onChain = await publicClient
    .simulateContract({
      account: funder,
      address: entryPointAddress,
      abi: entryPoint09Abi,
      functionName: "handleOps",
      args: [[toPackedUserOperation({ ...userOperation, signature })], funder.address]
    })
    .then(() => undefined, (error: Error) => error)
  expect(onChain?.message).toContain("AA24 signature error")

  const bundler = await bundlerClient
    .sendUserOperation({ ...userOperation, entryPointAddress, signature })
    .then(() => undefined, (error: Error) => error)
  expect(bundler).toBeInstanceOf(Error)
  console.info(`[rejected] bundler: ${bundler?.message.split("\n").find((line) => /AA2|signature/i.test(line))}`)
  return bundler
}

beforeAll(async () => {
  lean = toLeanSphincsKey({
    seed: keccak256(toHex("pq-accounts leanSPHINCS seed")),
    signer: await loadLeanSphincsSigner()
  })
  hybrid = await toHybridKernelAccount({ client: publicClient, ecdsa: ecdsaOwner, leanSphincs: lean })
  const wallet = createWalletClient({ account: funder, chain: anvil, transport: http(`http://127.0.0.1:${rpcPort}`) })
  await publicClient.waitForTransactionReceipt({
    hash: await wallet.sendTransaction({ to: hybrid.address, value: parseEther("1") })
  })
})

afterAll(() => {
  if (gasRows.length === 0) return
  console.table(gasRows.map((row) => ({ ...row, actualGasUsed: Number(row.actualGasUsed) })))
  writeFileSync(
    resolve(inject("logDir"), "gas.json"),
    JSON.stringify(gasRows, (_key, value) => (typeof value === "bigint" ? value.toString() : value), 2)
  )
})

describe("hybrid ECDSA + leanSPHINCS Kernel v4 account", () => {
  test("first UserOp deploys the counterfactual account and sends ETH", async () => {
    expect(await publicClient.getCode({ address: hybrid.address })).toBeUndefined()
    const before = await publicClient.getBalance({ address: recipient })

    const receipt = await send("deploy + transfer (hybrid)", hybrid, transfer)

    expect(receipt.success).toBe(true)
    const [deployed] = parseEventLogs({ abi: entryPoint09Abi, eventName: "AccountDeployed", logs: receipt.receipt.logs })
    expect(deployed && isAddressEqual(deployed.args.sender, hybrid.address)).toBe(true)
    expect(await publicClient.getCode({ address: hybrid.address })).toBeDefined()
    expect(await publicClient.getBalance({ address: recipient })).toBe(before + parseEther("0.01"))
  })

  test("second UserOp on the deployed account", async () => {
    const before = await publicClient.getBalance({ address: recipient })
    const receipt = await send("transfer (hybrid)", hybrid, transfer)
    expect(receipt.success).toBe(true)
    expect(await publicClient.getBalance({ address: recipient })).toBe(before + parseEther("0.01"))
  })

  test("tampered leanSPHINCS signature is rejected", async () => {
    const tampered: LeanSphincsKey = {
      publicKey: lean.publicKey,
      sign: (message) => {
        const signature = lean.sign(message)
        const at = 2 + 2 * 100
        return `${signature.slice(0, at)}${(Number.parseInt(signature.slice(at, at + 2), 16) ^ 1).toString(16).padStart(2, "0")}${signature.slice(at + 2)}` as Hex
      }
    }
    await expectRejected(await toHybridKernelAccount({ client: publicClient, ecdsa: ecdsaOwner, leanSphincs: tampered }), transfer)
  })

  test("wrong ECDSA key is rejected", async () => {
    const impostor: LocalAccount = { ...attacker, address: ecdsaOwner.address }
    await expectRejected(await toHybridKernelAccount({ client: publicClient, ecdsa: impostor, leanSphincs: lean }), transfer)
  })

  test("offboarding ECDSA leaves the leanSPHINCS key as the only owner", async () => {
    const receipt = await send(
      "offboard ECDSA (hybrid)",
      hybrid,
      getReplaceOwnerCalls({ from: hybrid.hybridOwnerId, to: hybrid.leanSphincsOwnerId, validator: hybrid.rootValidator })
    )
    expect(receipt.success).toBe(true)

    const pqOnly = await toHybridKernelAccount({
      client: publicClient,
      ecdsa: ecdsaOwner.address,
      leanSphincs: lean,
      owner: "leanSphincs"
    })
    expect(pqOnly.address).toBe(hybrid.address)
    const before = await publicClient.getBalance({ address: recipient })
    expect((await send("transfer (PQ-only)", pqOnly, transfer)).success).toBe(true)
    expect(await publicClient.getBalance({ address: recipient })).toBe(before + parseEther("0.01"))

    await expectRejected(hybrid, transfer)
  })
})
