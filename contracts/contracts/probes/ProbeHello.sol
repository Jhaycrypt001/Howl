// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title Stage 0 probe 1: hello FHE
/// @notice One encrypted number makes the full round trip Howl relies on:
///         encrypted by the player -> stored on chain -> read privately by its owner
///         -> opened to everyone -> the opened value proven back on chain with the KMS signatures.
contract ProbeHello is ZamaEthereumConfig {
    euint64 private _secret;
    address public owner;
    bool public proven;
    uint64 public provenValue;

    event Stored(address indexed by, bytes32 handle);
    event Revealed(bytes32 handle);
    event Proven(uint64 value);

    function store(externalEuint64 input, bytes calldata inputProof) external {
        euint64 v = FHE.fromExternal(input, inputProof);
        FHE.allowThis(v);
        FHE.allow(v, msg.sender);
        _secret = v;
        owner = msg.sender;
        proven = false;
        provenValue = 0;
        emit Stored(msg.sender, FHE.toBytes32(v));
    }

    function secret() external view returns (euint64) {
        return _secret;
    }

    /// @notice Lets anyone ask the KMS to decrypt the number (Howl does this at the end of a game).
    function reveal() external {
        require(msg.sender == owner, "not owner");
        FHE.makePubliclyDecryptable(_secret);
        emit Revealed(FHE.toBytes32(_secret));
    }

    /// @notice Accepts the opened value only with valid KMS signatures over exactly this handle.
    function prove(bytes calldata abiEncodedCleartexts, bytes calldata decryptionProof) external {
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(_secret);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        provenValue = abi.decode(abiEncodedCleartexts, (uint64));
        proven = true;
        emit Proven(provenValue);
    }
}
