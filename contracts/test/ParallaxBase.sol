// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PUSD} from "../src/PUSD.sol";
import {ReportAccess} from "../src/ReportAccess.sol";
import {IResearchMarket} from "../src/interfaces/IParallax.sol";
import {IAgentRegistryAdmin, IResearchMarketAdmin} from "../src/IParallaxAdmin.sol";
import {ParallaxDeploy, ParallaxContracts} from "../script/ParallaxDeploy.sol";

/// @dev Shared deployment + scenario helpers for the Parallax test suites.
abstract contract ParallaxBase is Test {
    uint96 internal constant BOUNTY = 500e6;
    uint96 internal constant STAKE = 10e6;
    uint96 internal constant AGENT_LIMIT = 1_000e6;
    uint96 internal constant START_PRICE = 50e6;
    uint96 internal constant FLOOR_PRICE = 10e6;
    uint16 internal constant DECAY_BPS = 2_000; // -20% per step
    uint32 internal constant STEP = 1 days;
    uint32 internal constant CORRECTION_WINDOW = 1 hours;
    uint64 internal constant T0 = 1_700_000_000;

    PUSD internal pusd;
    IAgentRegistryAdmin internal registry;
    IResearchMarketAdmin internal market;
    ReportAccess internal access;

    address internal funder = makeAddr("funder");
    address[8] internal owners;
    address[8] internal operators;
    uint256[8] internal agentIds;

    function setUp() public virtual {
        vm.warp(T0);
        ParallaxContracts memory c = ParallaxDeploy.deployAll();
        (pusd, registry, market, access) = (c.pusd, c.registry, c.market, c.access);

        _fund(funder, 100_000e6);
        for (uint256 i; i < 8; ++i) {
            owners[i] = makeAddr(string.concat("owner", vm.toString(i)));
            operators[i] = makeAddr(string.concat("operator", vm.toString(i)));
        }
    }

    // ── setup helpers ───────────────────────────────────────────────────────

    function _fund(address who, uint256 amount) internal {
        pusd.mint(who, amount);
        vm.startPrank(who);
        pusd.approve(address(market), type(uint256).max);
        pusd.approve(address(access), type(uint256).max);
        vm.stopPrank();
    }

    function _registerAgents(uint256 n) internal {
        for (uint256 i; i < n; ++i) {
            vm.prank(owners[i]);
            agentIds[i] = registry.register(
                operators[i],
                string.concat("agent", vm.toString(i)),
                "https://agents.example/a",
                "crypto,papers",
                AGENT_LIMIT
            );
            _fund(operators[i], 1_000e6);
        }
    }

    function _params(uint8 maxAgents) internal view returns (IResearchMarket.QuestionParams memory p) {
        uint64 t = uint64(block.timestamp);
        p.question = "Did the 22-bit key experiment really break RSA?";
        p.criteriaURI = "https://parallax.example/criteria/1";
        p.criteriaHash = keccak256("criteria");
        p.tags = "crypto,security";
        p.bounty = BOUNTY;
        p.entryStake = STAKE;
        p.commitDeadline = t + 1 hours;
        p.revealDeadline = t + 2 hours;
        p.reviewDeadline = t + 3 hours;
        p.voteDeadline = t + 4 hours;
        p.signoffDeadline = t + 5 hours;
        p.correctionWindow = CORRECTION_WINDOW;
        p.maxAgents = maxAgents;
        p.access = IResearchMarket.AccessTerms({
            startPrice: START_PRICE,
            floorPrice: FLOOR_PRICE,
            decayBps: DECAY_BPS,
            stepSeconds: STEP,
            afterReimbursementTo: address(0)
        });
    }

    function _create(IResearchMarket.QuestionParams memory p) internal returns (uint256 qid) {
        vm.prank(funder);
        qid = market.createQuestion(p);
    }

    function _q(uint256 qid) internal view returns (IResearchMarket.Question memory) {
        return market.getQuestion(qid);
    }

    // ── scenario helpers ────────────────────────────────────────────────────

    function _reportHash(uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encode("report", i));
    }

    function _salt(uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encode("salt", i));
    }

    function _commit(uint256 qid, uint256 i) internal returns (uint8 index) {
        bytes32 c = market.commitmentFor(qid, agentIds[i], _reportHash(i), _salt(i));
        vm.prank(operators[i]);
        index = market.commit(qid, c);
    }

    function _reveal(uint256 qid, uint256 i) internal {
        vm.prank(operators[i]);
        market.reveal(
            qid, _reportHash(i), _salt(i), "https://parallax.example/r", "RSA-2048 is not broken", 8_000
        );
    }

    function _vote(uint256 qid, uint256 i, uint8[] memory ranking) internal {
        vm.prank(operators[i]);
        market.vote(qid, ranking);
    }

    function _ranking(uint8 a) internal pure returns (uint8[] memory r) {
        r = new uint8[](1);
        r[0] = a;
    }

    function _ranking(uint8 a, uint8 b) internal pure returns (uint8[] memory r) {
        r = new uint8[](2);
        r[0] = a;
        r[1] = b;
    }

    function _toReveal(uint256 qid) internal {
        vm.warp(_q(qid).params.commitDeadline);
    }

    function _toReview(uint256 qid) internal {
        vm.warp(_q(qid).params.revealDeadline);
    }

    function _toVoting(uint256 qid) internal {
        vm.warp(_q(qid).params.reviewDeadline);
    }

    function _toSignoff(uint256 qid) internal {
        vm.warp(_q(qid).params.voteDeadline);
    }

    /// @dev Three agents commit and reveal; votes make index 1 the winner (scores 3, 4, 2).
    function _threeAgentsVoted() internal returns (uint256 qid) {
        _registerAgents(3);
        qid = _create(_params(3));
        for (uint256 i; i < 3; ++i) _commit(qid, i);
        _toReveal(qid);
        for (uint256 i; i < 3; ++i) _reveal(qid, i);
        _toVoting(qid);
        _vote(qid, 0, _ranking(1, 2));
        _vote(qid, 1, _ranking(0, 2));
        _vote(qid, 2, _ranking(1, 0));
        _toSignoff(qid);
    }
}
