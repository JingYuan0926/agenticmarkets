// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ParallaxBase} from "./ParallaxBase.sol";
import {IAgentRegistry, IReportAccess, IResearchMarket} from "../src/interfaces/IParallax.sol";

contract ReportAccessTest is ParallaxBase {
    event AccessPurchased(
        uint256 indexed questionId,
        address indexed buyer,
        uint256 indexed agentId,
        uint96 price,
        uint96 toFunder,
        uint96 toOther,
        address otherPayee
    );

    address internal readerA = makeAddr("readerA");
    address internal readerB = makeAddr("readerB");
    address internal readerC = makeAddr("readerC");

    function setUp() public override {
        super.setUp();
        _fund(readerA, 1_000e6);
        _fund(readerB, 1_000e6);
        _fund(readerC, 1_000e6);
    }

    function _finalized(IResearchMarket.QuestionParams memory p) internal returns (uint256 qid) {
        _registerAgents(3);
        qid = _create(p);
        for (uint256 i; i < 3; ++i) _commit(qid, i);
        _toReveal(qid);
        for (uint256 i; i < 3; ++i) _reveal(qid, i);
        _toVoting(qid);
        _vote(qid, 0, _ranking(1, 2));
        _vote(qid, 1, _ranking(0, 2));
        _vote(qid, 2, _ranking(1, 0)); // winner: index 1
        _toSignoff(qid);
        vm.prank(funder);
        market.approve(qid);
    }

    function _buy(address who, uint256 qid) internal returns (uint96) {
        vm.prank(who);
        return access.buy(qid, type(uint96).max);
    }

    // ── price schedule ──────────────────────────────────────────────────────

    function test_priceSchedule() public {
        uint256 qid = _finalized(_params(3));
        uint64 f = _q(qid).finalizedAt;

        assertEq(access.priceAt(qid, f - 100), START_PRICE);
        assertEq(access.priceAt(qid, f), 50e6);
        assertEq(access.priceAt(qid, f + 1 days - 1), 50e6);
        assertEq(access.priceAt(qid, f + 1 days), 40e6);
        assertEq(access.priceAt(qid, f + 2 days), 32e6);
        assertEq(access.priceAt(qid, f + 3 days), 25_600_000);
        assertEq(access.priceAt(qid, f + 5 days), 16_384_000);
        assertEq(access.priceAt(qid, f + 7 days), 10_485_760);
        assertEq(access.priceAt(qid, f + 8 days), FLOOR_PRICE); // 8.388608 < floor
        assertEq(access.priceAt(qid, f + 100_000 days), FLOOR_PRICE);
        assertEq(access.priceAt(qid, type(uint64).max), FLOOR_PRICE);

        vm.warp(f + 2 days + 5);
        assertEq(access.priceOf(qid), 32e6);
    }

    function test_priceSchedule_beforeFinalizationIsStartPrice() public {
        uint256 qid = _create(_params(3));
        assertEq(access.priceOf(qid), START_PRICE);
        assertEq(access.priceAt(qid, uint64(block.timestamp) + 30 days), START_PRICE);
    }

    function test_priceSchedule_zeroFloorBoundedLoop() public {
        IResearchMarket.QuestionParams memory p = _params(3);
        p.access.floorPrice = 0;
        p.access.decayBps = 1; // decays very slowly: the 256-step cap bounds the loop
        p.access.stepSeconds = 1;
        uint256 qid = _finalized(p);
        uint64 f = _q(qid).finalizedAt;

        uint256 expected = START_PRICE;
        for (uint256 i; i < 256; ++i) expected = (expected * 9_999) / 10_000;
        uint256 g = gasleft();
        uint96 price = access.priceAt(qid, type(uint64).max);
        assertLt(g - gasleft(), 200_000);
        assertEq(price, expected);
        assertEq(access.priceAt(qid, f + 256), price);
    }

    function test_priceSchedule_fullDecayHitsFloor() public {
        IResearchMarket.QuestionParams memory p = _params(3);
        p.access.decayBps = 10_000;
        uint256 qid = _finalized(p);
        assertEq(access.priceAt(qid, _q(qid).finalizedAt + STEP), FLOOR_PRICE);
    }

    function test_noDecay_constantPrice() public {
        IResearchMarket.QuestionParams memory p = _params(3);
        p.access.decayBps = 0;
        p.access.stepSeconds = 0;
        uint256 qid = _finalized(p);
        assertEq(access.priceAt(qid, _q(qid).finalizedAt + 365 days), START_PRICE);
    }

    // ── reimbursement ───────────────────────────────────────────────────────

    /// README example: bounty 500, readers pay 50 then 10 → funder's net cost 440, winner still earns 500.
    function test_readmeExample_funderNet440() public {
        uint256 funderStart = pusd.balanceOf(funder);
        uint256 qid = _finalized(_params(3));
        uint64 f = _q(qid).finalizedAt;
        assertEq(pusd.balanceOf(owners[1]), BOUNTY);

        vm.expectEmit(address(access));
        emit AccessPurchased(qid, readerA, 0, 50e6, 50e6, 0, owners[1]);
        assertEq(_buy(readerA, qid), 50e6);

        vm.warp(f + 8 days);
        assertEq(_buy(readerB, qid), 10e6);

        assertEq(funderStart - pusd.balanceOf(funder), 440e6);
        assertEq(access.reimbursed(qid), 60e6);
        assertEq(access.purchaseCount(qid), 2);
        assertEq(pusd.balanceOf(owners[1]), BOUNTY); // winner unaffected
    }

    function test_reimbursementSplitAcrossCap_toWinnerOwner() public {
        IResearchMarket.QuestionParams memory p = _params(3);
        p.bounty = 60e6;
        uint256 funderStart = pusd.balanceOf(funder);
        uint256 qid = _finalized(p);
        uint64 f = _q(qid).finalizedAt;
        uint256 winnerStart = pusd.balanceOf(owners[1]);

        _buy(readerA, qid); // 50 → funder
        vm.warp(f + 1 days);
        vm.expectEmit(address(access));
        emit AccessPurchased(qid, readerB, 0, 40e6, 10e6, 30e6, owners[1]);
        _buy(readerB, qid); // 40 → 10 funder (cap reached), 30 winner owner
        vm.warp(f + 2 days);
        _buy(readerC, qid); // 32 → all to winner owner

        assertEq(access.reimbursed(qid), 60e6);
        assertEq(pusd.balanceOf(funder), funderStart); // fully reimbursed, never more
        assertEq(pusd.balanceOf(owners[1]) - winnerStart, 30e6 + 32e6);
        assertEq(pusd.balanceOf(readerC), 1_000e6 - 32e6);
    }

    function test_reimbursementSplit_toAfterReimbursementTo() public {
        address treasury = makeAddr("treasury");
        IResearchMarket.QuestionParams memory p = _params(3);
        p.bounty = 30e6;
        p.access.afterReimbursementTo = treasury;
        uint256 qid = _finalized(p);

        vm.expectEmit(address(access));
        emit AccessPurchased(qid, readerA, 0, 50e6, 30e6, 20e6, treasury);
        _buy(readerA, qid);
        assertEq(pusd.balanceOf(treasury), 20e6);
        assertEq(access.reimbursed(qid), 30e6);
    }

    function test_freeAccess() public {
        IResearchMarket.QuestionParams memory p = _params(3);
        p.access.startPrice = 0;
        p.access.floorPrice = 0;
        uint256 qid = _finalized(p);
        vm.prank(readerA);
        assertEq(access.buy(qid, 0), 0);
        assertTrue(access.hasAccess(qid, readerA));
        assertEq(access.reimbursed(qid), 0);
    }

    // ── access + reverts ────────────────────────────────────────────────────

    function test_hasAccess() public {
        uint256 qid = _finalized(_params(3));
        assertTrue(access.hasAccess(qid, funder));
        assertTrue(access.hasAccess(qid, owners[0]));
        assertTrue(access.hasAccess(qid, operators[2]));
        assertFalse(access.hasAccess(qid, readerA));
        _buy(readerA, qid);
        assertTrue(access.hasAccess(qid, readerA));
        assertEq(address(access.market()), address(market));
    }

    function test_buy_reverts() public {
        _registerAgents(3);
        uint256 qid = _create(_params(3));
        vm.prank(readerA);
        vm.expectRevert(abi.encodeWithSelector(IReportAccess.NotFinalized.selector, qid));
        access.buy(qid, type(uint96).max);

        for (uint256 i; i < 3; ++i) _commit(qid, i);
        _toReveal(qid);
        for (uint256 i; i < 3; ++i) _reveal(qid, i);
        _toSignoff(qid);
        vm.prank(funder);
        market.approve(qid);

        address[3] memory insiders = [funder, owners[0], operators[1]];
        for (uint256 i; i < 3; ++i) {
            vm.prank(insiders[i]);
            vm.expectRevert(IReportAccess.AlreadyHasAccess.selector);
            access.buy(qid, type(uint96).max);
        }

        vm.prank(readerA);
        vm.expectRevert(
            abi.encodeWithSelector(IReportAccess.PriceAboveMax.selector, uint96(50e6), uint96(49e6))
        );
        access.buy(qid, 49e6);

        vm.prank(readerA);
        access.buy(qid, 50e6);
        vm.prank(readerA);
        vm.expectRevert(IReportAccess.AlreadyHasAccess.selector);
        access.buy(qid, 50e6);

        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.UnknownQuestion.selector, 99));
        access.buy(99, 1);
    }

    function test_buy_cancelledQuestionNotFinalized() public {
        uint256 qid = _create(_params(3));
        vm.prank(funder);
        market.cancel(qid);
        vm.prank(readerA);
        vm.expectRevert(abi.encodeWithSelector(IReportAccess.NotFinalized.selector, qid));
        access.buy(qid, type(uint96).max);
    }

    function test_unrevealedCommitterMustBuy() public {
        _registerAgents(3);
        uint256 qid = _create(_params(3));
        for (uint256 i; i < 3; ++i) _commit(qid, i);
        _toReveal(qid);
        _reveal(qid, 0);
        _reveal(qid, 1);
        _toSignoff(qid);
        vm.prank(funder);
        market.approve(qid);

        assertFalse(access.hasAccess(qid, operators[2]));
        _buy(operators[2], qid);
        assertEq(registry.getAgent(agentIds[2]).spent, STAKE + START_PRICE);
    }

    // ── spend guard demo: allowed vs rejected purchase ──────────────────────

    function test_spendLimit_allowedVsRejectedPurchase() public {
        uint256 qid = _finalized(_params(3));

        address richOperator = makeAddr("richOperator");
        address cappedOperator = makeAddr("cappedOperator");
        vm.prank(owners[5]);
        uint256 richId = registry.register(richOperator, "rich", "", "", 100e6);
        vm.prank(owners[6]);
        uint256 cappedId = registry.register(cappedOperator, "capped", "", "", 20e6);
        _fund(richOperator, 1_000e6);
        _fund(cappedOperator, 1_000e6);

        vm.expectEmit(address(access));
        emit AccessPurchased(qid, richOperator, richId, 50e6, 50e6, 0, owners[1]);
        _buy(richOperator, qid);
        assertEq(registry.getAgent(richId).spent, 50e6);

        vm.prank(cappedOperator);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAgentRegistry.SpendLimitExceeded.selector, cappedId, uint96(50e6), uint96(20e6)
            )
        );
        access.buy(qid, type(uint96).max);
        assertEq(pusd.balanceOf(cappedOperator), 1_000e6); // nothing moved
        assertFalse(access.hasAccess(qid, cappedOperator));

        // the owner raises the limit; the same purchase now succeeds
        vm.prank(owners[6]);
        registry.setSpendLimit(cappedId, 60e6);
        _buy(cappedOperator, qid);
        assertTrue(access.hasAccess(qid, cappedOperator));
        assertEq(registry.getAgent(cappedId).spent, 50e6);
    }
}
