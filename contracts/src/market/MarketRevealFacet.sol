// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAgentRegistry, IResearchMarket} from "../interfaces/IParallax.sol";
import {MarketBase, MarketStorage} from "./MarketBase.sol";

/// @notice ResearchMarket facet: reveal, revise and the winner's challenge response (all write a report).
contract MarketRevealFacet is MarketBase {
    constructor(IERC20 token_, IAgentRegistry registry_) MarketBase(token_, registry_) {}

    function reveal(
        uint256 questionId,
        bytes32 reportHash,
        bytes32 salt,
        string calldata reportURI,
        string calldata verdict,
        uint16 confidenceBps
    ) external {
        _requirePhase(questionId, IResearchMarket.Phase.Reveal);
        (uint8 index, IResearchMarket.Submission storage s) = _submissionOf(questionId, msg.sender);
        if (s.revealed) revert IResearchMarket.InvalidParams("already revealed");
        if (keccak256(abi.encode(questionId, s.agentId, reportHash, salt)) != s.commitment) {
            revert IResearchMarket.BadReveal();
        }
        _writeReport(s, reportHash, reportURI, verdict, confidenceBps);
        s.revealed = true;
        s.revealedAt = uint64(block.timestamp);
        MarketStorage.layout().revealedCount[questionId]++;
        emit IResearchMarket.Revealed(questionId, index, reportHash, reportURI, verdict, confidenceBps);
    }

    function revise(
        uint256 questionId,
        bytes32 reportHash,
        string calldata reportURI,
        string calldata verdict,
        uint16 confidenceBps
    ) external {
        _requirePhase(questionId, IResearchMarket.Phase.Review);
        (uint8 index, IResearchMarket.Submission storage s) = _revealedSubmissionOf(questionId, msg.sender);
        _writeReport(s, reportHash, reportURI, verdict, confidenceBps);
        s.revisions++;
        emit IResearchMarket.Revised(questionId, index, reportHash, reportURI, verdict, confidenceBps);
    }

    function respondToChallenge(
        uint256 questionId,
        bytes32 reportHash,
        string calldata reportURI,
        string calldata verdict
    ) external {
        IResearchMarket.Question storage q = _requirePhase(questionId, IResearchMarket.Phase.Challenged);
        if (block.timestamp >= q.correctionDeadline) {
            revert IResearchMarket.InvalidParams("correction window has closed");
        }
        uint8 winner = q.winnerIndex;
        IResearchMarket.Submission storage s = MarketStorage.layout().submissions[questionId][winner];
        if (msg.sender != s.operator) revert IResearchMarket.NotWinner();
        _writeReport(s, reportHash, reportURI, verdict, s.confidenceBps);
        s.revisions++;
        emit IResearchMarket.ChallengeResponded(questionId, winner, reportHash, reportURI, verdict);
    }
}
