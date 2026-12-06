import {
  encodeSliceWalletCompositeKey,
  encodeSliceWalletCompositeSignature,
  encodeSliceWalletKeyApproval,
  getSliceWalletCompositeKeyDigest,
  getSliceWalletCompositeKeySigner,
  getSliceWalletSignerId,
  sliceWalletLeanSphincsSignatureBytes,
  sliceWalletOwnerVerifiers,
  sliceWalletRootCreationSalt
} from "@slicekit/wallet/protocol"
import {
  type Address,
  concat,
  encodeAbiParameters,
  type Hex,
  type LocalAccount,
  size
} from "viem"
import type { LeanSphincsKey } from "./lean-sphincs-key"

const ecdsaSignatureBytes = 65
const compositeEntryHeaderBytes = 3

/** `LeanSphincsVerifier ‖ publicKey`, the PQ-only owner's ERC-7913 signer. */
export const getLeanSphincsSigner = (publicKey: Hex) =>
  concat([sliceWalletOwnerVerifiers.leanSphincs, publicKey]).toLowerCase() as Hex

/** 2-of-2 composite key: [ECDSA address, LeanSphincsVerifier ‖ publicKey]. */
export const getHybridCompositeKey = ({
  ecdsa,
  leanSphincs
}: {
  ecdsa: Address
  leanSphincs: Hex
}) =>
  encodeSliceWalletCompositeKey({
    members: [ecdsa, getLeanSphincsSigner(leanSphincs)],
    threshold: 2
  })

export const getHybridSigner = (key: { ecdsa: Address; leanSphincs: Hex }) =>
  getSliceWalletCompositeKeySigner(getHybridCompositeKey(key))

/** An owner's id in WeightedValidator: the low 20 bytes of keccak256(signer). */
export const getOwnerId = (signer: Hex): Address => getSliceWalletSignerId(signer)

/** WeightedValidator install data: one owner, weight 1, threshold 1. */
export const encodeRootInstallData = (owner: Address) =>
  encodeAbiParameters(
    [{ type: "address[]" }, { type: "uint24[]" }, { type: "uint24" }, { type: "bytes32" }],
    [[owner], [1], 1, sliceWalletRootCreationSalt]
  )

export const signHybridApproval = async ({
  ecdsa,
  hash,
  leanSphincs
}: {
  ecdsa: LocalAccount
  hash: Hex
  leanSphincs: LeanSphincsKey
}) => {
  if (ecdsa.sign === undefined) throw new Error("The ECDSA account cannot sign raw hashes.")
  const digest = getSliceWalletCompositeKeyDigest({ hash })
  return encodeSliceWalletKeyApproval({
    signer: getHybridSigner({ ecdsa: ecdsa.address, leanSphincs: leanSphincs.publicKey }),
    signature: encodeSliceWalletCompositeSignature([
      { index: 0, signature: await ecdsa.sign({ hash: digest }) },
      { index: 1, signature: leanSphincs.sign(digest) }
    ])
  })
}

export const signLeanSphincsApproval = ({
  hash,
  leanSphincs
}: {
  hash: Hex
  leanSphincs: LeanSphincsKey
}) =>
  encodeSliceWalletKeyApproval({
    signer: getLeanSphincsSigner(leanSphincs.publicKey),
    signature: leanSphincs.sign(hash)
  })

export const hybridSignatureBytes =
  2 * compositeEntryHeaderBytes + ecdsaSignatureBytes + sliceWalletLeanSphincsSignatureBytes

/**
 * An approval as long as a real one, by a signer no root holds: the validator
 * refuses it without calling a verifier, so it estimates calldata, not
 * verification gas.
 */
export const getStubApproval = ({ signer, signatureBytes }: { signer: Hex; signatureBytes: number }) =>
  encodeSliceWalletKeyApproval({
    signer: `0x${"ff".repeat(size(signer))}`,
    signature: `0x${"ff".repeat(signatureBytes)}`
  })
