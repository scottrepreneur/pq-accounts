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
import {
  getSliceWalletRootApprovalHash,
  sliceWalletLeanSphincsSignatureBytes
} from "@slicekit/wallet/protocol"
import {
  type Address,
  type Chain,
  type Client,
  type Hex,
  keccak256,
  type LocalAccount,
  type NonceManager,
  type Transport
} from "viem"
import { toSmartAccount, type UserOperation } from "viem/account-abstraction"
import { getCode, readContract } from "viem/actions"
import { encodeKernelCalls } from "./kernel-calls"
import type { LeanSphincsKey } from "./lean-sphincs-key"
import {
  encodeRootInstallData,
  getHybridSigner,
  getLeanSphincsSigner,
  getOwnerId,
  getStubApproval,
  hybridSignatureBytes,
  signHybridApproval,
  signLeanSphincsApproval
} from "./owner"
import { weightedValidatorAbi } from "./weighted-validator"

/**
 * Bundlers under-estimate validation: leanSPHINCS verifiers exit early on a
 * stub. Measured: ~167k to validate the hybrid owner on a deployed account;
 * Slice budgets 400k for creation through its Staker.
 */
export const hybridKernelVerificationGas = {
  deployment: 400_000n,
  validation: 300_000n
} as const

/** Kernel's nonce key names the validation; the root's is always 0. */
export const rootNonceKeyManager: NonceManager = {
  consume: async () => 0,
  get: async () => 0,
  increment: () => {},
  reset: () => {}
}

export type HybridKernelAccountOwner = "hybrid" | "leanSphincs"

/**
 * What the account needs of a deployment. Slice's resolver covers its own
 * chains; elsewhere pass it explicitly. The owner verifiers are Slice's
 * deterministic addresses (`sliceWalletOwnerVerifiers`) on every chain.
 */
export type HybridKernelDeployment = Pick<
  ReturnType<typeof resolveSliceWalletDeployment>,
  "entryPoint" | "factory" | "implementation" | "rootValidator" | "staker"
>

/**
 * A Kernel v4 account (EntryPoint 0.9) whose WeightedValidator root is created
 * with one owner: the 2-of-2 composite key [ECDSA, leanSPHINCS]. With
 * `owner: "leanSphincs"` it signs as the PQ-only owner
 * (LeanSphincsVerifier ‖ publicKey) that replaces it once ECDSA is
 * offboarded; then `ecdsa` may be just the address the account was created with.
 */
export const toHybridKernelAccount = async ({
  client,
  deployment = resolveSliceWalletDeployment({ chainId: client.chain.id }),
  ecdsa,
  index = 0n,
  leanSphincs,
  owner = "hybrid"
}: {
  client: Client<Transport, Chain, undefined>
  deployment?: HybridKernelDeployment
  ecdsa: LocalAccount | Address
  index?: bigint
  leanSphincs: LeanSphincsKey
  owner?: HybridKernelAccountOwner
}) => {
  const chainId = client.chain.id
  const { rootValidator: validator, staker } = deployment
  const ecdsaAddress = typeof ecdsa === "string" ? ecdsa : ecdsa.address
  const hybridSigner = getHybridSigner({ ecdsa: ecdsaAddress, leanSphincs: leanSphincs.publicKey })
  const leanSphincsSigner = getLeanSphincsSigner(leanSphincs.publicKey)
  const installData = encodeRootInstallData(getOwnerId(hybridSigner))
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

  const signApproval = (hash: Hex) => {
    if (owner === "leanSphincs") return signLeanSphincsApproval({ hash, leanSphincs })
    if (typeof ecdsa === "string") throw new Error("The hybrid owner needs the ECDSA account to sign.")
    return signHybridApproval({ ecdsa, hash, leanSphincs })
  }
  const stubSignature =
    owner === "leanSphincs"
      ? getStubApproval({ signer: leanSphincsSigner, signatureBytes: sliceWalletLeanSphincsSignatureBytes })
      : getStubApproval({ signer: hybridSigner, signatureBytes: hybridSignatureBytes })

  return toSmartAccount({
    client,
    entryPoint: deployment.entryPoint,
    extend: {
      /** KernelFactory's own `deploy` call, for creating the account without a Staker. */
      kernelFactoryCall: getKernelFactoryArgs({ factory: deployment.factory, nonce: index, packages }),
      hybridOwnerId: getOwnerId(hybridSigner),
      leanSphincsOwnerId: getOwnerId(leanSphincsSigner),
      rootValidator: validator
    },
    nonceKeyManager: rootNonceKeyManager,
    userOperation: {
      estimateGas: async ({ factory }) => ({
        verificationGasLimit:
          hybridKernelVerificationGas.validation +
          (factory == null ? 0n : hybridKernelVerificationGas.deployment)
      })
    },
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
    getStubSignature: async () => stubSignature,
    signMessage: async () => {
      throw new Error("Message signing is not implemented for this account.")
    },
    signTypedData: async () => {
      throw new Error("Typed data signing is not implemented for this account.")
    },
    signUserOperation: async ({ chainId: _chainId, ...userOperation }): Promise<Hex> => {
      const operation = { ...userOperation, sender: address, signature: "0x" } as UserOperation<"0.9">
      const installHash = (await getCode(client, { address }))
        ? await readContract(client, {
            abi: weightedValidatorAbi,
            address: validator,
            args: [address],
            functionName: "installHash"
          })
        : keccak256(installData)
      return signApproval(
        getSliceWalletRootApprovalHash({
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
      )
    }
  })
}
