import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  type Address,
  createWalletClient,
  encodeFunctionData,
  type Hex,
  http,
  keccak256,
  parseEther,
  toHex
} from "viem"
import type { SmartAccount } from "viem/account-abstraction"
import { privateKeyToAccount, privateKeyToAddress } from "viem/accounts"
import { anvil } from "viem/chains"
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest"
import {
  getReplaceOwnerCalls,
  loadLeanSphincsSigner,
  toEcdsaKernelAccount,
  toHybridKernelAccount,
  toLeanSphincsKey
} from "../../src"
import { type Call, type GasRow, measureUserOperation, toMarkdownTable } from "./gas-measure"
import { anvilKeys, publicClient, rpcPort } from "./stack"
import { gasTokenAbi, gasTokenBytecode } from "./token/gas-token"

const funder = privateKeyToAccount(anvilKeys.funder)
const wallet = createWalletClient({ account: funder, chain: anvil, transport: http(`http://127.0.0.1:${rpcPort}`) })
const unit = parseEther("1")
const derive = (label: string) => keccak256(toHex(`pq-accounts erc20-gas ${label}`))

let token: Address
const rows: GasRow[] = []

const mint = (to: Address, amount = 1000n * unit): Call => ({
  to: token,
  data: encodeFunctionData({ abi: gasTokenAbi, functionName: "mint", args: [to, amount] })
})
const transfer = (to: Address): Call => ({
  to: token,
  data: encodeFunctionData({ abi: gasTokenAbi, functionName: "transfer", args: [to, unit] })
})
const burn = (): Call => ({
  to: token,
  data: encodeFunctionData({ abi: gasTokenAbi, functionName: "burn", args: [unit] })
})

const balanceOf = (account: Address) =>
  publicClient.readContract({ abi: gasTokenAbi, address: token, functionName: "balanceOf", args: [account] })

const fund = async (to: Address, value = parseEther("5")) =>
  publicClient.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to, value }) })

/** A recipient that already holds tokens, and one that never has. */
const prepareRecipients = async (sender: string) => {
  const holder = privateKeyToAddress(derive(`${sender} holder`))
  const fresh = privateKeyToAddress(derive(`${sender} fresh`))
  await publicClient.waitForTransactionReceipt({
    hash: await wallet.writeContract({ abi: gasTokenAbi, address: token, functionName: "mint", args: [holder, unit] })
  })
  expect(await balanceOf(fresh)).toBe(0n)
  return { fresh, holder }
}

type Submit = (operation: string, calls: readonly Call[]) => Promise<GasRow>

const runOperations = async ({
  batch,
  self,
  sender,
  submit
}: {
  batch: boolean
  self: Address
  sender: string
  submit: Submit
}) => {
  const { fresh, holder } = await prepareRecipients(sender)
  const record = async (operation: string, calls: readonly Call[]) => {
    const row = await submit(operation, calls)
    rows.push(row)
    console.info(`[gas] ${sender} | ${operation}: tx=${row.txGasUsed} actual=${row.actualGasUsed ?? "-"}`)
  }
  await record("mint (new holder)", [mint(self)])
  await record("mint (existing holder)", [mint(self)])
  await record("transfer (holding recipient)", [transfer(holder)])
  await record("transfer (new recipient)", [transfer(fresh)])
  await record("burn", [burn()])
  if (batch) await record("batch mint+transfer+burn", [mint(self), transfer(holder), burn()])
  expect(await balanceOf(fresh)).toBe(unit)
}

const runSmartAccount = async ({ account, sender }: { account: SmartAccount; sender: string }) => {
  await fund(account.address)
  const warmup = await measureUserOperation({
    account,
    calls: [{ to: privateKeyToAddress(derive(`${sender} warm-up`)), data: "0x", value: 1n }],
    operation: "deploy + ETH transfer (warm-up)",
    sender
  })
  rows.push({ ...warmup, sender: `${sender} (setup)` })
  await runOperations({
    batch: true,
    self: account.address,
    sender,
    submit: (operation, calls) => measureUserOperation({ account, calls, operation, sender })
  })
}

beforeAll(async () => {
  const receipt = await publicClient.waitForTransactionReceipt({
    hash: await wallet.deployContract({ abi: gasTokenAbi, bytecode: gasTokenBytecode })
  })
  if (receipt.contractAddress == null) throw new Error("Token deployment produced no address.")
  token = receipt.contractAddress
  await publicClient.waitForTransactionReceipt({
    hash: await wallet.writeContract({ abi: gasTokenAbi, address: token, functionName: "mint", args: [funder.address, 1_000_000n * unit] })
  })
})

