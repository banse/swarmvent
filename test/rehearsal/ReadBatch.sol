// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// The production adapter uses only Multicall3's aggregate3 read interface.
contract ReadBatch {
    struct Call3 {
        address target;
        bool allowFailure;
        bytes callData;
    }

    struct Result {
        bool success;
        bytes returnData;
    }

    function aggregate3(Call3[] calldata calls) external view returns (Result[] memory results) {
        results = new Result[](calls.length);
        for (uint256 i; i < calls.length; ++i) {
            (bool ok, bytes memory output) = calls[i].target.staticcall(calls[i].callData);
            require(ok || calls[i].allowFailure, "batch read failed");
            results[i] = Result(ok, output);
        }
    }
}
