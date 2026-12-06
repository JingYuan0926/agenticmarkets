// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IAgentRegistry, IResearchMarket} from "../interfaces/IParallax.sol";
import {MarketBase, MarketStorage} from "./MarketBase.sol";

/// @notice ResearchMarket facet: agents commit (pulling the entry stake); funders cancel before any commit.
contract MarketCommitFacet is MarketBase, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    constructor(IERC20 token_, IAgentRegistry registry_) MarketBase(token_, registry_) {}

    function commit(uint256 questionId, bytes32 commitment) external nonReentrant returns (uint8 index) {
        IResearchMarket.Question storage q = _requirePhase(questionId, IResearchMarket.Phase.Commit);
        MarketStorage.Layout storage l = MarketStorage.layout();
        uint256 agentId = REGISTRY.agentIdOf(msg.sender);
        if (agentId == 0) revert IResearchMarket.NotRegisteredAgent(msg.sender);
        if (l.indexPlusOne[questionId][msg.sender] != 0) revert IResearchMarket.AlreadyEntered(agentId);
        if (q.submissionCount >= q.params.maxAgents) revert IResearchMarket.QuestionFull();
        if (commitment == bytes32(0)) revert IResearchMarket.InvalidParams("commitment is empty");

        index = q.submissionCount++;
        l.indexPlusOne[questionId][msg.sender] = index + 1;
        l.ownerOf[questionId][index] = REGISTRY.agentOwner(agentId);
        IResearchMarket.Submission storage s = l.submissions[questionId].push();
        s.agentId = agentId;
        s.operator = msg.sender;
        s.commitment = commitment;
        s.committedAt = uint64(block.timestamp);
        emit IResearchMarket.Committed(questionId, index, agentId, commitment);

        uint96 stake = q.params.entryStake;
        REGISTRY.recordEntry(agentId);
        if (stake != 0) {
            REGISTRY.recordSpend(agentId, stake);
            TOKEN.safeTransferFrom(msg.sender, address(this), stake);
        }
    }

    function cancel(uint256 questionId) external nonReentrant {
        IResearchMarket.Question storage q = _requireFunder(questionId);
        IResearchMarket.Phase phase = _phase(q);
        if (phase == IResearchMarket.Phase.Finalized || phase == IResearchMarket.Phase.Cancelled) {
            revert IResearchMarket.WrongPhase(IResearchMarket.Phase.Commit, phase);
        }
        if (q.submissionCount != 0) revert IResearchMarket.InvalidParams("agents have already committed");
        q.cancelled = true;
        emit IResearchMarket.Cancelled(questionId, q.params.bounty);
        TOKEN.safeTransfer(q.funder, q.params.bounty);
    }
}
