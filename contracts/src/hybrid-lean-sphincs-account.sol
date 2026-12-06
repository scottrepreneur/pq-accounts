// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {BaseAccount} from "account-abstraction/core/BaseAccount.sol";
import {SIG_VALIDATION_FAILED, SIG_VALIDATION_SUCCESS} from "account-abstraction/core/Helpers.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {LeanSphincsVerifierContract} from "lean-sphincs-evm/LeanSphincsVerifierContract.sol";

/// @notice ERC-4337 account validated by leanSPHINCS, optionally hybridised with ECDSA.
/// @dev Signature layout: `pqSig (7,740 B) || ecdsaSig (65 B, r||s||v)` while an ECDSA owner is set,
///      `pqSig` alone once ECDSA is disabled. Both schemes sign the EntryPoint `userOpHash`.
contract HybridLeanSphincsAccount is BaseAccount {
    uint256 internal constant PQ_SIG_SIZE = 7740;
    uint256 internal constant ECDSA_SIG_SIZE = 65;
    uint256 internal constant SECP256K1_HALF_N =
        0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    IEntryPoint private immutable _entryPoint;
    LeanSphincsVerifierContract public immutable verifier;
    bytes32 public immutable pqPubKey;

    address public ecdsaOwner;

    event EcdsaDisabled(address indexed previousOwner);

    error OnlySelf();

    constructor(IEntryPoint entryPoint_, LeanSphincsVerifierContract verifier_, bytes32 pqPubKey_, address ecdsaOwner_) {
        _entryPoint = entryPoint_;
        verifier = verifier_;
        pqPubKey = pqPubKey_;
        ecdsaOwner = ecdsaOwner_;
    }

    receive() external payable {}

    function entryPoint() public view override returns (IEntryPoint) {
        return _entryPoint;
    }

    /// @notice Permanently drops the ECDSA requirement. Must be authorised by a full (hybrid) UserOp.
    function disableEcdsa() external {
        if (msg.sender != address(this)) revert OnlySelf();
        emit EcdsaDisabled(ecdsaOwner);
        ecdsaOwner = address(0);
    }

    function _validateSignature(PackedUserOperation calldata userOp, bytes32 userOpHash)
        internal
        view
        override
        returns (uint256)
    {
        bytes calldata sig = userOp.signature;
        address owner = ecdsaOwner;
        uint256 expectedLength = owner == address(0) ? PQ_SIG_SIZE : PQ_SIG_SIZE + ECDSA_SIG_SIZE;
        if (sig.length != expectedLength) return SIG_VALIDATION_FAILED;

        // No short-circuit: bundlers estimate validation gas with stub signatures, so the PQ verifier must always run.
        bool pqValid = verifier.verify(pqPubKey, userOpHash, sig[:PQ_SIG_SIZE]);
        bool ecdsaValid = owner == address(0) || _isValidEcdsa(owner, userOpHash, sig[PQ_SIG_SIZE:]);
        return pqValid && ecdsaValid ? SIG_VALIDATION_SUCCESS : SIG_VALIDATION_FAILED;
    }

    function _isValidEcdsa(address owner, bytes32 hash, bytes calldata sig) internal pure returns (bool) {
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        if (uint256(s) > SECP256K1_HALF_N) return false;
        return ecrecover(hash, v, r, s) == owner;
    }
}
