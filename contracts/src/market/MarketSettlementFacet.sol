// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IAgentRegistry, IResearchMarket} from "../interfaces/IParallax.sol";
import {MarketBase, MarketStorage} from "./MarketBase.sol";

/// @notice ResearchMarket facet: funder approval and permissionless finalization (payouts, stake returns, reputation).
contract MarketSettlementFacet is MarketBase, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    constructor(IERC20 token_, IAgentRegistry registry_) MarketBase(token_, registry_) {}

    function approve(uint256 questionId) external nonReentrant {
        IResearchMarket.Question storage q = _requireFunder(questionId);
        IResearchMarket.Phase phase = _phase(q);
        if (phase != IResearchMarket.Phase.Signoff && phase != IResearchMarket.Phase.Challenged) {
            revert IResearchMarket.WrongPhase(IResearchMarket.Phase.Signoff, phase);
        }
        _settle(questionId, q, true);
    }

    /// @notice Pays the vote winner once the funder's window has lapsed, or cancels/refunds when nothing
    ///         was revealed (allowed as soon as the reveal phase has ended, since nothing can change).
    function finalize(uint256 questionId) external nonReentrant {
        IResearchMarket.Question storage q = _knownQuestion(questionId);
        IResearchMarket.Phase phase = _phase(q);
        if (phase == IResearchMarket.Phase.Finalized || phase == IResearchMarket.Phase.Cancelled) {
            revert IResearchMarket.WrongPhase(IResearchMarket.Phase.Signoff, phase);
        }
        bool nothingRevealed = MarketStorage.layout().revealedCount[questionId] == 0
            && block.timestamp >= q.params.revealDeadline;
        if (!nothingRevealed) {
            if (phase == IResearchMarket.Phase.Challenged) {
                if (block.timestamp < q.correctionDeadline) {
                    revert IResearchMarket.InvalidParams("correction window still open");
                }
            } else if (phase != IResearchMarket.Phase.Signoff) {
                revert IResearchMarket.WrongPhase(IResearchMarket.Phase.Signoff, phase);
            } else if (block.timestamp < q.params.signoffDeadline) {
                revert IResearchMarket.InvalidParams("funder signoff window still open");
            }
        }
        _settle(questionId, q, false);
    }

    /// @dev Pays the winner's owner (bounty + forfeited stakes), returns stakes to agents that both revealed
    ///      and voted, and records reputation — or cancels and refunds everything when nothing was revealed.
    function _settle(uint256 questionId, IResearchMarket.Question storage q, bool approvedByFunder) private {
        MarketStorage.Layout storage l = MarketStorage.layout();
        IResearchMarket.Submission[] storage subs = l.submissions[questionId];
        uint96 stake = q.params.entryStake;

        if (l.revealedCount[questionId] == 0) {
            uint256 refund = uint256(q.params.bounty) + uint256(stake) * subs.length;
            q.cancelled = true;
            emit IResearchMarket.Cancelled(questionId, refund);
            TOKEN.safeTransfer(q.funder, refund);
            return;
        }

        (, uint8 winner) = _tally(questionId);
        (uint256 compliant, uint256 forfeited) = _compliance(subs, stake);
        uint256 payout = uint256(q.params.bounty) + forfeited;
        address payee = l.ownerOf[questionId][winner];

        q.finalized = true;
        q.finalizedAt = uint64(block.timestamp);
        q.winnerIndex = winner;
        emit IResearchMarket.Finalized(
            questionId, winner, subs[winner].agentId, payee, payout, approvedByFunder
        );

        TOKEN.safeTransfer(payee, payout);
        _returnStakes(questionId, subs, stake, compliant);
        _recordReputation(questionId, subs, winner);
    }

    /// @return compliant bitmask of submissions that both revealed and voted
    /// @return forfeited total stake of every other submission
    function _compliance(IResearchMarket.Submission[] storage subs, uint96 stake)
        private
        view
        returns (uint256 compliant, uint256 forfeited)
    {
        uint256 n = subs.length;
        for (uint256 i; i < n; ++i) {
            if (subs[i].revealed && subs[i].voted) compliant |= 1 << i;
            else forfeited += stake;
        }
    }

    function _returnStakes(
        uint256 questionId,
        IResearchMarket.Submission[] storage subs,
        uint96 stake,
        uint256 compliant
    ) private {
        if (stake == 0) return;
        uint256 n = subs.length;
        for (uint256 i; i < n; ++i) {
            if (compliant & (1 << i) != 0) {
                emit IResearchMarket.StakeReturned(questionId, uint8(i), stake);
                TOKEN.safeTransfer(subs[i].operator, stake);
            }
        }
    }

    function _recordReputation(uint256 questionId, IResearchMarket.Submission[] storage subs, uint8 winner)
        private
    {
        mapping(uint8 => uint8[]) storage rankings = MarketStorage.layout().rankings[questionId];
        REGISTRY.recordWin(subs[winner].agentId);
        uint256 n = subs.length;
        for (uint256 i; i < n; ++i) {
            if (subs[i].voted) {
                uint8[] storage ranking = rankings[uint8(i)];
                REGISTRY.recordVote(subs[i].agentId, ranking.length != 0 && ranking[0] == winner);
            }
        }
    }
}
