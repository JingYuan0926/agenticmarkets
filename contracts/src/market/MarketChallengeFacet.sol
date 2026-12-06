// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAgentRegistry, IResearchMarket} from "../interfaces/IParallax.sol";
import {MarketBase, MarketStorage} from "./MarketBase.sol";

/// @notice ResearchMarket facet: the funder's single challenge of the vote winner.
contract MarketChallengeFacet is MarketBase {
    constructor(IERC20 token_, IAgentRegistry registry_) MarketBase(token_, registry_) {}

    function challenge(uint256 questionId, bytes32 reasonHash, string calldata reasonURI) external {
        IResearchMarket.Question storage q = _requireFunder(questionId);
        IResearchMarket.Phase phase = _phase(q);
        if (phase == IResearchMarket.Phase.Challenged) revert IResearchMarket.AlreadyChallenged();
        if (phase != IResearchMarket.Phase.Signoff) {
            revert IResearchMarket.WrongPhase(IResearchMarket.Phase.Signoff, phase);
        }
        if (block.timestamp >= q.params.signoffDeadline) {
            revert IResearchMarket.InvalidParams("signoff deadline has passed");
        }
        if (MarketStorage.layout().revealedCount[questionId] == 0) {
            revert IResearchMarket.InvalidParams("no revealed submission to challenge");
        }

        (, uint8 leader) = _tally(questionId);
        uint64 correctionDeadline = uint64(block.timestamp) + q.params.correctionWindow;
        q.challenged = true;
        q.winnerIndex = leader;
        q.correctionDeadline = correctionDeadline;
        q.challengeHash = reasonHash;
        q.challengeURI = reasonURI;
        emit IResearchMarket.Challenged(questionId, leader, reasonHash, reasonURI, correctionDeadline);
    }
}
