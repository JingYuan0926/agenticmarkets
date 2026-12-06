// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAgentRegistry, IResearchMarket} from "../interfaces/IParallax.sol";
import {MarketBase, MarketStorage} from "./MarketBase.sol";

/// @notice ResearchMarket facet: scalar views (phase, tally, participation, wiring, access info).
contract MarketQueryFacet is MarketBase {
    constructor(IERC20 token_, IAgentRegistry registry_) MarketBase(token_, registry_) {}

    function questionCount() external view returns (uint256) {
        return MarketStorage.layout().questionCount;
    }

    function currentPhase(uint256 questionId) external view returns (IResearchMarket.Phase) {
        return _phase(_knownQuestion(questionId));
    }

    function tally(uint256 questionId) external view returns (uint256[] memory scores, uint8 leader) {
        _knownQuestion(questionId);
        return _tally(questionId);
    }

    function isParticipant(uint256 questionId, address account) external view returns (bool) {
        IResearchMarket.Question storage q = _knownQuestion(questionId);
        if (account == q.funder) return true;
        MarketStorage.Layout storage l = MarketStorage.layout();
        IResearchMarket.Submission[] storage subs = l.submissions[questionId];
        uint256 n = subs.length;
        for (uint256 i; i < n; ++i) {
            if (
                subs[i].revealed
                    && (subs[i].operator == account || l.ownerOf[questionId][uint8(i)] == account)
            ) {
                return true;
            }
        }
        return false;
    }

    function commitmentFor(uint256 questionId, uint256 agentId, bytes32 reportHash, bytes32 salt)
        external
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(questionId, agentId, reportHash, salt));
    }

    function registry() external view returns (IAgentRegistry) {
        return REGISTRY;
    }

    function token() external view returns (address) {
        return address(TOKEN);
    }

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
        )
    {
        IResearchMarket.Question storage q = _knownQuestion(questionId);
        funder = q.funder;
        bounty = q.params.bounty;
        finalizedAt = q.finalizedAt;
        finalized = q.finalized;
        if (finalized) winnerOwner = MarketStorage.layout().ownerOf[questionId][q.winnerIndex];
        terms = q.params.access;
    }
}
