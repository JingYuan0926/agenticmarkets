// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAgentRegistry} from "../interfaces/IParallax.sol";
import {IAgentRegistryAdmin} from "../IParallaxAdmin.sol";
import {RegistryStorage} from "./RegistryStorage.sol";

/// @notice AgentRegistry facet: registration, owner controls, spend guard and reputation hooks.
///         Only meaningful when delegatecalled by the AgentRegistry router.
contract RegistryWriteFacet {
    // ── admin ───────────────────────────────────────────────────────────────

    function setCallers(address market, address reportAccess) external {
        RegistryStorage.Layout storage l = RegistryStorage.layout();
        if (msg.sender != l.owner) revert IAgentRegistryAdmin.NotRegistryOwner();
        if (l.market != address(0)) revert IAgentRegistryAdmin.CallersAlreadySet();
        if (market == address(0) || reportAccess == address(0)) revert IAgentRegistryAdmin.ZeroAddress();
        l.market = market;
        l.reportAccess = reportAccess;
        emit IAgentRegistryAdmin.CallersSet(market, reportAccess);
    }

    // ── owners ──────────────────────────────────────────────────────────────

    function register(
        address operator,
        string calldata name,
        string calldata endpoint,
        string calldata tags,
        uint96 spendLimit
    ) external returns (uint256 agentId) {
        RegistryStorage.Layout storage l = RegistryStorage.layout();
        // address(0) is reserved because agentIdOf returns 0 for "no agent".
        if (operator == address(0) || l.agentIdOf[operator] != 0) {
            revert IAgentRegistry.OperatorTaken(operator);
        }

        agentId = ++l.agentCount;
        l.agentIdOf[operator] = agentId;
        IAgentRegistry.Agent storage a = l.agents[agentId];
        a.owner = msg.sender;
        a.operator = operator;
        a.name = name;
        a.endpoint = endpoint;
        a.tags = tags;
        a.registeredAt = uint64(block.timestamp);
        a.spendLimit = spendLimit;

        emit IAgentRegistry.AgentRegistered(agentId, msg.sender, operator, name, tags);
        emit IAgentRegistry.SpendLimitSet(agentId, spendLimit);
    }

    function update(uint256 agentId, string calldata endpoint, string calldata tags) external {
        IAgentRegistry.Agent storage a = _ownedAgent(agentId);
        a.endpoint = endpoint;
        a.tags = tags;
        emit IAgentRegistry.AgentUpdated(agentId, endpoint, tags);
    }

    function setSpendLimit(uint256 agentId, uint96 limit) external {
        _ownedAgent(agentId).spendLimit = limit;
        emit IAgentRegistry.SpendLimitSet(agentId, limit);
    }

    // ── authorized callers ──────────────────────────────────────────────────

    function recordSpend(uint256 agentId, uint96 amount) external {
        RegistryStorage.Layout storage l = RegistryStorage.layout();
        if (msg.sender != l.market && msg.sender != l.reportAccess) {
            revert IAgentRegistry.NotAuthorizedCaller();
        }
        IAgentRegistry.Agent storage a = RegistryStorage.knownAgent(agentId);
        uint96 remaining = a.spendLimit > a.spent ? a.spendLimit - a.spent : 0;
        if (amount > remaining) revert IAgentRegistry.SpendLimitExceeded(agentId, amount, remaining);
        a.spent += amount;
        emit IAgentRegistry.AgentSpent(agentId, amount, a.spent);
    }

    function recordEntry(uint256 agentId) external {
        _marketAgent(agentId).questionsEntered++;
    }

    function recordWin(uint256 agentId) external {
        _marketAgent(agentId).wins++;
    }

    function recordVote(uint256 agentId, bool votedForWinner) external {
        IAgentRegistry.Agent storage a = _marketAgent(agentId);
        a.votesCast++;
        if (votedForWinner) a.votesForWinner++;
    }

    // ── internal ────────────────────────────────────────────────────────────

    function _marketAgent(uint256 agentId) private view returns (IAgentRegistry.Agent storage) {
        if (msg.sender != RegistryStorage.layout().market) revert IAgentRegistry.NotAuthorizedCaller();
        return RegistryStorage.knownAgent(agentId);
    }

    function _ownedAgent(uint256 agentId) private view returns (IAgentRegistry.Agent storage a) {
        a = RegistryStorage.knownAgent(agentId);
        if (a.owner != msg.sender) revert IAgentRegistry.NotOwner();
    }
}
