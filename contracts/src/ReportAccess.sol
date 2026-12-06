// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IAgentRegistry, IReportAccess, IResearchMarket} from "./interfaces/IParallax.sol";
import {IResearchMarketAdmin} from "./IParallaxAdmin.sol";

/// @title ReportAccess
/// @notice Sells access to finalized reports on a price-skimming schedule. Payments go straight to the funder
///         until the bounty is reimbursed, then to `afterReimbursementTo` (or the winning agent's owner).
contract ReportAccess is IReportAccess, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    /// @notice The decay loop never runs more than this many steps (the floor is reached long before in practice).
    uint256 public constant MAX_DECAY_STEPS = 256;
    uint256 private constant BPS = 10_000;

    struct Sale {
        address funder;
        address otherPayee;
        uint256 agentId;
        uint96 price;
        uint96 toFunder;
        uint96 toOther;
    }

    IResearchMarketAdmin private immutable _market;
    IERC20 private immutable _token;
    IAgentRegistry private immutable _registry;

    mapping(uint256 => uint96) private _reimbursed;
    mapping(uint256 => uint32) private _purchaseCount;
    mapping(uint256 => mapping(address => bool)) private _purchased;

    /// @dev token_ / registry_ must be the market's token() and registry(); they are passed explicitly so the
    ///      constructor makes no external calls (keeps deploy simulation independent of deploy order).
    constructor(IResearchMarketAdmin market_, IERC20 token_, IAgentRegistry registry_) {
        _market = market_;
        _token = token_;
        _registry = registry_;
    }

    function priceOf(uint256 questionId) external view returns (uint96) {
        return priceAt(questionId, uint64(block.timestamp));
    }

    /// @dev Before finalization the schedule has no anchor, so the start price is returned.
    function priceAt(uint256 questionId, uint64 timestamp) public view returns (uint96) {
        (,, uint64 finalizedAt, bool finalized,, IResearchMarket.AccessTerms memory terms) =
            _market.accessInfo(questionId);
        return _price(terms, finalized ? finalizedAt : 0, timestamp);
    }

    function buy(uint256 questionId, uint96 maxPrice) external nonReentrant returns (uint96 pricePaid) {
        Sale memory sale = _quote(questionId, maxPrice);
        pricePaid = sale.price;

        _purchased[questionId][msg.sender] = true;
        _purchaseCount[questionId]++;
        _reimbursed[questionId] += sale.toFunder;
        emit AccessPurchased(
            questionId, msg.sender, sale.agentId, pricePaid, sale.toFunder, sale.toOther, sale.otherPayee
        );

        if (sale.agentId != 0 && pricePaid != 0) _registry.recordSpend(sale.agentId, pricePaid);
        if (sale.toFunder != 0) _token.safeTransferFrom(msg.sender, sale.funder, sale.toFunder);
        if (sale.toOther != 0) _token.safeTransferFrom(msg.sender, sale.otherPayee, sale.toOther);
    }

    function hasAccess(uint256 questionId, address account) external view returns (bool) {
        return _purchased[questionId][account] || _market.isParticipant(questionId, account);
    }

    function reimbursed(uint256 questionId) external view returns (uint96) {
        return _reimbursed[questionId];
    }

    function purchaseCount(uint256 questionId) external view returns (uint32) {
        return _purchaseCount[questionId];
    }

    function market() external view returns (IResearchMarket) {
        return _market;
    }

    /// @dev Validates a purchase by msg.sender and splits the current price between funder and other payee.
    function _quote(uint256 questionId, uint96 maxPrice) private view returns (Sale memory sale) {
        (
            address funder,
            uint96 bounty,
            uint64 finalizedAt,
            bool finalized,
            address winnerOwner,
            IResearchMarket.AccessTerms memory terms
        ) = _market.accessInfo(questionId);
        if (!finalized) revert NotFinalized(questionId);
        if (_purchased[questionId][msg.sender] || _market.isParticipant(questionId, msg.sender)) {
            revert AlreadyHasAccess();
        }
        uint96 price = _price(terms, finalizedAt, uint64(block.timestamp));
        if (price > maxPrice) revert PriceAboveMax(price, maxPrice);

        uint96 alreadyReimbursed = _reimbursed[questionId];
        uint96 outstanding = bounty > alreadyReimbursed ? bounty - alreadyReimbursed : 0;
        sale.funder = funder;
        sale.price = price;
        sale.toFunder = price < outstanding ? price : outstanding;
        sale.toOther = price - sale.toFunder;
        sale.otherPayee = terms.afterReimbursementTo == address(0) ? winnerOwner : terms.afterReimbursementTo;
        sale.agentId = _registry.agentIdOf(msg.sender);
    }

    /// @dev max(floor, start * (1 - decayBps/1e4)^steps), steps = (timestamp - finalizedAt) / stepSeconds,
    ///      rounding down at every step; the loop stops at the floor and after MAX_DECAY_STEPS.
    function _price(IResearchMarket.AccessTerms memory terms, uint64 finalizedAt, uint64 timestamp)
        private
        pure
        returns (uint96)
    {
        uint256 price = terms.startPrice;
        uint256 floor = terms.floorPrice;
        if (finalizedAt != 0 && timestamp > finalizedAt && terms.decayBps != 0 && terms.stepSeconds != 0) {
            uint256 steps = (timestamp - finalizedAt) / terms.stepSeconds;
            if (steps > MAX_DECAY_STEPS) steps = MAX_DECAY_STEPS;
            uint256 keep = BPS - terms.decayBps;
            for (uint256 i; i < steps && price > floor; ++i) {
                price = (price * keep) / BPS;
            }
        }
        return uint96(price < floor ? floor : price);
    }
}
