/**
 * Renders the Sepolia ERC-20 results as a markdown table beside the local
 * (pre-Glamsterdam) benchmark. Needs no secrets: `tsx scripts/sepolia-erc20-report.ts <direct|alto>`.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { toMarkdownTable } from "../test/e2e/gas-measure"
import { outDir, sdkDir } from "./sepolia-lib"

export type ResultRow = {
  kind: "measured" | "setup"
  sender: string
  operation: string
  path: string
  outcome: string
  txHash?: string
  userOpHash?: string
  txGasUsed?: string
  effectiveGasPrice?: string
  txCostWei?: string
  actualGasUsed?: string
  actualGasCost?: string
  preVerificationGas?: string
  verificationGasLimit?: string
  callGasLimit?: string
  signatureBytes?: number
  validationEstimateGas?: string
}

type LocalRow = { sender: string; operation: string; txGasUsed: string; actualGasUsed?: string }

const senders = ["EOA", "Kernel ECDSA", "Kernel hybrid", "Kernel PQ-only"]
const big = (value: string | undefined) => (value === undefined ? undefined : BigInt(value))
const short = (hash: string | undefined) => (hash === undefined ? undefined : `${hash.slice(0, 10)}…${hash.slice(-6)}`)

const percent = (delta: bigint | undefined, base: bigint | undefined) =>
  delta === undefined || base === undefined || base === 0n ? undefined : `${((Number(delta) * 100) / Number(base)).toFixed(1)}%`

const loadRows = (path: string) => {
  const file = resolve(outDir, `results-erc20-${path}.jsonl`)
  return existsSync(file)
    ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as ResultRow)
    : []
}

const loadLocal = () => {
  const file = resolve(sdkDir, ".cache/e2e/erc20-gas-default.json")
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as LocalRow[]) : []
}

const comparable = (sender: string, row: { txGasUsed?: string | undefined; actualGasUsed?: string | undefined } | undefined) =>
  big(sender === "EOA" ? row?.txGasUsed : row?.actualGasUsed)

export const renderReport = (path: string) => {
  const rows = loadRows(path).filter((row) => row.outcome === "success")
  const latest = new Map<string, ResultRow>()
  for (const row of rows.filter((r) => r.kind === "measured")) latest.set(`${row.sender}|${row.operation}`, row)
  const measured = [...latest.values()]
  const local = loadLocal()
  const localAt = (sender: string, operation: string) =>
    comparable(sender, local.find((row) => row.sender === sender && row.operation === operation))
  const operations = [...new Set(measured.map((row) => row.operation))]

  const summary = toMarkdownTable(
    ["operation", "sender", "Sepolia (Glamsterdam)", "local (pre-Glamsterdam)", "delta", "delta %", "vs Sepolia ECDSA Kernel", "vs Sepolia EOA"],
    operations.flatMap((operation) =>
      senders.flatMap((sender) => {
        const row = latest.get(`${sender}|${operation}`)
        const value = comparable(sender, row)
        if (value === undefined) return []
        const before = localAt(sender, operation)
        const delta = before === undefined ? undefined : value - before
        const ecdsa = comparable("Kernel ECDSA", latest.get(`Kernel ECDSA|${operation}`))
        const eoa = comparable("EOA", latest.get(`EOA|${operation}`))
        return [[
          operation, sender, value, before, delta, percent(delta, before),
          sender === "EOA" ? undefined : ecdsa === undefined ? undefined : value - ecdsa,
          sender === "EOA" ? undefined : eoa === undefined ? undefined : value - eoa
        ]]
      })
    )
  )

  const detail = toMarkdownTable(
    [
      "sender", "operation", "bundle tx gasUsed", "actualGasUsed", "actualGasCost (wei)", "preVerificationGas",
      "verificationGasLimit", "callGasLimit", "signature bytes", "validateUserOp estimateGas", "effective gas price (wei)",
      "tx", "userOpHash"
    ],
    measured.map((row) => [
      row.sender, row.operation, big(row.txGasUsed), big(row.actualGasUsed), big(row.actualGasCost),
      big(row.preVerificationGas), big(row.verificationGasLimit), big(row.callGasLimit), row.signatureBytes,
      big(row.validationEstimateGas), big(row.effectiveGasPrice), short(row.txHash), short(row.userOpHash)
    ])
  )

  const setup = toMarkdownTable(
    ["sender", "step", "tx gasUsed", "actualGasUsed", "cost (wei)", "effective gas price (wei)", "tx"],
    rows
      .filter((row) => row.kind === "setup")
      .map((row) => [
        row.sender, row.operation, big(row.txGasUsed), big(row.actualGasUsed),
        big(row.txCostWei ?? row.actualGasCost), big(row.effectiveGasPrice), short(row.txHash)
      ])
  )

  return [
    `Path: ${path}. Sepolia vs local anvil (pre-Glamsterdam, .cache/e2e/erc20-gas-default.json). EOA rows are tx gasUsed, Kernel rows are UserOp actualGasUsed.`,
    "validateUserOp estimateGas is eth_estimateGas from the EntryPoint with missingAccountFunds 0: it includes the call's intrinsic gas and excludes the prefund payment, so it is an upper-bound proxy, not a trace.",
    "",
    "## Measured",
    summary,
    "",
    "## Detail",
    detail,
    "",
    "## Setup (state creation, not in the comparison)",
    setup
  ].join("\n")
}

export const writeReport = (path: string) => {
  const file = resolve(outDir, `erc20-gas-${path}.md`)
  writeFileSync(file, `${renderReport(path)}\n`)
  return file
}

if (process.argv[1] === import.meta.filename) {
  const path = process.argv[2] ?? "direct"
  console.info(`Wrote ${writeReport(path)}`)
}
