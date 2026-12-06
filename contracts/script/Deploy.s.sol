// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {ParallaxDeploy, ParallaxContracts} from "./ParallaxDeploy.sol";

/// @notice Deploys Parallax to an EVM network (local anvil). Tachi signet uses scripts/parallax/deploy.ts,
///         which follows the same sequence documented in ParallaxDeploy.
///         forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --private-key <key>
contract Deploy is Script {
    function run() external returns (ParallaxContracts memory c) {
        vm.startBroadcast();
        c = ParallaxDeploy.deployAll();
        vm.stopBroadcast();

        console2.log("pusd", address(c.pusd));
        console2.log("registry", address(c.registry));
        console2.log("market", address(c.market));
        console2.log("access", address(c.access));
    }
}
