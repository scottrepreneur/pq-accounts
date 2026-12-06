// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {KernelInstall} from "../../src/factories/Erc6492BootstrapFactory.sol";
import {CallRecorder} from "../utils/KernelV4Harness.sol";
import {WeightedOwnersFixture} from "../WeightedOwners/WeightedOwnersFixture.sol";
import {FireblocksErc7913Verifier, IFireblocksMlDsa44} from "./fireblocks-erc7913-verifier.sol";

interface IZknoxMlDsa44 {
    function setKey(bytes calldata key) external returns (bytes memory);
    function verify(bytes calldata key, bytes32 hash, bytes calldata signature) external view returns (bytes4);
}

/// @notice pq-accounts experiment: standard FIPS 204 ML-DSA-44 (pure, empty context) verified on-chain by
///         fireblocks-labs/evm-ml-dsa-verifier and ZKNoxHQ/ETHDILITHIUM, raw and as a Kernel v4 WeightedValidator owner.
contract MlDsa44Test is WeightedOwnersFixture {
    string private constant DIR = "test/fixtures/ml-dsa-44/";
    uint256 private constant TX_CAP = 16_777_216;
    bytes32 private seed;
    bytes32 private otherSeed;

    address private helper;
    bytes private fbBlobCode;
    address private fbBlob;
    IFireblocksMlDsa44 private fb;
    FireblocksErc7913Verifier private fbAdapter;
    IZknoxMlDsa44 private zk;
    bytes private zkKey;

    CallRecorder private recorder;
    address private ecdsaOwner;
    uint256 private ecdsaKey;

    struct Owner {
        address verifier;
        bytes key;
        bytes composite;
        address id;
    }

    function setUp() public {
        seed = vm.envBytes32("MLDSA_SEED");
        otherSeed = keccak256(abi.encode(seed));
        _deployKernelV4();
        _owners();
        recorder = new CallRecorder();
        (ecdsaOwner, ecdsaKey) = makeAddrAndKey("pq-accounts ecdsa owner");

        helper = _deployRaw(vm.parseBytes(vm.readFile(string.concat(DIR, "f1600.hex"))));
        fbBlobCode = vm.parseBytes(vm.readFile(string.concat(DIR, "fb-blob.hex")));
        fbBlob = _deployRaw(fbBlobCode);
        fb = IFireblocksMlDsa44(vm.deployCode(string.concat(DIR, "fb.json"), abi.encode(helper)));
        fbAdapter = new FireblocksErc7913Verifier(fb);
        zk = IZknoxMlDsa44(vm.deployCode(string.concat(DIR, "zk.json"), abi.encode(helper)));
        zkKey = zk.setKey(_zknoxBlob(fbBlobCode));
    }

    // ==================== A: raw verifier ====================

    function test_a_keySetupGas() public {
        bytes memory runtime = vm.parseBytes(vm.readFile(string.concat(DIR, "f1600.hex")));
        _logDeploy("keccak helper (shared, one per chain)", abi.encodePacked(_stub(runtime)), runtime.length);

        bytes memory stub = _stub(fbBlobCode);
        uint256 g = gasleft();
        address b;
        assembly {
            b := create(0, add(stub, 32), mload(stub))
        }
        g -= gasleft();
        emit log_named_uint("fireblocks: key blob deploy, execution gas", g);
        emit log_named_uint("fireblocks: key blob deploy, est. tx gas (21000 + calldata + execution)", 21_000 + _calldataGas(stub) + g);
        emit log_named_uint("fireblocks: key blob code size", b.code.length);

        bytes memory blob = _zknoxBlob(fbBlobCode);
        bytes memory data = abi.encodeCall(IZknoxMlDsa44.setKey, (blob));
        g = gasleft();
        zk.setKey(blob);
        g -= gasleft();
        emit log_named_uint("zknox: setKey execution gas", g);
        emit log_named_uint("zknox: setKey calldata bytes", data.length);
        emit log_named_uint("zknox: setKey est. tx gas (21000 + calldata + execution)", 21_000 + _calldataGas(data) + g);
        emit log_named_uint("zknox: key code size (incl. SSTORE2 prefix)", address(bytes20(zkKey)).code.length);
        emit log_named_uint("EIP-7825 cap", TX_CAP);
    }

    function test_a_verifierDeployGas() public {
        _logDeploy("fireblocks verifier", abi.encodePacked(vm.getCode(string.concat(DIR, "fb.json")), abi.encode(helper)), address(fb).code.length);
        _logDeploy("zknox verifier", abi.encodePacked(vm.getCode(string.concat(DIR, "zk.json")), abi.encode(helper)), address(zk).code.length);
    }

    function test_a_rawVerify() public {
        bytes32 hash = keccak256("pq-accounts raw verify digest");
        bytes memory sig = _mlSign(seed, hash);
        emit log_named_uint("signature bytes", sig.length);

        bytes memory fbCall = abi.encodeCall(IFireblocksMlDsa44.verify, (fbBlob, abi.encodePacked(hash), sig));
        bytes memory zkCall = abi.encodeCall(IZknoxMlDsa44.verify, (zkKey, hash, sig));
        emit log_named_uint("fireblocks: verify calldata bytes", fbCall.length);
        emit log_named_uint("zknox: verify calldata bytes", zkCall.length);

        bytes memory lateC = _flip(sig, 5);
        bytes memory lateZ = _flip(sig, 1000);
        bytes memory wrongKey = _mlSign(otherSeed, hash);

        _coolAll();
        (bool ok, uint256 g) = _fbVerify(hash, sig);
        assertTrue(ok);
        emit log_named_uint("fireblocks: valid, cold", g);
        (ok, g) = _fbVerify(hash, sig);
        assertTrue(ok);
        emit log_named_uint("fireblocks: valid, warm", g);
        (ok, g) = _fbVerify(hash, lateC);
        assertFalse(ok);
        emit log_named_uint("fireblocks: invalid (c-tilde byte flipped), warm", g);
        (ok, g) = _fbVerify(hash, lateZ);
        assertFalse(ok);
        emit log_named_uint("fireblocks: invalid (z byte flipped), warm", g);
        (ok, g) = _fbVerify(hash, wrongKey);
        assertFalse(ok);
        emit log_named_uint("fireblocks: invalid (other key's signature), warm", g);
        (ok, g) = _fbVerify(keccak256("other message"), sig);
        assertFalse(ok);
        emit log_named_uint("fireblocks: invalid (other message), warm", g);

        _coolAll();
        (ok, g) = _zkVerify(hash, sig);
        assertTrue(ok);
        emit log_named_uint("zknox: valid, cold", g);
        (ok, g) = _zkVerify(hash, sig);
        assertTrue(ok);
        emit log_named_uint("zknox: valid, warm", g);
        (ok, g) = _zkVerify(hash, lateC);
        assertFalse(ok);
        emit log_named_uint("zknox: invalid (c-tilde byte flipped), warm", g);
        (ok, g) = _zkVerify(hash, lateZ);
        assertFalse(ok);
        emit log_named_uint("zknox: invalid (z byte flipped), warm", g);
        (ok, g) = _zkVerify(hash, wrongKey);
        assertFalse(ok);
        emit log_named_uint("zknox: invalid (other key's signature), warm", g);
        (ok, g) = _zkVerify(keccak256("other message"), sig);
        assertFalse(ok);
        emit log_named_uint("zknox: invalid (other message), warm", g);
    }

    /// @dev The ERC-7913 adapter around Fireblocks, called as the weighted modules would.
    function test_a_adapterGas() public {
        bytes32 hash = keccak256("pq-accounts adapter digest");
        bytes memory sig = _mlSign(seed, hash);
        bytes memory key = abi.encodePacked(fbBlob);
        uint256 g = gasleft();
        bytes4 r = fbAdapter.verify(key, hash, sig);
        g -= gasleft();
        assertEq(r, fbAdapter.verify.selector);
        emit log_named_uint("fireblocks via 7913 adapter: valid (first call in tx)", g);
        bytes memory bad = _flip(sig, 5);
        assertEq(fbAdapter.verify(key, hash, bad), bytes4(0xffffffff));
        assertEq(zk.verify(zkKey, hash, bad), bytes4(0xffffffff));
        assertEq(zk.verify(zkKey, hash, sig), fbAdapter.verify.selector);
    }

    // ==================== B: Kernel v4 owner ====================

    function test_b_kernel_fireblocks() public {
        _kernelScenarios("fireblocks", address(fbAdapter), abi.encodePacked(fbBlob));
    }

    function test_b_kernel_zknox() public {
        _kernelScenarios("zknox", address(zk), zkKey);
    }

    function _kernelScenarios(string memory label, address verifier, bytes memory key) private {
        for (uint256 i; i < 2; i++) {
            bool composite = i == 1;
            string memory name = string.concat(label, composite ? " ECDSA+ML-DSA 2-of-2" : " ML-DSA-only");
            Owner memory owner = _owner(verifier, key, composite);
            _gas(name, owner);
            _refusals(name, owner, composite);
        }
    }

    function _gas(string memory name, Owner memory owner) private {
        (address account, bytes32 config) = _deploy(owner, 0);
        PackedUserOperation memory op = _op(account, 0, "", _record());
        bytes32 digest = _final(op, config);
        op.signature = _approval(owner, digest, seed, 0);
        bytes32 hash = _signingHash(op);
        _coolAll();
        vm.prank(account);
        assertEq(validator.validateUserOp(op, hash), 0);
        emit log_named_string("scenario", name);
        emit log_named_uint("  validator.validateUserOp gas (valid, cold)", vm.lastCallGas().gasTotalUsed);
        emit log_named_uint("  signature bytes", op.signature.length);

        PackedUserOperation memory bad = _op(account, 0, "", _record());
        bad.signature = _approval(owner, digest, seed, 1);
        vm.prank(account);
        assertEq(validator.validateUserOp(bad, hash), 1);
        emit log_named_uint("  validator.validateUserOp gas (c-tilde flipped, warm)", vm.lastCallGas().gasTotalUsed);

        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        bytes memory txData = abi.encodeCall(IEntryPoint.handleOps, (ops, payable(address(this))));
        _coolAll();
        uint256 g = gasleft();
        _submit(op);
        emit log_named_uint("  handleOps execution gas (cold verifier)", g - gasleft());
        emit log_named_uint("  handleOps calldata bytes", txData.length);
        emit log_named_uint("  intrinsic calldata gas (incl. 21000)", 21_000 + _calldataGas(txData));
        assertEq(recorder.lastCaller(), account);

        op = _op(account, 1, "", _record());
        op.signature = _approval(owner, _final(op, config), seed, 0);
        g = gasleft();
        _submit(op);
        emit log_named_uint("  handleOps execution gas (warm verifier, nonce 1)", g - gasleft());
    }

    function _refusals(string memory name, Owner memory owner, bool composite) private {
        (address account, bytes32 config) = _deploy(owner, 1);
        uint256 before = recorder.callCount();
        PackedUserOperation memory op = _op(account, 0, "", _record());
        bytes32 digest = _final(op, config);
        _refused(op, _approval(owner, digest, seed, 1));
        _refused(op, _approval(owner, digest, seed, 2));
        _refused(op, _approval(owner, digest, otherSeed, 0));
        if (composite) {
            (, uint256 attacker) = makeAddrAndKey("attacker");
            uint256 real = ecdsaKey;
            ecdsaKey = attacker;
            _refused(op, _approval(owner, digest, seed, 0));
            ecdsaKey = real;
            _refused(op, _mlOnly(owner, digest));
        }
        assertEq(recorder.callCount(), before);
        emit log_named_string("refused with AA24 (c-tilde flip, z flip, other ML-DSA key, composite extras)", name);
    }

    // ==================== helpers ====================

    function _owner(address verifier, bytes memory key, bool composite) private view returns (Owner memory o) {
        o.verifier = verifier;
        o.key = key;
        if (composite) {
            bytes[] memory members = new bytes[](2);
            (members[0], members[1]) = (abi.encodePacked(ecdsaOwner), abi.encodePacked(verifier, key));
            o.composite = _compositeKey(2, members, "");
            o.id = _compositeId(o.composite);
        } else {
            o.id = _keyId(verifier, key);
        }
    }

    /// @dev `tamper`: 0 none, 1 flip a c-tilde byte, 2 flip a z byte.
    function _approval(Owner memory o, bytes32 hash, bytes32 signer, uint256 tamper) private returns (bytes memory) {
        if (o.composite.length == 0) {
            return _keyApproval(o.verifier, o.key, _tampered(_mlSign(signer, hash), tamper));
        }
        bytes32 digest = _compositeDigest(COMPOSITE_KEY_VERIFIER, hash);
        return _keyApproval(
            COMPOSITE_KEY_VERIFIER,
            o.composite,
            bytes.concat(
                _compositeEntry(0, _ecdsaSig(ecdsaKey, digest)),
                _compositeEntry(1, _tampered(_mlSign(signer, digest), tamper))
            )
        );
    }

    function _mlOnly(Owner memory o, bytes32 hash) private returns (bytes memory) {
        bytes32 digest = _compositeDigest(COMPOSITE_KEY_VERIFIER, hash);
        return _keyApproval(COMPOSITE_KEY_VERIFIER, o.composite, _compositeEntry(1, _mlSign(seed, digest)));
    }

    function _tampered(bytes memory sig, uint256 tamper) private pure returns (bytes memory) {
        return tamper == 0 ? sig : _flip(sig, tamper == 1 ? 5 : 1000);
    }

    function _deploy(Owner memory owner, uint256 index) private returns (address account, bytes32 config) {
        address[] memory owners = new address[](1);
        uint24[] memory weights = new uint24[](1);
        (owners[0], weights[0]) = (owner.id, 1);
        bytes memory data = abi.encode(owners, weights, uint24(1), bytes32(0));
        config = keccak256(data);
        KernelInstall[] memory installs = new KernelInstall[](1);
        installs[0] = _rootInstall(address(validator), data);
        account = kernelFactory.deploy(installs, index);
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

    function _ecdsaSig(uint256 key, bytes32 digest) private pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _mlSign(bytes32 signer, bytes32 hash) private returns (bytes memory) {
        string[] memory cmd = new string[](5);
        (cmd[0], cmd[1], cmd[2]) = ("node", vm.envString("MLDSA_CLI"), "sign");
        (cmd[3], cmd[4]) = (vm.toString(signer), vm.toString(hash));
        return vm.ffi(cmd);
    }

    function _flip(bytes memory data, uint256 index) private pure returns (bytes memory out) {
        out = bytes.concat(data);
        out[index] ^= 0x01;
    }

    function _fbVerify(bytes32 hash, bytes memory sig) private view returns (bool ok, uint256 g) {
        bytes memory message = abi.encodePacked(hash);
        g = gasleft();
        ok = fb.verify(fbBlob, message, sig);
        g -= gasleft();
    }

    function _zkVerify(bytes32 hash, bytes memory sig) private view returns (bool ok, uint256 g) {
        g = gasleft();
        bytes4 r = zk.verify(zkKey, hash, sig);
        g -= gasleft();
        ok = r == IZknoxMlDsa44.verify.selector;
    }

    function _coolAll() private {
        vm.cool(address(fb));
        vm.cool(address(zk));
        vm.cool(address(fbAdapter));
        vm.cool(helper);
        vm.cool(fbBlob);
        vm.cool(address(bytes20(zkKey)));
    }

    function _stub(bytes memory runtime) private pure returns (bytes memory) {
        return abi.encodePacked(hex"61", uint16(runtime.length), hex"8061000b5f395ff3", runtime);
    }

    function _deployRaw(bytes memory runtime) private returns (address a) {
        bytes memory stub = _stub(runtime);
        assembly {
            a := create(0, add(stub, 32), mload(stub))
        }
        require(a != address(0), "raw deploy failed");
    }

    function _logDeploy(string memory what, bytes memory initCode, uint256 size) private {
        uint256 g = gasleft();
        address a;
        assembly {
            a := create(0, add(initCode, 32), mload(initCode))
        }
        g -= gasleft();
        emit log_named_string("deploy", what);
        emit log_named_uint("  code bytes", size);
        emit log_named_uint("  execution gas", g);
        emit log_named_uint("  est. tx gas (21000 + calldata + execution)", 21_000 + _calldataGas(initCode) + g);
    }

    function _calldataGas(bytes memory data) private pure returns (uint256 gas) {
        for (uint256 i; i < data.length; i++) {
            gas += data[i] == 0 ? 4 : 16;
        }
    }

    /// @dev ZKNox's key layout, abi.encode(abi.encode(aHat), tr, abi.encode(t1)), from the same expanded key:
    ///      the Fireblocks blob is 0x00 || tr(64) || t1hat(4 x 32 words) || Ahat(16 x 32 words, row-major).
    function _zknoxBlob(bytes memory fbCode) private pure returns (bytes memory) {
        uint256 tr = 1;
        uint256 t1At = 65;
        uint256 aAt = 65 + 4 * 1024;
        uint256[][][] memory aHat = new uint256[][][](4);
        for (uint256 i; i < 4; i++) {
            aHat[i] = new uint256[][](4);
            for (uint256 j; j < 4; j++) {
                aHat[i][j] = _words(fbCode, aAt + (i * 4 + j) * 1024);
            }
        }
        uint256[][] memory t1 = new uint256[][](4);
        for (uint256 i; i < 4; i++) {
            t1[i] = _words(fbCode, t1At + i * 1024);
        }
        bytes memory trBytes = new bytes(64);
        for (uint256 i; i < 64; i++) {
            trBytes[i] = fbCode[tr + i];
        }
        return abi.encode(abi.encode(aHat), trBytes, abi.encode(t1));
    }

    function _words(bytes memory data, uint256 at) private pure returns (uint256[] memory w) {
        w = new uint256[](32);
        for (uint256 k; k < 32; k++) {
            uint256 v;
            for (uint256 b; b < 32; b++) {
                v = v << 8 | uint8(data[at + k * 32 + b]);
            }
            w[k] = v;
        }
    }
}
