import { type Hash, type Hex, hexToBigInt, size, slice } from "viem"
import type { SmartAccount } from "viem/account-abstraction"
import { bundlerClient, publicClient } from "./stack"

export type Call = { to: Hex; data: Hex; value?: bigint }

export type GasRow = {
  sender: string
  operation: string
  txGasUsed: bigint
  actualGasUsed?: bigint
  actualGasCost?: bigint
  preVerificationGas?: bigint
  verificationGasLimit?: bigint
  callGasLimit?: bigint
  signatureBytes?: number
  validationGas?: bigint | undefined
  executionGas?: bigint | undefined
}

type CallFrame = { from: Hex; to?: Hex; input: Hex; gasUsed: Hex; calls?: CallFrame[] }

/** Pinned: left to the estimate, the tip compounds with every bundle on anvil (about 2.5x per UserOp). */
const fees = { maxFeePerGas: 3_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n }

const validateUserOpSelector = "0x19822f7c"

const findFrames = (frame: CallFrame, test: (frame: CallFrame) => boolean): CallFrame[] => [
  ...(test(frame) ? [frame] : []),
  ...(frame.calls ?? []).flatMap((child) => findFrames(child, test))
]

/** Gas of the account's validateUserOp and execution frames inside a handleOps transaction. */
export const traceUserOperation = async ({ callData, hash, sender }: { callData: Hex; hash: Hash; sender: Hex }) => {
  const trace = (await publicClient.request({
    method: "debug_traceTransaction",
    params: [hash, { tracer: "callTracer" }]
  } as never)) as CallFrame
  const toSender = (frame: CallFrame) => frame.to?.toLowerCase() === sender.toLowerCase()
  const [validation] = findFrames(trace, (frame) => toSender(frame) && slice(frame.input, 0, 4) === validateUserOpSelector)
  const [execution] = findFrames(trace, (frame) => toSender(frame) && frame.input === callData)
  return {
    validationGas: validation && hexToBigInt(validation.gasUsed),
    executionGas: execution && hexToBigInt(execution.gasUsed)
  }
}

export const measureUserOperation = async ({
  account,
  calls,
  operation,
  sender
}: {
  account: SmartAccount
  calls: readonly Call[]
  operation: string
  sender: string
}): Promise<GasRow> => {
  const hash = await bundlerClient.sendUserOperation({ account, calls, ...fees })
  const receipt = await bundlerClient.waitForUserOperationReceipt({ hash })
  if (!receipt.success) throw new Error(`${sender} ${operation}: UserOp reverted (${receipt.reason ?? "no reason"})`)
  const { userOperation } = await bundlerClient.getUserOperation({ hash })
  const traced = await traceUserOperation({
    callData: userOperation.callData,
    hash: receipt.receipt.transactionHash,
    sender: account.address
  })
  return {
    sender,
    operation,
    txGasUsed: receipt.receipt.gasUsed,
    actualGasUsed: receipt.actualGasUsed,
    actualGasCost: receipt.actualGasCost,
    preVerificationGas: userOperation.preVerificationGas,
    verificationGasLimit: userOperation.verificationGasLimit,
    callGasLimit: userOperation.callGasLimit,
    signatureBytes: size(userOperation.signature),
    ...traced
  }
}

const fmt = (value: bigint | number | undefined) => (value === undefined ? "-" : value.toLocaleString("en-US"))

export const toMarkdownTable = (header: string[], rows: (string | bigint | number | undefined)[][]) =>
  [
    `| ${header.join(" | ")} |`,
    `| ${header.map((_, i) => (i < 2 ? "---" : "---:")).join(" | ")} |`,
    ...rows.map((row) => `| ${row.map((cell) => (typeof cell === "string" ? cell : fmt(cell))).join(" | ")} |`)
  ].join("\n")
