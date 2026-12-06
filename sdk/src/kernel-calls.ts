import {
  kernelAccountAbi,
  kernelBatchExecutionMode,
  kernelSingleExecutionMode
} from "@slicekit/wallet/kernel"
import {
  concat,
  encodeAbiParameters,
  encodeFunctionData,
  type Hex,
  toHex
} from "viem"

export type KernelCall = { to: Hex; value?: bigint | undefined; data?: Hex | undefined }

export const encodeKernelCalls = (calls: readonly KernelCall[]) => {
  const [first] = calls
  if (first === undefined) throw new Error("Kernel execution requires a call.")
  if (calls.length === 1)
    return encodeFunctionData({
      abi: kernelAccountAbi,
      functionName: "execute",
      args: [
        kernelSingleExecutionMode,
        concat([first.to, toHex(first.value ?? 0n, { size: 32 }), first.data ?? "0x"])
      ]
    })
  return encodeFunctionData({
    abi: kernelAccountAbi,
    functionName: "execute",
    args: [
      kernelBatchExecutionMode,
      encodeAbiParameters(
        [
          {
            type: "tuple[]",
            components: [
              { name: "to", type: "address" },
              { name: "value", type: "uint256" },
              { name: "data", type: "bytes" }
            ]
          }
        ],
        [calls.map(({ to, value = 0n, data = "0x" }) => ({ to, value, data }))]
      )
    ]
  })
}
