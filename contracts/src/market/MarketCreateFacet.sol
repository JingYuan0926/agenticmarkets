// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IAgentRegistry, IResearchMarket, MAX_AGENTS} from "../interfaces/IParallax.sol";
import {MarketBase, MarketStorage} from "./MarketBase.sol";

/// @notice ResearchMarket facet: question creation (validates params, escrows the bounty).
contract MarketCreateFacet is MarketBase, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    constructor(IERC20 token_, IAgentRegistry registry_) MarketBase(token_, registry_) {}

    function createQuestion(IResearchMarket.QuestionParams calldata params)
        external
        nonReentrant
        returns (uint256 questionId)
    {
        _validateParams(params);
        MarketStorage.Layout storage l = MarketStorage.layout();
        questionId = ++l.questionCount;
        IResearchMarket.Question storage q = l.questions[questionId];
        q.params = params;
        q.funder = msg.sender;
        q.createdAt = uint64(block.timestamp);
        emit IResearchMarket.QuestionCreated(
            questionId, msg.sender, params.bounty, params.question, params.tags
        );
        TOKEN.safeTransferFrom(msg.sender, address(this), params.bounty);
    }

    function _validateParams(IResearchMarket.QuestionParams calldata p) private view {
        if (bytes(p.question).length == 0) _invalid("question is empty");
        if (p.bounty == 0) _invalid("bounty must be > 0");
        if (p.maxAgents == 0 || p.maxAgents > MAX_AGENTS) _invalid("maxAgents must be 1..8");
        if (p.commitDeadline <= block.timestamp) _invalid("commitDeadline not in the future");
        if (p.revealDeadline <= p.commitDeadline) _invalid("revealDeadline <= commitDeadline");
        if (p.reviewDeadline <= p.revealDeadline) _invalid("reviewDeadline <= revealDeadline");
        if (p.voteDeadline <= p.reviewDeadline) _invalid("voteDeadline <= reviewDeadline");
        if (p.signoffDeadline <= p.voteDeadline) _invalid("signoffDeadline <= voteDeadline");
        if (p.correctionWindow == 0) _invalid("correctionWindow must be > 0");
        if (p.access.floorPrice > p.access.startPrice) _invalid("floorPrice > startPrice");
        if (p.access.decayBps > 10_000) _invalid("decayBps > 10000");
        if (p.access.decayBps != 0 && p.access.stepSeconds == 0) _invalid("stepSeconds is 0 with decay");
    }

    function _invalid(string memory reason) private pure {
        revert IResearchMarket.InvalidParams(reason);
    }
}
