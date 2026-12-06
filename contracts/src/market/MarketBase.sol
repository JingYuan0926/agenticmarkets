// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAgentRegistry, IResearchMarket} from "../interfaces/IParallax.sol";
import {IAgentRegistryAdmin} from "../IParallaxAdmin.sol";

/// @notice Namespaced (ERC-7201) storage shared by the ResearchMarket router and its facets.
library MarketStorage {
    /// @custom:storage-location erc7201:parallax.market
    struct Layout {
        uint256 questionCount;
        mapping(uint256 => IResearchMarket.Question) questions;
        mapping(uint256 => IResearchMarket.Submission[]) submissions;
        mapping(uint256 => IResearchMarket.Critique[]) critiques;
        /// questionId → submission index → ranking it voted (best first)
        mapping(uint256 => mapping(uint8 => uint8[])) rankings;
        /// questionId → submission index → agent owner (registry owners are immutable, so cached at commit)
        mapping(uint256 => mapping(uint8 => address)) ownerOf;
        /// questionId → operator → submission index + 1 (0 = not entered)
        mapping(uint256 => mapping(address => uint8)) indexPlusOne;
        /// questionId → critic index → bitmask of targets already critiqued
        mapping(uint256 => mapping(uint8 => uint8)) critiqued;
        mapping(uint256 => uint8) revealedCount;
    }

    // keccak256(abi.encode(uint256(keccak256("parallax.market")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant LOCATION = 0xfd6b1dd0b5520b988fafbc6aea39b3785b35d66a11f09d8e79b285209bd02200;

    function layout() internal pure returns (Layout storage l) {
        assembly {
            l.slot := LOCATION
        }
    }
}

/// @notice Shared plumbing for the ResearchMarket facets. Facets are only meaningful when delegatecalled
///         by the ResearchMarket router; each carries the token / registry addresses as immutables.
abstract contract MarketBase {
    uint256 internal constant MAX_VERDICT_BYTES = 280;
    uint16 internal constant MAX_CONFIDENCE_BPS = 10_000;

    IERC20 internal immutable TOKEN;
    IAgentRegistryAdmin internal immutable REGISTRY;

    constructor(IERC20 token_, IAgentRegistry registry_) {
        TOKEN = token_;
        REGISTRY = IAgentRegistryAdmin(address(registry_));
    }

    function _knownQuestion(uint256 questionId) internal view returns (IResearchMarket.Question storage) {
        MarketStorage.Layout storage l = MarketStorage.layout();
        if (questionId == 0 || questionId > l.questionCount) {
            revert IResearchMarket.UnknownQuestion(questionId);
        }
        return l.questions[questionId];
    }

    function _phase(IResearchMarket.Question storage q) internal view returns (IResearchMarket.Phase) {
        if (q.cancelled) return IResearchMarket.Phase.Cancelled;
        if (q.finalized) return IResearchMarket.Phase.Finalized;
        if (q.challenged) return IResearchMarket.Phase.Challenged;
        uint256 t = block.timestamp;
        if (t < q.params.commitDeadline) return IResearchMarket.Phase.Commit;
        if (t < q.params.revealDeadline) return IResearchMarket.Phase.Reveal;
        if (t < q.params.reviewDeadline) return IResearchMarket.Phase.Review;
        if (t < q.params.voteDeadline) return IResearchMarket.Phase.Voting;
        return IResearchMarket.Phase.Signoff;
    }

    function _requirePhase(uint256 questionId, IResearchMarket.Phase expected)
        internal
        view
        returns (IResearchMarket.Question storage q)
    {
        q = _knownQuestion(questionId);
        IResearchMarket.Phase actual = _phase(q);
        if (actual != expected) revert IResearchMarket.WrongPhase(expected, actual);
    }

    function _requireFunder(uint256 questionId) internal view returns (IResearchMarket.Question storage q) {
        q = _knownQuestion(questionId);
        if (msg.sender != q.funder) revert IResearchMarket.NotFunder();
    }

    function _submissionOf(uint256 questionId, address operator)
        internal
        view
        returns (uint8 index, IResearchMarket.Submission storage s)
    {
        MarketStorage.Layout storage l = MarketStorage.layout();
        uint8 slot = l.indexPlusOne[questionId][operator];
        if (slot == 0) revert IResearchMarket.NotParticipant(operator);
        index = slot - 1;
        s = l.submissions[questionId][index];
    }

    function _revealedSubmissionOf(uint256 questionId, address operator)
        internal
        view
        returns (uint8 index, IResearchMarket.Submission storage s)
    {
        (index, s) = _submissionOf(questionId, operator);
        if (!s.revealed) revert IResearchMarket.NotParticipant(operator);
    }

    function _writeReport(
        IResearchMarket.Submission storage s,
        bytes32 reportHash,
        string calldata reportURI,
        string calldata verdict,
        uint16 confidenceBps
    ) internal {
        if (bytes(verdict).length > MAX_VERDICT_BYTES) {
            revert IResearchMarket.InvalidParams("verdict exceeds 280 bytes");
        }
        if (confidenceBps > MAX_CONFIDENCE_BPS) {
            revert IResearchMarket.InvalidParams("confidenceBps must be <= 10000");
        }
        s.reportHash = reportHash;
        s.reportURI = reportURI;
        s.verdict = verdict;
        s.confidenceBps = confidenceBps;
    }

    /// @dev Borda: in a ranking of m entries, position p (0-based) earns m - p points. Ties → lowest index.
    ///      The leader is always a revealed submission (0 when none is revealed).
    function _tally(uint256 questionId) internal view returns (uint256[] memory scores, uint8 leader) {
        MarketStorage.Layout storage l = MarketStorage.layout();
        IResearchMarket.Submission[] storage subs = l.submissions[questionId];
        uint256 n = subs.length;
        scores = new uint256[](n);
        for (uint256 v; v < n; ++v) {
            uint8[] storage ranking = l.rankings[questionId][uint8(v)];
            uint256 m = ranking.length;
            for (uint256 p; p < m; ++p) {
                scores[ranking[p]] += m - p;
            }
        }
        bool found;
        for (uint256 i; i < n; ++i) {
            if (subs[i].revealed && (!found || scores[i] > scores[leader])) {
                leader = uint8(i);
                found = true;
            }
        }
    }
}