afterAll(() => {
  if (rows.length === 0) return
  const measured = rows.filter((row) => !row.sender.endsWith("(setup)"))
  const operations = [...new Set(measured.map((row) => row.operation))]
  const senders = ["EOA", "Kernel ECDSA", "Kernel hybrid", "Kernel PQ-only"]
  const at = (sender: string, operation: string) => measured.find((row) => row.sender === sender && row.operation === operation)
  const gas = (sender: string, operation: string) => {
    const row = at(sender, operation)
    return sender === "EOA" ? row?.txGasUsed : row?.actualGasUsed
  }
  const delta = (a: bigint | undefined, b: bigint | undefined) => (a === undefined || b === undefined ? undefined : a - b)
  const summary = toMarkdownTable(
    ["operation", "sender", "EOA tx gas / UserOp actualGasUsed", "vs ECDSA Kernel", "vs EOA"],
    operations.flatMap((operation) =>
      senders.flatMap((sender) => {
        const value = gas(sender, operation)
        return value === undefined
          ? []
          : [[operation, sender, value, sender === "EOA" ? undefined : delta(value, gas("Kernel ECDSA", operation)), sender === "EOA" ? undefined : delta(value, gas("EOA", operation))]]
      })
    )
  )
  const detail = toMarkdownTable(
    [
      "sender", "operation", "bundle tx gasUsed", "actualGasUsed", "actualGasCost (wei)", "preVerificationGas",
      "verificationGasLimit", "callGasLimit", "signature bytes", "validateUserOp gas", "execution gas"
    ],
    rows.map((row) => [
      row.sender, row.operation, row.txGasUsed, row.actualGasUsed, row.actualGasCost, row.preVerificationGas,
      row.verificationGasLimit, row.callGasLimit, row.signatureBytes, row.validationGas, row.executionGas
    ])
  )
  const suffix = process.env.E2E_EIP7623 === "1" ? "eip7623" : "default"
  const dir = inject("logDir")
  writeFileSync(resolve(dir, `erc20-gas-${suffix}.md`), `${summary}\n\n${detail}\n`)
  writeFileSync(
    resolve(dir, `erc20-gas-${suffix}.json`),
    JSON.stringify(rows, (_key, value) => (typeof value === "bigint" ? value.toString() : value), 2)
  )
  console.info(`\n${summary}\n\n${detail}`)
})

describe("ERC-20 mint, transfer and burn gas by sender type", () => {
  test("EOA baseline", async () => {
    const eoa = privateKeyToAccount(derive("eoa"))
    await fund(eoa.address)
    const eoaWallet = createWalletClient({ account: eoa, chain: anvil, transport: http(`http://127.0.0.1:${rpcPort}`) })
    await runOperations({
      batch: false,
      self: eoa.address,
      sender: "EOA",
      submit: async (operation, [call]) => {
        if (call === undefined) throw new Error("EOA submits one call.")
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: await eoaWallet.sendTransaction({ to: call.to, data: call.data })
        })
        expect(receipt.status).toBe("success")
        return { sender: "EOA", operation, txGasUsed: receipt.gasUsed }
      }
    })
  })

  test("Kernel v4 with a plain ECDSA owner", async () => {
    const account = await toEcdsaKernelAccount({ client: publicClient, ecdsa: privateKeyToAccount(derive("ecdsa kernel owner")) })
    await runSmartAccount({ account, sender: "Kernel ECDSA" })
  })

  test("Kernel v4 with the hybrid ECDSA + leanSPHINCS owner", async () => {
    const lean = toLeanSphincsKey({ seed: derive("leanSPHINCS seed"), signer: await loadLeanSphincsSigner() })
    const ecdsa = privateKeyToAccount(derive("hybrid ecdsa owner"))
    const hybrid = await toHybridKernelAccount({ client: publicClient, ecdsa, leanSphincs: lean })
    await runSmartAccount({ account: hybrid, sender: "Kernel hybrid" })
  })

  test("a separate account created as hybrid, offboarded to PQ-only", async () => {
    const lean = toLeanSphincsKey({ seed: derive("leanSPHINCS seed"), signer: await loadLeanSphincsSigner() })
    const ecdsa = privateKeyToAccount(derive("hybrid ecdsa owner"))
    const hybrid = await toHybridKernelAccount({ client: publicClient, ecdsa, index: 1n, leanSphincs: lean })
    await fund(hybrid.address)
    rows.push(
      await measureUserOperation({
        account: hybrid,
        calls: [{ to: privateKeyToAddress(derive("pq-only warm-up")), data: "0x", value: 1n }],
        operation: "deploy + ETH transfer (warm-up)",
        sender: "Kernel PQ-only (setup)"
      }),
      await measureUserOperation({
        account: hybrid,
        calls: getReplaceOwnerCalls({ from: hybrid.hybridOwnerId, to: hybrid.leanSphincsOwnerId, validator: hybrid.rootValidator }),
        operation: "offboard ECDSA",
        sender: "Kernel PQ-only (setup)"
      })
    )
    const pqOnly = await toHybridKernelAccount({ client: publicClient, ecdsa: ecdsa.address, index: 1n, leanSphincs: lean, owner: "leanSphincs" })
    expect(pqOnly.address).toBe(hybrid.address)
    await runOperations({
      batch: true,
      self: pqOnly.address,
      sender: "Kernel PQ-only",
      submit: (operation, calls) => measureUserOperation({ account: pqOnly, calls, operation, sender: "Kernel PQ-only" })
    })
  })
})
