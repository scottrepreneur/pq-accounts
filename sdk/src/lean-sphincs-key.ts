import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import {
  createSliceWalletLeanSphincsSigner,
  type SliceWalletLeanSphincsSigner
} from "@slicekit/wallet/protocol"
import { bytesToHex, type Hex, hexToBytes } from "viem"

export type LeanSphincsKey = {
  publicKey: Hex
  /** Signs the 32-byte message itself (not its keccak256). */
  sign: (message: Hex) => Hex
}

export const loadLeanSphincsSigner = () =>
  createSliceWalletLeanSphincsSigner(
    new Uint8Array(
      readFileSync(
        createRequire(import.meta.url).resolve(
          "@slicekit/wallet/lean-sphincs/signer.wasm"
        )
      )
    )
  )

export const toLeanSphincsKey = ({
  seed,
  signer
}: {
  seed: Hex
  signer: SliceWalletLeanSphincsSigner
}): LeanSphincsKey => {
  const publicKey = signer.publicKey(hexToBytes(seed))
  return {
    publicKey: bytesToHex(publicKey),
    sign: (message) =>
      bytesToHex(
        signer.sign({
          message: hexToBytes(message),
          publicKey,
          seed: hexToBytes(seed)
        })
      )
  }
}
