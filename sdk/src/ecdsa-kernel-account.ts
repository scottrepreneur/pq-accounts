import {
  getKernelEntryPointNonce,
  getKernelFactoryArgs,
  getKernelRootNonceKey,
  getKernelStakerFactoryArgs,
  getKernelUserOperationSigningHash,
  kernelModuleType,
  predictKernelAddress,
  resolveSliceWalletDeployment
} from "@slicekit/wallet/kernel"
import { encodeSliceWalletSecp256k1Approval, getSliceWalletRootApprovalHash } from "@slicekit/wallet/protocol"
import { type Chain, type Client, type Hex, keccak256, type LocalAccount, type Transport } from "viem"
import { toSmartAccount, type UserOperation } from "viem/account-abstraction"
import { getCode, readContract } from "viem/actions"
import type { HybridKernelDeployment } from "./hybrid-kernel-account"
import { rootNonceKeyManager } from "./hybrid-kernel-account"
import { encodeKernelCalls } from "./kernel-calls"
import { encodeRootInstallData } from "./owner"
import { weightedValidatorAbi } from "./weighted-validator"

/** A Kernel v4 account whose WeightedValidator root has one plain ECDSA owner: the classical baseline. */
export const toEcdsaKernelAccount = async ({
  client,
  deployment = resolveSliceWalletDeployment({ chainId: client.chain.id }),
  ecdsa,
  index = 0n
}: {
  client: Client<Transport, Chain, undefined>
  deployment?: HybridKernelDeployment
  ecdsa: LocalAccount
  index?: bigint
}) => {
  const chainId = client.chain.id
  const { rootValidator: validator, staker } = deployment
  const installData = encodeRootInstallData(ecdsa.address)
  const packages = [
    {
      internalData: "0x",
      module: validator,
      moduleData: installData,
      moduleType: kernelModuleType.validator
    }
  ] as const
  const address = predictKernelAddress({
    factory: deployment.factory,
    implementation: deployment.implementation,
    nonce: index,
    packages
  })

  return toSmartAccount({
    client,
    entryPoint: deployment.entryPoint,
    extend: {
      /** KernelFactory's own `deploy` call, for creating the account without a Staker. */
      kernelFactoryCall: getKernelFactoryArgs({ factory: deployment.factory, nonce: index, packages })
    },
    nonceKeyManager: rootNonceKeyManager,
    encodeCalls: async (calls) => encodeKernelCalls(calls),
    getAddress: async () => address,
    getFactoryArgs: async () => {
      if (staker === null)
        throw new Error(`No Slice Staker on chain ${chainId}: deploy the account through KernelFactory first.`)
      return getKernelStakerFactoryArgs({
        ...getKernelFactoryArgs({ factory: deployment.factory, nonce: index, packages }),
        staker
      })
    },
    getNonce: async ({ key } = {}) =>
      getKernelEntryPointNonce({
        account: address,
        client,
        key: key !== undefined && key !== 0n ? key : getKernelRootNonceKey()
      }),
    getStubSignature: async () => encodeSliceWalletSecp256k1Approval(`0x${"11".repeat(32)}${"22".repeat(32)}1b`),
    signMessage: async () => {
      throw new Error("Message signing is not implemented for this account.")
    },
    signTypedData: async () => {
      throw new Error("Typed data signing is not implemented for this account.")
    },
    signUserOperation: async ({ chainId: _chainId, ...userOperation }): Promise<Hex> => {
      if (ecdsa.sign === undefined) throw new Error("The ECDSA account cannot sign raw hashes.")
      const operation = { ...userOperation, sender: address, signature: "0x" } as UserOperation<"0.9">
      const installHash = (await getCode(client, { address }))
        ? await readContract(client, {
            abi: weightedValidatorAbi,
            address: validator,
            args: [address],
            functionName: "installHash"
          })
        : keccak256(installData)
      const hash = getSliceWalletRootApprovalHash({
        chainId,
        hash: getKernelUserOperationSigningHash({
          chainId,
          entryPointAddress: deployment.entryPoint.address,
          userOperation: operation
        }),
        installHash,
        nonce: operation.nonce,
        validator
      })
      return encodeSliceWalletSecp256k1Approval(await ecdsa.sign({ hash }))
    }
  })
}
