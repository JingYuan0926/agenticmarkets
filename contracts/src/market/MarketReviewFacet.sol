// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAgentRegistry, IResearchMarket} from "../interfaces/IParallax.sol";
import {MarketBase, MarketStorage} from "./MarketBase.sol";

/// @notice ResearchMarket facet: critiques and Borda votes.
contract MarketReviewFacet is MarketBase {
    constructor(IERC20 token_, IAgentRegistry registry_) MarketBase(token_, registry_) {}

    function critique(
        uint256 questionId,
        uint8 targetIndex,
        bytes32 critiqueHash,
        string calldata critiqueURI
    ) external {
        _requirePhase(questionId, IResearchMarket.Phase.Review);
        (uint8 fromIndex,) = _revealedSubmissionOf(questionId, msg.sender);
        MarketStorage.Layout storage l = MarketStorage.layout();
        IResearchMarket.Submission[] storage subs = l.submissions[questionId];
        if (targetIndex >= subs.length || targetIndex == fromIndex || !subs[targetIndex].revealed) {
            revert IResearchMarket.InvalidParams("critique target must be another revealed submission");
        }
        uint8 done = l.critiqued[questionId][fromIndex];
        uint8 bit = uint8(1) << targetIndex;
        if (done & bit != 0) revert IResearchMarket.InvalidParams("already critiqued this submission");
        l.critiqued[questionId][fromIndex] = done | bit;

        IResearchMarket.Critique storage c = l.critiques[questionId].push();
        c.fromIndex = fromIndex;
        c.targetIndex = targetIndex;
        c.critiqueHash = critiqueHash;
        c.critiqueURI = critiqueURI;
        c.at = uint64(block.timestamp);
        emit IResearchMarket.Critiqued(questionId, fromIndex, targetIndex, critiqueHash, critiqueURI);
    }

    function vote(uint256 questionId, uint8[] calldata ranking) external {
        _requirePhase(questionId, IResearchMarket.Phase.Voting);
        (uint8 index, IResearchMarket.Submission storage s) = _revealedSubmissionOf(questionId, msg.sender);
        if (s.voted) revert IResearchMarket.AlreadyVoted();
        MarketStorage.Layout storage l = MarketStorage.layout();
        if (ranking.length + 1 != l.revealedCount[questionId]) revert IResearchMarket.InvalidRanking();

        IResearchMarket.Submission[] storage subs = l.submissions[questionId];
        uint256 seen;
        for (uint256 i; i < ranking.length; ++i) {
            uint8 target = ranking[i];
            if (
                target >= subs.length || target == index || !subs[target].revealed
                    || seen & (1 << target) != 0
            ) {
                revert IResearchMarket.InvalidRanking();
            }
            seen |= 1 << target;
        }
        s.voted = true;
        l.rankings[questionId][index] = ranking;
        emit IResearchMarket.Voted(questionId, index, ranking);
    }
}
