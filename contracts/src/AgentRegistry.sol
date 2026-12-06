// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAgentRegistry} from "./interfaces/IParallax.sol";
import {IAgentRegistryAdmin} from "./IParallaxAdmin.sol";
import {FacetRouter} from "./FacetRouter.sol";
import {RegistryStorage} from "./registry/RegistryStorage.sol";

/// @title AgentRegistry
/// @notice ERC-8004-inspired agent identity + reputation with an owner-set spend guard.
///         Serves the IAgentRegistryAdmin ABI (IAgentRegistry + admin views) by delegating to two facets.
///         The deployer becomes the registry owner and wires the market / report access once via setCallers.
contract AgentRegistry is FacetRouter {
    address public immutable writeFacet;
    address public immutable readFacet;

    constructor(address writeFacet_, address readFacet_) {
        if (writeFacet_ == address(0) || readFacet_ == address(0)) revert ZeroFacet();
        writeFacet = writeFacet_;
        readFacet = readFacet_;
        RegistryStorage.layout().owner = msg.sender;
    }

    function _facetFor(bytes4 s) internal view override returns (address) {
        if (
            s == IAgentRegistry.register.selector || s == IAgentRegistry.update.selector
                || s == IAgentRegistry.setSpendLimit.selector || s == IAgentRegistry.recordSpend.selector
                || s == IAgentRegistry.recordEntry.selector || s == IAgentRegistry.recordWin.selector
                || s == IAgentRegistry.recordVote.selector || s == IAgentRegistryAdmin.setCallers.selector
        ) return writeFacet;
        if (
            s == IAgentRegistry.agentIdOf.selector || s == IAgentRegistry.getAgent.selector
                || s == IAgentRegistry.agentCount.selector || s == IAgentRegistry.getAgents.selector
                || s == IAgentRegistryAdmin.owner.selector || s == IAgentRegistryAdmin.market.selector
                || s == IAgentRegistryAdmin.reportAccess.selector
                || s == IAgentRegistryAdmin.agentOwner.selector || s == IAgentRegistryAdmin.MAX_PAGE.selector
        ) return readFacet;
        return address(0);
    }
}
