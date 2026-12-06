// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAgentRegistry, IResearchMarket} from "../interfaces/IParallax.sol";
import {MarketBase, MarketStorage} from "./MarketBase.sol";

/// @notice ResearchMarket facet: question and critique views.
contract MarketQuestionViewFacet is MarketBase {
    constructor(IERC20 token_, IAgentRegistry registry_) MarketBase(token_, registry_) {}

    function getQuestion(uint256 questionId) external view returns (IResearchMarket.Question memory) {
        return _knownQuestion(questionId);
    }

    function getCritiques(uint256 questionId) external view returns (IResearchMarket.Critique[] memory) {
        _knownQuestion(questionId);
        return MarketStorage.layout().critiques[questionId];
    }
}
