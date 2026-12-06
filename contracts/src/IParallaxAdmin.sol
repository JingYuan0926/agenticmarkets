// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAgentRegistry, IResearchMarket} from "./interfaces/IParallax.sol";

/*
 * Concrete additions on top of IParallax.sol. The registry and the market are deployed as small
 * routers that delegatecall into facets, because Tachi's 1,000,000 gas cap per transaction also
 * bounds contract creation (code deposit costs 200 gas/byte → roughly 4 KB of runtime code per
 * deploy). These interfaces describe the full ABI served at the router addresses.
 */

/// @notice Full ABI served by the AgentRegistry router.
interface IAgentRegistryAdmin is IAgentRegistry {
    event CallersSet(address market, address reportAccess);

    error CallersAlreadySet();
    error ZeroAddress();
    error NotRegistryOwner();

    /// @notice One-time wiring (registry owner only) of the contracts allowed to charge spend / record reputation.
    function setCallers(address market, address reportAccess) external;
    /// @notice The deployer of the registry router.
    function owner() external view returns (address);
    function market() external view returns (address);
    function reportAccess() external view returns (address);
    /// @notice Cheap owner lookup (avoids copying the agent's strings).
    function agentOwner(uint256 agentId) external view returns (address);
    /// @notice Largest page getAgents returns.
    function MAX_PAGE() external view returns (uint256);
}

/// @notice Full ABI served by the ResearchMarket router.
interface IResearchMarketAdmin is IResearchMarket {
    /// @notice Lean view for ReportAccess (avoids copying the question's strings on every purchase).
    /// @return funder question funder
    /// @return bounty escrowed bounty
    /// @return finalizedAt 0 until finalized
    /// @return finalized true once the winner was paid (false for cancelled questions)
    /// @return winnerOwner owner of the winning agent (zero until finalized)
    /// @return terms reader access terms
    function accessInfo(uint256 questionId)
        external
        view
        returns (
            address funder,
            uint96 bounty,
            uint64 finalizedAt,
            bool finalized,
            address winnerOwner,
            IResearchMarket.AccessTerms memory terms
        );
}

/// @notice Raised by the routers for selectors no facet serves.
interface IFacetRouter {
    error UnknownSelector(bytes4 selector);
    error ZeroFacet();
}
