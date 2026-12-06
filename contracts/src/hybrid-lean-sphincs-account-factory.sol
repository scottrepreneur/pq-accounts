// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {ISenderCreator} from "account-abstraction/interfaces/ISenderCreator.sol";
import {LeanSphincsVerifierContract} from "lean-sphincs-evm/LeanSphincsVerifierContract.sol";
import {HybridLeanSphincsAccount} from "./hybrid-lean-sphincs-account.sol";

contract HybridLeanSphincsAccountFactory {
    IEntryPoint public immutable entryPoint;
    ISenderCreator public immutable senderCreator;
    LeanSphincsVerifierContract public immutable verifier;

    error OnlySenderCreator();

    constructor(IEntryPoint entryPoint_, LeanSphincsVerifierContract verifier_) {
        entryPoint = entryPoint_;
        senderCreator = entryPoint_.senderCreator();
        verifier = verifier_;
    }

    function createAccount(bytes32 pqPubKey, address ecdsaOwner, uint256 salt)
        external
        returns (HybridLeanSphincsAccount account)
    {
        if (msg.sender != address(senderCreator)) revert OnlySenderCreator();
        address addr = getAddress(pqPubKey, ecdsaOwner, salt);
        if (addr.code.length > 0) return HybridLeanSphincsAccount(payable(addr));
        account = new HybridLeanSphincsAccount{salt: bytes32(salt)}(entryPoint, verifier, pqPubKey, ecdsaOwner);
    }

    function getAddress(bytes32 pqPubKey, address ecdsaOwner, uint256 salt) public view returns (address) {
        bytes32 initCodeHash = keccak256(
            abi.encodePacked(
                type(HybridLeanSphincsAccount).creationCode, abi.encode(entryPoint, verifier, pqPubKey, ecdsaOwner)
            )
        );
        return Create2.computeAddress(bytes32(salt), initCodeHash);
    }
}
