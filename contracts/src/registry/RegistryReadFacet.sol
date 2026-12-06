// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAgentRegistry} from "../interfaces/IParallax.sol";
import {RegistryStorage} from "./RegistryStorage.sol";

/// @notice AgentRegistry facet: read-only views. Only meaningful when delegatecalled by the router.
contract RegistryReadFacet {
    uint256 public constant MAX_PAGE = 50;

    function owner() external view returns (address) {
        return RegistryStorage.layout().owner;
    }

    function market() external view returns (address) {
        return RegistryStorage.layout().market;
    }

    function reportAccess() external view returns (address) {
        return RegistryStorage.layout().reportAccess;
    }

    function agentIdOf(address operator) external view returns (uint256) {
        return RegistryStorage.layout().agentIdOf[operator];
    }

    function agentCount() external view returns (uint256) {
        return RegistryStorage.layout().agentCount;
    }

    function getAgent(uint256 agentId) external view returns (IAgentRegistry.Agent memory) {
        return RegistryStorage.knownAgent(agentId);
    }

    function agentOwner(uint256 agentId) external view returns (address) {
        return RegistryStorage.knownAgent(agentId).owner;
    }

    /// @dev `limit` is clamped to MAX_PAGE; an offset past the end returns empty arrays.
    function getAgents(uint256 offset, uint256 limit)
        external
        view
        returns (IAgentRegistry.Agent[] memory agents, uint256[] memory ids)
    {
        RegistryStorage.Layout storage l = RegistryStorage.layout();
        uint256 total = l.agentCount;
        if (limit > MAX_PAGE) limit = MAX_PAGE;
        uint256 n = offset >= total ? 0 : total - offset;
        if (n > limit) n = limit;
        agents = new IAgentRegistry.Agent[](n);
        ids = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            uint256 id = offset + i + 1;
            ids[i] = id;
            agents[i] = l.agents[id];
        }
    }
}
