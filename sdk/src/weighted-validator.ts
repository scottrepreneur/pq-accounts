import { type Address, encodeFunctionData, parseAbi } from "viem"

export const weightedValidatorAbi = parseAbi([
  "function addOwner(address owner, uint24 weight)",
  "function removeOwner(address owner)",
  "function installHash(address kernel) view returns (bytes32)"
])

/** Calls that replace the root owner `from` with `to`, each at weight 1. */
export const getReplaceOwnerCalls = ({
  from,
  to,
  validator
}: {
  from: Address
  to: Address
  validator: Address
}) => [
  {
    to: validator,
    data: encodeFunctionData({
      abi: weightedValidatorAbi,
      functionName: "addOwner",
      args: [to, 1]
    })
  },
  {
    to: validator,
    data: encodeFunctionData({
      abi: weightedValidatorAbi,
      functionName: "removeOwner",
      args: [from]
    })
  }
]
