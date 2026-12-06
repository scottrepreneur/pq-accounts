// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IERC7913SignatureVerifier} from "../../src/interfaces/IERC7913SignatureVerifier.sol";

interface IFireblocksMlDsa44 {
    function verify(address pkBlob, bytes calldata message, bytes calldata signature) external view returns (bool);
}

/// @notice ERC-7913 adapter for fireblocks-labs/evm-ml-dsa-verifier. The key is the 20-byte address of the expanded-key
///         data contract; the signed message is the 32-byte hash (pure ML-DSA-44, empty context).
contract FireblocksErc7913Verifier is IERC7913SignatureVerifier {
    IFireblocksMlDsa44 public immutable verifier;

    constructor(IFireblocksMlDsa44 verifier_) {
        verifier = verifier_;
    }

    function verify(bytes calldata key, bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        if (key.length != 20) return 0xffffffff;
        return verifier.verify(address(bytes20(key)), abi.encodePacked(hash), signature)
            ? IERC7913SignatureVerifier.verify.selector
            : bytes4(0xffffffff);
    }
}
