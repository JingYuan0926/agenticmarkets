// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAgentRegistry, IResearchMarket} from "../interfaces/IParallax.sol";
import {MarketBase, MarketStorage} from "./MarketBase.sol";

/// @notice ResearchMarket facet: submission and vote views.
contract MarketSubmissionViewFacet is MarketBase {
    constructor(IERC20 token_, IAgentRegistry registry_) MarketBase(token_, registry_) {}

    function getSubmissions(uint256 questionId) external view returns (IResearchMarket.Submission[] memory) {
        _knownQuestion(questionId);
        return MarketStorage.layout().submissions[questionId];
    }

    function getVotes(uint256 questionId) external view returns (uint8[][] memory rankings) {
        _knownQuestion(questionId);
        MarketStorage.Layout storage l = MarketStorage.layout();
        uint256 n = l.submissions[questionId].length;
        rankings = new uint8[][](n);
        for (uint256 i; i < n; ++i) {
            rankings[i] = l.rankings[questionId][uint8(i)];
        }
    }
}
