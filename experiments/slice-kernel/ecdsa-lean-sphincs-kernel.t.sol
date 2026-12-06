// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {KernelInstall} from "../../src/factories/Erc6492BootstrapFactory.sol";
import {WeightedValidator} from "../../src/validators/WeightedValidator.sol";
import {LeanSphincsVerifier} from "../../src/verifiers/LeanSphincsVerifier.sol";
import {CallRecorder} from "../utils/KernelV4Harness.sol";
import {LeanSphincsTestSigner} from "../utils/LeanSphincsTestSigner.sol";
import {WeightedOwnersFixture} from "../WeightedOwners/WeightedOwnersFixture.sol";

/// @notice pq-accounts experiment: the hybrid ECDSA + leanSPHINCS account, rebuilt on Slice's stack (Kernel v4,
///         EntryPoint v0.9, WeightedValidator root). The root owner is one 2-of-2 composite key of an ECDSA address and
///         a leanSPHINCS key; offboarding ECDSA swaps it for the leanSPHINCS key alone.
contract EcdsaLeanSphincsKernelTest is WeightedOwnersFixture {
    
    bytes32 private constant C_SEED = 0x6c65616e2d737068696e63732d746573742d736565642d303030303030303031;

    LeanSphincsVerifier private verifier;
    LeanSphincsTestSigner private lean;
    CallRecorder private recorder;
    address private ecdsaOwner;
    uint256 private ecdsaKey;

    function setUp() public {
        _deployKernelV4();
        _owners();
        verifier = new LeanSphincsVerifier();
        lean = _leanSphincsKey(keccak256("pq-accounts leanSPHINCS key"));
        recorder = new CallRecorder();
        (ecdsaOwner, ecdsaKey) = makeAddrAndKey("pq-accounts ecdsa owner");
    }

    // ==================== hybrid ====================

    function test_hybrid_createsAccountAndActs() public {
        (address account, KernelInstall[] memory installs, bytes32 config, bytes memory key) = _hybridAccount(false);
        PackedUserOperation memory op = _op(account, 0, _initCode(installs, 0), _record());
        op.signature = _hybridApproval(key, _final(op, config), false);
        _submit(op);
        assertEq(recorder.callCount(), 1);
        assertEq(recorder.lastCaller(), account);
    }

    function test_hybrid_neitherKeyActsAlone() public {
        (address account, bytes32 config, bytes memory key) = _deployedHybrid(false);
        PackedUserOperation memory op = _op(account, 0, "", _record());
        bytes32 finalHash = _final(op, config);
        _refused(op, _ecdsaApproval(finalHash));
        _refused(op, _leanApproval(lean, finalHash));
        bytes32 digest = _compositeDigest(COMPOSITE_KEY_VERIFIER, finalHash);
        _refused(op, _keyApproval(COMPOSITE_KEY_VERIFIER, key, _compositeEntry(0, _ecdsaSig(ecdsaKey, digest))));
        _refused(op, _keyApproval(COMPOSITE_KEY_VERIFIER, key, _compositeEntry(1, _leanSphincsSignature(lean, digest))));
        assertEq(recorder.callCount(), 0);
    }

    function test_hybrid_rejectsTamperedLeanSig() public {
        (address account, bytes32 config, bytes memory key) = _deployedHybrid(false);
        PackedUserOperation memory op = _op(account, 0, "", _record());
        bytes32 digest = _compositeDigest(COMPOSITE_KEY_VERIFIER, _final(op, config));
        bytes memory leanSig = _leanSphincsSignature(lean, digest);
        leanSig[100] ^= 0x01;
        _refused(
            op,
            _keyApproval(
                COMPOSITE_KEY_VERIFIER,
                key,
                bytes.concat(_compositeEntry(0, _ecdsaSig(ecdsaKey, digest)), _compositeEntry(1, leanSig))
            )
        );
    }

    function test_hybrid_rejectsWrongEcdsaKey() public {
        (address account, bytes32 config, bytes memory key) = _deployedHybrid(false);
        PackedUserOperation memory op = _op(account, 0, "", _record());
        bytes32 digest = _compositeDigest(COMPOSITE_KEY_VERIFIER, _final(op, config));
        (, uint256 attacker) = makeAddrAndKey("attacker");
        _refused(
            op,
            _keyApproval(
                COMPOSITE_KEY_VERIFIER,
                key,
                bytes.concat(
                    _compositeEntry(0, _ecdsaSig(attacker, digest)),
                    _compositeEntry(1, _leanSphincsSignature(lean, digest))
                )
            )
        );
    }

    // ==================== offboarding ECDSA ====================

    function test_offboardEcdsa_thenLeanOnly() public {
        (address account, bytes32 config, bytes memory key) = _deployedHybrid(false);
        address leanOwner = _keyId(address(verifier), abi.encodePacked(lean.publicKey()));
        PackedUserOperation memory op = _op(account, 0, "", _swap(_compositeId(key), leanOwner));
        op.signature = _hybridApproval(key, _final(op, config), false);
        _submit(op);
        assertEq(validator.installHash(account), config);

        op = _op(account, 1, "", _record());
        bytes32 finalHash = _final(op, config);
        _refused(op, _hybridApproval(key, finalHash, false));
        op.signature = _leanApproval(lean, finalHash);
        _submit(op);
        assertEq(recorder.callCount(), 1);
    }

    // ==================== interop ====================

    /// @dev The leanSPHINCS member signed by the EthLib-matching C reference signer (FFI), not the Solidity test signer.
    function test_cSignerInterop() public {
        string[] memory cmd = new string[](3);
        (cmd[0], cmd[1], cmd[2]) = (vm.envString("LEAN_SPHINCS_CLI"), "keygen", vm.toString(C_SEED));
        bytes32 cKey = bytes32(vm.ffi(cmd));
        bytes[] memory members = new bytes[](2);
        (members[0], members[1]) = (abi.encodePacked(ecdsaOwner), _leanSphincsMember(address(verifier), cKey));
        bytes memory key = _compositeKey(2, members, "");
        bytes memory data = _rootOf(_compositeId(key));
        KernelInstall[] memory installs = new KernelInstall[](1);
        installs[0] = _rootInstall(address(validator), data);
        address account = kernelFactory.deploy(installs, 0);

        PackedUserOperation memory op = _op(account, 0, "", _record());
        bytes32 digest = _compositeDigest(COMPOSITE_KEY_VERIFIER, _final(op, keccak256(data)));
        string[] memory sign = new string[](4);
        (sign[0], sign[1], sign[2], sign[3]) = (vm.envString("LEAN_SPHINCS_CLI"), "sign", vm.toString(C_SEED), vm.toString(digest));
        op.signature = _keyApproval(
            COMPOSITE_KEY_VERIFIER,
            key,
            bytes.concat(_compositeEntry(0, _ecdsaSig(ecdsaKey, digest)), _compositeEntry(1, vm.ffi(sign)))
        );
        _submit(op);
        assertEq(recorder.callCount(), 1);
    }

    // ==================== gas ====================

    function test_gas_ecdsaFirst() public {
        _logGas(false, "ECDSA first");
    }

    function test_gas_leanFirst() public {
        _logGas(true, "leanSPHINCS first");
    }

    /// @dev Bundler estimation with a stub: a real-shaped leanSPHINCS signature from a throwaway key and a dummy ECDSA
    ///      signature. With leanSPHINCS first, the stub still runs the full leanSPHINCS verification.
    function test_gas_stubEstimationByOrder() public {
        LeanSphincsTestSigner throwaway = _leanSphincsKey(keccak256("stub"));
        for (uint256 i; i < 2; i++) {
            bool leanFirst = i == 1;
            (address account, bytes32 config, bytes memory key) = _deployedHybrid(leanFirst);
            PackedUserOperation memory op = _op(account, 0, "", _record());
            bytes32 digest = _compositeDigest(COMPOSITE_KEY_VERIFIER, _final(op, config));
            bytes memory ecdsaEntry = _compositeEntry(leanFirst ? 1 : 0, new bytes(65));
            bytes memory leanEntry = _compositeEntry(leanFirst ? 0 : 1, _leanSphincsSignature(throwaway, digest));
            op.signature = _keyApproval(
                COMPOSITE_KEY_VERIFIER,
                key,
                leanFirst ? bytes.concat(leanEntry, ecdsaEntry) : bytes.concat(ecdsaEntry, leanEntry)
            );
            bytes32 hash = _signingHash(op);
            vm.prank(account);
            validator.validateUserOp(op, hash);
            emit log_named_uint(leanFirst ? "stub validation gas, leanSPHINCS first" : "stub validation gas, ECDSA first", vm.lastCallGas().gasTotalUsed);
        }
    }

    // ==================== helpers ====================

    function _logGas(bool leanFirst, string memory label) private {
        (address account, bytes32 config, bytes memory key) = _deployedHybrid(leanFirst);
        PackedUserOperation memory op = _op(account, 0, "", _record());
        op.signature = _hybridApproval(key, _final(op, config), leanFirst);
        bytes32 hash = _signingHash(op);
        vm.prank(account);
        assertEq(validator.validateUserOp(op, hash), 0);
        emit log_named_string("order", label);
        emit log_named_uint("validator.validateUserOp gas", vm.lastCallGas().gasTotalUsed);
        emit log_named_uint("signature bytes", op.signature.length);

        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        bytes memory txData = abi.encodeCall(IEntryPoint.handleOps, (ops, payable(address(this))));
        uint256 nonZero;
        for (uint256 i; i < txData.length; i++) {
            if (txData[i] != 0) nonZero++;
        }
        uint256 gasBefore = gasleft();
        _submit(op);
        emit log_named_uint("handleOps execution gas", gasBefore - gasleft());
        emit log_named_uint("handleOps calldata bytes", txData.length);
        emit log_named_uint("intrinsic calldata gas (incl. 21000)", 21_000 + nonZero * 16 + (txData.length - nonZero) * 4);
    }

    function _hybridKey(bool leanFirst) private view returns (bytes memory) {
        bytes[] memory members = new bytes[](2);
        bytes memory ecdsa = abi.encodePacked(ecdsaOwner);
        bytes memory pq = _leanSphincsMember(address(verifier), lean.publicKey());
        (members[0], members[1]) = leanFirst ? (pq, ecdsa) : (ecdsa, pq);
        return _compositeKey(2, members, "");
    }

    function _hybridAccount(bool leanFirst)
        private
        view
        returns (address account, KernelInstall[] memory installs, bytes32 config, bytes memory key)
    {
        key = _hybridKey(leanFirst);
        bytes memory data = _rootOf(_compositeId(key));
        config = keccak256(data);
        installs = new KernelInstall[](1);
        installs[0] = _rootInstall(address(validator), data);
        account = _accountAddress(installs, 0);
    }

    function _deployedHybrid(bool leanFirst) private returns (address account, bytes32 config, bytes memory key) {
        KernelInstall[] memory installs;
        (account, installs, config, key) = _hybridAccount(leanFirst);
        kernelFactory.deploy(installs, 0);
    }

    function _hybridApproval(bytes memory key, bytes32 hash, bool leanFirst) private returns (bytes memory) {
        bytes32 digest = _compositeDigest(COMPOSITE_KEY_VERIFIER, hash);
        bytes memory ecdsaEntry = _compositeEntry(leanFirst ? 1 : 0, _ecdsaSig(ecdsaKey, digest));
        bytes memory leanEntry = _compositeEntry(leanFirst ? 0 : 1, _leanSphincsSignature(lean, digest));
        return _keyApproval(
            COMPOSITE_KEY_VERIFIER, key, leanFirst ? bytes.concat(leanEntry, ecdsaEntry) : bytes.concat(ecdsaEntry, leanEntry)
        );
    }

    function _ecdsaSig(uint256 key, bytes32 digest) private pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _ecdsaApproval(bytes32 hash) private view returns (bytes memory) {
        return abi.encodePacked(uint8(0), _ecdsaSig(ecdsaKey, hash));
    }

    function _leanApproval(LeanSphincsTestSigner key, bytes32 hash) private returns (bytes memory) {
        return _keyApproval(address(verifier), abi.encodePacked(key.publicKey()), _leanSphincsSignature(key, hash));
    }

    function _rootOf(address owner) private pure returns (bytes memory) {
        address[] memory owners = new address[](1);
        uint24[] memory weights = new uint24[](1);
        (owners[0], weights[0]) = (owner, 1);
        return abi.encode(owners, weights, uint24(1), bytes32(0));
    }

    function _swap(address previous, address next) private view returns (bytes memory) {
        address[] memory targets = new address[](2);
        bytes[] memory data = new bytes[](2);
        (targets[0], targets[1]) = (address(validator), address(validator));
        data[0] = abi.encodeCall(WeightedValidator.addOwner, (next, 1));
        data[1] = abi.encodeCall(WeightedValidator.removeOwner, (previous));
        return _batch(targets, data);
    }

    function _final(PackedUserOperation memory op, bytes32 config) private view returns (bytes32) {
        return _finalDigest(address(validator), false, _signingHash(op), op.nonce, config);
    }

    function _refused(PackedUserOperation memory op, bytes memory signature) private {
        op.signature = signature;
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        _submit(op);
    }

    function _record() private view returns (bytes memory) {
        return _single(address(recorder), 0, abi.encodeCall(CallRecorder.record, (1, address(this))));
    }
}
