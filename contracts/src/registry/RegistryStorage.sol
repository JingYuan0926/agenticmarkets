// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAgentRegistry} from "../interfaces/IParallax.sol";

/// @notice Namespaced (ERC-7201) storage shared by the AgentRegistry router and its facets.
library RegistryStorage {
    /// @custom:storage-location erc7201:parallax.registry
    struct Layout {
        address owner;
        address market;
        address reportAccess;
        uint256 agentCount;
        mapping(uint256 => IAgentRegistry.Agent) agents;
        mapping(address => uint256) agentIdOf;
    }

    // keccak256(abi.encode(uint256(keccak256("parallax.registry")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant LOCATION = 0x8d0deb8a6b04b1f7d6d978912e11a0960ef1ff2f568c973bd6a3ed4c7556fd00;

    function layout() internal pure returns (Layout storage l) {
        assembly {
            l.slot := LOCATION
        }
    }

    function knownAgent(uint256 agentId) internal view returns (IAgentRegistry.Agent storage a) {
        Layout storage l = layout();
        if (agentId == 0 || agentId > l.agentCount) revert IAgentRegistry.UnknownAgent(agentId);
        a = l.agents[agentId];
    }
}
