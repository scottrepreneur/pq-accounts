// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test, console2} from "forge-std/Test.sol";
import {BaseAccount} from "account-abstraction/core/BaseAccount.sol";
import {EntryPoint} from "account-abstraction/core/EntryPoint.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {LeanSphincsVerifierContract} from "lean-sphincs-evm/LeanSphincsVerifierContract.sol";
import {HybridLeanSphincsAccount} from "../src/hybrid-lean-sphincs-account.sol";
import {HybridLeanSphincsAccountFactory} from "../src/hybrid-lean-sphincs-account-factory.sol";

contract HybridLeanSphincsAccountTest is Test {
    string internal constant SIGNER = "bin/lean-sphincs-cli";
    string internal constant PQ_SEED = "0x6c65616e2d737068696e63732d746573742d736565642d303030303030303031";
    uint128 internal constant VERIFICATION_GAS = 400_000;
    uint128 internal constant CALL_GAS = 100_000;
    uint256 internal constant PRE_VERIFICATION_GAS = 400_000;

    EntryPoint internal entryPoint;
    LeanSphincsVerifierContract internal verifier;
    HybridLeanSphincsAccountFactory internal factory;

    bytes32 internal pqPubKey;
    address internal ecdsaOwner;
    uint256 internal ecdsaKey;
    address payable internal bundler = payable(makeAddr("bundler"));
    address internal recipient = makeAddr("recipient");

    function setUp() public {
        entryPoint = new EntryPoint();
        verifier = new LeanSphincsVerifierContract();
        factory = new HybridLeanSphincsAccountFactory(entryPoint, verifier);
        pqPubKey = bytes32(_ffi(_keygenCmd()));
        (ecdsaOwner, ecdsaKey) = makeAddrAndKey("ecdsa-owner");
    }

    function test_counterfactualDeployAndTransfer_hybrid() public {
        address sender = factory.getAddress(pqPubKey, ecdsaOwner, 0);
        vm.deal(sender, 10 ether);
        bytes memory initCode = abi.encodePacked(
            address(factory), abi.encodeCall(factory.createAccount, (pqPubKey, ecdsaOwner, 0))
        );
        PackedUserOperation memory op = _op(sender, initCode, _transferCall(1 ether));
        op.signature = _hybridSig(op, ecdsaKey);

        _handle(op);

        assertGt(sender.code.length, 0);
        assertEq(recipient.balance, 1 ether);
    }

    function test_rejectsTamperedPqSig() public {
        HybridLeanSphincsAccount account = _deploy();
        PackedUserOperation memory op = _op(address(account), "", _transferCall(1 ether));
        bytes memory sig = _hybridSig(op, ecdsaKey);
        sig[100] ^= 0x01;
        op.signature = sig;
        _expectAA24(op);
    }

    function test_rejectsWrongEcdsaKey() public {
        HybridLeanSphincsAccount account = _deploy();
        PackedUserOperation memory op = _op(address(account), "", _transferCall(1 ether));
        (, uint256 wrongKey) = makeAddrAndKey("attacker");
        op.signature = _hybridSig(op, wrongKey);
        _expectAA24(op);
    }

    function test_rejectsPqOnlyWhileHybrid() public {
        HybridLeanSphincsAccount account = _deploy();
        PackedUserOperation memory op = _op(address(account), "", _transferCall(1 ether));
        op.signature = _pqSig(op);
        _expectAA24(op);
    }

    function test_disableEcdsa_thenPqOnly() public {
        HybridLeanSphincsAccount account = _deploy();
        bytes memory disableCall =
            abi.encodeCall(account.execute, (address(account), 0, abi.encodeCall(account.disableEcdsa, ())));
        PackedUserOperation memory op = _op(address(account), "", disableCall);
        op.signature = _hybridSig(op, ecdsaKey);
        _handle(op);
        assertEq(account.ecdsaOwner(), address(0));

        PackedUserOperation memory hybridOp = _op(address(account), "", _transferCall(1 ether));
        hybridOp.signature = _hybridSig(hybridOp, ecdsaKey);
        _expectAA24(hybridOp);

        PackedUserOperation memory pqOp = _op(address(account), "", _transferCall(1 ether));
        pqOp.signature = _pqSig(pqOp);
        _handle(pqOp);
        assertEq(recipient.balance, 1 ether);
    }

    function test_disableEcdsa_onlySelf() public {
        HybridLeanSphincsAccount account = _deploy();
        vm.expectRevert(HybridLeanSphincsAccount.OnlySelf.selector);
        account.disableEcdsa();
    }

    function test_gas_validateUserOp() public {
        HybridLeanSphincsAccount account = _deploy();
        PackedUserOperation memory op = _op(address(account), "", _transferCall(1 ether));
        bytes32 userOpHash = entryPoint.getUserOpHash(op);
        op.signature = _hybridSig(op, ecdsaKey);

        vm.prank(address(entryPoint));
        uint256 gasBefore = gasleft();
        uint256 validationData = account.validateUserOp(op, userOpHash, 0);
        uint256 used = gasBefore - gasleft();

        assertEq(validationData, 0);
        console2.log("validateUserOp gas (hybrid):", used);
    }

    /// @dev A stub from a throwaway key fails the WOTS+C digit-sum check early, so it under-reports validation gas.
    function test_gas_stubSignatureUnderestimates() public {
        HybridLeanSphincsAccount account = _deploy();
        PackedUserOperation memory op = _op(address(account), "", _transferCall(1 ether));
        bytes32 userOpHash = entryPoint.getUserOpHash(op);
        string[] memory cmd = new string[](4);
        (cmd[0], cmd[1], cmd[2], cmd[3]) =
            (SIGNER, "sign", "0x0000000000000000000000000000000000000000000000000000000000000001", vm.toString(userOpHash));
        op.signature = abi.encodePacked(vm.ffi(cmd), new bytes(65));

        vm.prank(address(entryPoint));
        uint256 gasBefore = gasleft();
        uint256 validationData = account.validateUserOp(op, userOpHash, 0);
        uint256 used = gasBefore - gasleft();

        assertEq(validationData, 1);
        console2.log("validateUserOp gas (throwaway-key stub):", used);
    }

    function test_gas_handleOps() public {
        HybridLeanSphincsAccount account = _deploy();
        PackedUserOperation memory op = _op(address(account), "", _transferCall(1 ether));
        op.signature = _hybridSig(op, ecdsaKey);
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        bytes memory txData = abi.encodeCall(entryPoint.handleOps, (ops, bundler));

        uint256 nonZero;
        for (uint256 i; i < txData.length; i++) {
            if (txData[i] != 0) nonZero++;
        }
        uint256 zero = txData.length - nonZero;

        vm.prank(bundler, bundler);
        uint256 gasBefore = gasleft();
        entryPoint.handleOps(ops, bundler);
        uint256 execGas = gasBefore - gasleft();

        console2.log("handleOps calldata bytes:", txData.length);
        console2.log("  non-zero bytes:", nonZero);
        console2.log("handleOps execution gas:", execGas);
        console2.log("intrinsic (21000 + 16/4 per byte):", 21_000 + nonZero * 16 + zero * 4);
        console2.log("EIP-7623 floor (21000 + 10/token):", 21_000 + (nonZero * 4 + zero) * 10);
    }

    function _deploy() internal returns (HybridLeanSphincsAccount account) {
        vm.prank(address(entryPoint.senderCreator()));
        account = factory.createAccount(pqPubKey, ecdsaOwner, 0);
        vm.deal(address(account), 10 ether);
    }

    function _op(address sender, bytes memory initCode, bytes memory callData)
        internal
        view
        returns (PackedUserOperation memory)
    {
        return PackedUserOperation({
            sender: sender,
            nonce: entryPoint.getNonce(sender, 0),
            initCode: initCode,
            callData: callData,
            accountGasLimits: bytes32((uint256(VERIFICATION_GAS + (initCode.length > 0 ? 1_000_000 : 0)) << 128) | CALL_GAS),
            preVerificationGas: PRE_VERIFICATION_GAS,
            gasFees: bytes32((uint256(1 gwei) << 128) | 1 gwei),
            paymasterAndData: "",
            signature: ""
        });
    }

    function _transferCall(uint256 value) internal view returns (bytes memory) {
        return abi.encodeCall(BaseAccount.execute, (recipient, value, ""));
    }

    function _pqSig(PackedUserOperation memory op) internal returns (bytes memory) {
        string[] memory cmd = new string[](4);
        cmd[0] = SIGNER;
        cmd[1] = "sign";
        cmd[2] = PQ_SEED;
        cmd[3] = vm.toString(entryPoint.getUserOpHash(op));
        bytes memory sig = _ffi(cmd);
        assertEq(sig.length, 7740);
        return sig;
    }

    function _hybridSig(PackedUserOperation memory op, uint256 key) internal returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, entryPoint.getUserOpHash(op));
        return abi.encodePacked(_pqSig(op), r, s, v);
    }

    function _handle(PackedUserOperation memory op) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(bundler, bundler);
        entryPoint.handleOps(ops, bundler);
    }

    function _expectAA24(PackedUserOperation memory op) internal {
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        _handle(op);
    }

    function _keygenCmd() internal pure returns (string[] memory cmd) {
        cmd = new string[](3);
        cmd[0] = SIGNER;
        cmd[1] = "keygen";
        cmd[2] = PQ_SEED;
    }

    function _ffi(string[] memory cmd) internal returns (bytes memory) {
        return vm.ffi(cmd);
    }
}
