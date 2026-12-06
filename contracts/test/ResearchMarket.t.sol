// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {ParallaxBase} from "./ParallaxBase.sol";
import {IAgentRegistry, IResearchMarket} from "../src/interfaces/IParallax.sol";

contract ResearchMarketTest is ParallaxBase {
    // Mirrors of the interface events for vm.expectEmit.
    event Finalized(
        uint256 indexed questionId,
        uint8 indexed winnerIndex,
        uint256 indexed winnerAgentId,
        address payee,
        uint256 payout,
        bool approvedByFunder
    );
    event Cancelled(uint256 indexed questionId, uint256 refunded);
    event Challenged(
        uint256 indexed questionId,
        uint8 indexed winnerIndex,
        bytes32 reasonHash,
        string reasonURI,
        uint64 correctionDeadline
    );
    event StakeReturned(uint256 indexed questionId, uint8 indexed index, uint96 amount);

    // ── happy path ──────────────────────────────────────────────────────────

    function test_happyPath_threeAgents() public {
        _registerAgents(3);
        uint256 qid = _create(_params(3));
        assertEq(qid, 1);
        assertEq(market.questionCount(), 1);
        assertEq(pusd.balanceOf(address(market)), BOUNTY);
        assertEq(uint8(market.currentPhase(qid)), uint8(IResearchMarket.Phase.Commit));

        for (uint256 i; i < 3; ++i) assertEq(_commit(qid, i), i);
        assertEq(pusd.balanceOf(address(market)), BOUNTY + 3 * STAKE);
        assertEq(registry.getAgent(agentIds[0]).spent, STAKE);
        assertEq(registry.getAgent(agentIds[0]).questionsEntered, 1);
        // committed but unrevealed agents are not participants yet
        assertFalse(market.isParticipant(qid, operators[0]));
        assertTrue(market.isParticipant(qid, funder));

        _toReveal(qid);
        assertEq(uint8(market.currentPhase(qid)), uint8(IResearchMarket.Phase.Reveal));
        for (uint256 i; i < 3; ++i) _reveal(qid, i);
        assertTrue(market.isParticipant(qid, operators[0]));
        assertTrue(market.isParticipant(qid, owners[2]));
        assertFalse(market.isParticipant(qid, makeAddr("stranger")));

        _toReview(qid);
        assertEq(uint8(market.currentPhase(qid)), uint8(IResearchMarket.Phase.Review));
        vm.prank(operators[0]);
        market.critique(qid, 1, keccak256("c01"), "uri://c01");
        vm.prank(operators[1]);
        market.critique(qid, 2, keccak256("c12"), "uri://c12");
        vm.prank(operators[2]);
        market.critique(qid, 0, keccak256("c20"), "uri://c20");
        vm.prank(operators[1]);
        market.revise(qid, keccak256("report1-v2"), "uri://r1v2", "Revised: still not broken", 9_000);

        IResearchMarket.Critique[] memory critiques = market.getCritiques(qid);
        assertEq(critiques.length, 3);
        assertEq(critiques[1].fromIndex, 1);
        assertEq(critiques[1].targetIndex, 2);
        assertEq(critiques[1].critiqueURI, "uri://c12");

        _toVoting(qid);
        assertEq(uint8(market.currentPhase(qid)), uint8(IResearchMarket.Phase.Voting));
        _vote(qid, 0, _ranking(1, 2));
        _vote(qid, 1, _ranking(0, 2));
        _vote(qid, 2, _ranking(1, 0));

        (uint256[] memory scores, uint8 leader) = market.tally(qid);
        assertEq(scores[0], 3);
        assertEq(scores[1], 4);
        assertEq(scores[2], 2);
        assertEq(leader, 1);
        uint8[][] memory votes = market.getVotes(qid);
        assertEq(votes[2][0], 1);
        assertEq(votes[2][1], 0);

        _toSignoff(qid);
        assertEq(uint8(market.currentPhase(qid)), uint8(IResearchMarket.Phase.Signoff));

        uint256 ownerBefore = pusd.balanceOf(owners[1]);
        vm.expectEmit(address(market));
        emit Finalized(qid, 1, agentIds[1], owners[1], BOUNTY, true);
        vm.prank(funder);
        market.approve(qid);

        assertEq(uint8(market.currentPhase(qid)), uint8(IResearchMarket.Phase.Finalized));
        assertEq(pusd.balanceOf(owners[1]) - ownerBefore, BOUNTY);
        for (uint256 i; i < 3; ++i) assertEq(pusd.balanceOf(operators[i]), 1_000e6); // stakes returned
        assertEq(pusd.balanceOf(address(market)), 0);

        IResearchMarket.Question memory q = _q(qid);
        assertTrue(q.finalized);
        assertEq(q.winnerIndex, 1);
        assertEq(q.finalizedAt, block.timestamp);

        IResearchMarket.Submission[] memory subs = market.getSubmissions(qid);
        assertEq(subs[1].reportHash, keccak256("report1-v2"));
        assertEq(subs[1].revisions, 1);
        assertEq(subs[1].confidenceBps, 9_000);

        IAgentRegistry.Agent memory a0 = registry.getAgent(agentIds[0]);
        IAgentRegistry.Agent memory a1 = registry.getAgent(agentIds[1]);
        IAgentRegistry.Agent memory a2 = registry.getAgent(agentIds[2]);
        assertEq(a1.wins, 1);
        assertEq(a0.wins, 0);
        assertEq(a0.votesCast, 1);
        assertEq(a0.votesForWinner, 1); // first choice was 1
        assertEq(a1.votesForWinner, 0); // first choice was 0
        assertEq(a2.votesForWinner, 1);

        // a reader can now buy the report
        address reader = makeAddr("reader");
        _fund(reader, 100e6);
        vm.prank(reader);
        access.buy(qid, START_PRICE);
        assertTrue(access.hasAccess(qid, reader));
    }

    // ── sign-off variants ───────────────────────────────────────────────────

    function test_challenge_respond_approve() public {
        uint256 qid = _threeAgentsVoted();
        uint64 expectedDeadline = uint64(block.timestamp) + CORRECTION_WINDOW;

        vm.expectEmit(address(market));
        emit Challenged(qid, 1, keccak256("why"), "uri://why", expectedDeadline);
        vm.prank(funder);
        market.challenge(qid, keccak256("why"), "uri://why");

        IResearchMarket.Question memory q = _q(qid);
        assertTrue(q.challenged);
        assertEq(q.correctionDeadline, expectedDeadline);
        assertEq(q.winnerIndex, 1);
        assertEq(q.challengeURI, "uri://why");
        assertEq(uint8(market.currentPhase(qid)), uint8(IResearchMarket.Phase.Challenged));

        vm.prank(operators[1]);
        market.respondToChallenge(qid, keccak256("corrected"), "uri://corrected", "Corrected verdict");
        IResearchMarket.Submission memory s = market.getSubmissions(qid)[1];
        assertEq(s.reportHash, keccak256("corrected"));
        assertEq(s.verdict, "Corrected verdict");
        assertEq(s.revisions, 1);
        assertEq(s.confidenceBps, 8_000); // unchanged by a challenge response

        vm.expectEmit(address(market));
        emit Finalized(qid, 1, agentIds[1], owners[1], BOUNTY, true);
        vm.prank(funder);
        market.approve(qid);
        assertEq(uint8(market.currentPhase(qid)), uint8(IResearchMarket.Phase.Finalized));
    }

    function test_challenge_funderSilent_finalizeAfterCorrectionDeadline() public {
        uint256 qid = _threeAgentsVoted();
        vm.prank(funder);
        market.challenge(qid, keccak256("why"), "uri://why");
        uint64 deadline = _q(qid).correctionDeadline;

        // after the original signoff deadline but before the correction deadline: still blocked
        vm.warp(deadline - 1);
        vm.expectRevert(
            abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, "correction window still open")
        );
        market.finalize(qid);

        vm.warp(deadline);
        vm.expectEmit(address(market));
        emit Finalized(qid, 1, agentIds[1], owners[1], BOUNTY, false);
        vm.prank(makeAddr("anyone"));
        market.finalize(qid);
        assertEq(pusd.balanceOf(owners[1]), BOUNTY);
    }

    function test_funderSilent_anyoneFinalizesAfterSignoffDeadline() public {
        uint256 qid = _threeAgentsVoted();
        uint64 signoffDeadline = _q(qid).params.signoffDeadline;

        vm.warp(signoffDeadline - 1);
        vm.expectRevert(
            abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, "funder signoff window still open")
        );
        market.finalize(qid);

        vm.warp(signoffDeadline);
        vm.expectEmit(address(market));
        emit Finalized(qid, 1, agentIds[1], owners[1], BOUNTY, false);
        vm.prank(makeAddr("anyone"));
        market.finalize(qid);
        assertTrue(_q(qid).finalized);
    }

    function test_funderMayApproveAfterSignoffDeadline() public {
        uint256 qid = _threeAgentsVoted();
        vm.warp(_q(qid).params.signoffDeadline + 1 days);
        vm.prank(funder);
        market.approve(qid);
        assertTrue(_q(qid).finalized);
    }

    // ── cancellation / refunds ──────────────────────────────────────────────

    function test_nothingRevealed_finalizeCancelsAndRefundsBountyAndStakes() public {
        _registerAgents(2);
        uint256 qid = _create(_params(3));
        _commit(qid, 0);
        _commit(qid, 1);
        uint256 funderBefore = pusd.balanceOf(funder);

        _toReveal(qid);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Signoff,
                IResearchMarket.Phase.Reveal
            )
        );
        market.finalize(qid);

        _toReview(qid); // reveal window over with nothing revealed: settles immediately
        vm.expectEmit(address(market));
        emit Cancelled(qid, BOUNTY + 2 * STAKE);
        market.finalize(qid);

        assertEq(uint8(market.currentPhase(qid)), uint8(IResearchMarket.Phase.Cancelled));
        assertEq(pusd.balanceOf(funder) - funderBefore, BOUNTY + 2 * STAKE);
        assertEq(pusd.balanceOf(address(market)), 0);
        assertTrue(_q(qid).cancelled);
        assertFalse(_q(qid).finalized);

        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Signoff,
                IResearchMarket.Phase.Cancelled
            )
        );
        market.finalize(qid);
    }

    function test_nothingRevealed_funderApproveAlsoRefunds() public {
        uint256 qid = _create(_params(3));
        _toSignoff(qid);
        uint256 funderBefore = pusd.balanceOf(funder);
        vm.prank(funder);
        market.approve(qid);
        assertTrue(_q(qid).cancelled);
        assertEq(pusd.balanceOf(funder) - funderBefore, BOUNTY);
    }

    function test_cancelBeforeAnyCommit_refunds() public {
        uint256 qid = _create(_params(3));
        uint256 funderBefore = pusd.balanceOf(funder);
        vm.expectEmit(address(market));
        emit Cancelled(qid, BOUNTY);
        vm.prank(funder);
        market.cancel(qid);
        assertEq(pusd.balanceOf(funder) - funderBefore, BOUNTY);
        assertEq(uint8(market.currentPhase(qid)), uint8(IResearchMarket.Phase.Cancelled));

        vm.prank(funder);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Commit,
                IResearchMarket.Phase.Cancelled
            )
        );
        market.cancel(qid);
    }

    function test_cancel_reverts() public {
        _registerAgents(1);
        uint256 qid = _create(_params(3));
        vm.prank(operators[0]);
        vm.expectRevert(IResearchMarket.NotFunder.selector);
        market.cancel(qid);

        _commit(qid, 0);
        vm.prank(funder);
        vm.expectRevert(
            abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, "agents have already committed")
        );
        market.cancel(qid);
    }

    // ── stakes / ties ───────────────────────────────────────────────────────

    function test_stakeForfeiture_nonRevealerAndNonVoterPayWinner() public {
        _registerAgents(3);
        uint256 qid = _create(_params(3));
        for (uint256 i; i < 3; ++i) _commit(qid, i);
        _toReveal(qid);
        _reveal(qid, 0);
        _reveal(qid, 1); // agent 2 never reveals
        _toVoting(qid);
        _vote(qid, 0, _ranking(1)); // agent 1 never votes
        _toSignoff(qid);

        vm.expectEmit(address(market));
        emit StakeReturned(qid, 0, STAKE);
        vm.prank(funder);
        market.approve(qid);

        // winner (index 1, score 1) is paid bounty + forfeited stakes of agents 1 and 2
        assertEq(_q(qid).winnerIndex, 1);
        assertEq(pusd.balanceOf(owners[1]), BOUNTY + 2 * STAKE);
        assertEq(pusd.balanceOf(operators[0]), 1_000e6);
        assertEq(pusd.balanceOf(operators[1]), 1_000e6 - STAKE);
        assertEq(pusd.balanceOf(operators[2]), 1_000e6 - STAKE);
        assertEq(pusd.balanceOf(address(market)), 0);
        assertEq(registry.getAgent(agentIds[1]).votesCast, 0);
        assertEq(registry.getAgent(agentIds[0]).votesForWinner, 1);
    }

    function test_zeroStakeQuestion() public {
        _registerAgents(2);
        IResearchMarket.QuestionParams memory p = _params(2);
        p.entryStake = 0;
        uint256 qid = _create(p);
        _commit(qid, 0);
        _commit(qid, 1);
        assertEq(registry.getAgent(agentIds[0]).spent, 0);
        _toReveal(qid);
        _reveal(qid, 0);
        _reveal(qid, 1);
        _toSignoff(qid);
        vm.prank(funder);
        market.approve(qid);
        assertEq(pusd.balanceOf(owners[0]), BOUNTY); // nobody voted: tie at 0 → lowest index
    }

    function test_tie_twoAgents_lowestIndexWins() public {
        _registerAgents(2);
        uint256 qid = _create(_params(2));
        _commit(qid, 0);
        _commit(qid, 1);
        _toReveal(qid);
        _reveal(qid, 0);
        _reveal(qid, 1);
        _toVoting(qid);
        _vote(qid, 0, _ranking(1));
        _vote(qid, 1, _ranking(0));
        (uint256[] memory scores, uint8 leader) = market.tally(qid);
        assertEq(scores[0], 1);
        assertEq(scores[1], 1);
        assertEq(leader, 0);
    }

    function test_tie_threeWayCycle_lowestIndexWins() public {
        _registerAgents(3);
        uint256 qid = _create(_params(3));
        for (uint256 i; i < 3; ++i) _commit(qid, i);
        _toReveal(qid);
        for (uint256 i; i < 3; ++i) _reveal(qid, i);
        _toVoting(qid);
        _vote(qid, 0, _ranking(1, 2)); // 1:+2 2:+1
        _vote(qid, 1, _ranking(2, 0)); // 2:+2 0:+1
        _vote(qid, 2, _ranking(0, 1)); // 0:+2 1:+1
        (uint256[] memory scores, uint8 leader) = market.tally(qid);
        assertEq(scores[0], 3);
        assertEq(scores[1], 3);
        assertEq(scores[2], 3);
        assertEq(leader, 0);
    }

    function test_unrevealedSubmissionNeverLeads() public {
        _registerAgents(3);
        uint256 qid = _create(_params(3));
        for (uint256 i; i < 3; ++i) _commit(qid, i);
        _toReveal(qid);
        _reveal(qid, 2); // only index 2 revealed
        _toSignoff(qid);
        (, uint8 leader) = market.tally(qid);
        assertEq(leader, 2);
    }

    function test_singleRevealer_votesWithEmptyRanking() public {
        _registerAgents(1);
        uint256 qid = _create(_params(1));
        _commit(qid, 0);
        _toReveal(qid);
        _reveal(qid, 0);
        _toVoting(qid);
        _vote(qid, 0, new uint8[](0));
        _toSignoff(qid);
        vm.prank(funder);
        market.approve(qid);
        assertEq(pusd.balanceOf(owners[0]), BOUNTY);
        assertEq(pusd.balanceOf(operators[0]), 1_000e6); // stake returned: revealed and voted
        assertEq(registry.getAgent(agentIds[0]).votesForWinner, 0);
        assertEq(registry.getAgent(agentIds[0]).votesCast, 1);
    }

    // ── createQuestion validation ───────────────────────────────────────────

    function _expectInvalid(IResearchMarket.QuestionParams memory p, string memory reason) internal {
        vm.prank(funder);
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, reason));
        market.createQuestion(p);
    }

    function test_createQuestion_validation() public {
        IResearchMarket.QuestionParams memory p;

        p = _params(3);
        p.question = "";
        _expectInvalid(p, "question is empty");

        p = _params(3);
        p.bounty = 0;
        _expectInvalid(p, "bounty must be > 0");

        _expectInvalid(_params(0), "maxAgents must be 1..8");
        _expectInvalid(_params(9), "maxAgents must be 1..8");

        p = _params(3);
        p.commitDeadline = uint64(block.timestamp);
        _expectInvalid(p, "commitDeadline not in the future");

        p = _params(3);
        p.revealDeadline = p.commitDeadline;
        _expectInvalid(p, "revealDeadline <= commitDeadline");

        p = _params(3);
        p.reviewDeadline = p.revealDeadline;
        _expectInvalid(p, "reviewDeadline <= revealDeadline");

        p = _params(3);
        p.voteDeadline = p.reviewDeadline - 1;
        _expectInvalid(p, "voteDeadline <= reviewDeadline");

        p = _params(3);
        p.signoffDeadline = p.voteDeadline;
        _expectInvalid(p, "signoffDeadline <= voteDeadline");

        p = _params(3);
        p.correctionWindow = 0;
        _expectInvalid(p, "correctionWindow must be > 0");

        p = _params(3);
        p.access.floorPrice = p.access.startPrice + 1;
        _expectInvalid(p, "floorPrice > startPrice");

        p = _params(3);
        p.access.decayBps = 10_001;
        _expectInvalid(p, "decayBps > 10000");

        p = _params(3);
        p.access.stepSeconds = 0;
        _expectInvalid(p, "stepSeconds is 0 with decay");

        assertEq(market.questionCount(), 0);
    }

    function test_createQuestion_requiresAllowance() public {
        address poor = makeAddr("poor");
        pusd.mint(poor, BOUNTY);
        vm.prank(poor);
        vm.expectRevert(
            abi.encodeWithSelector(
                IERC20Errors.ERC20InsufficientAllowance.selector, address(market), 0, BOUNTY
            )
        );
        market.createQuestion(_params(3));
    }

    function test_createQuestion_storesParams() public {
        uint256 qid = _create(_params(5));
        IResearchMarket.Question memory q = _q(qid);
        assertEq(q.funder, funder);
        assertEq(q.params.maxAgents, 5);
        assertEq(q.params.access.startPrice, START_PRICE);
        assertEq(q.params.question, "Did the 22-bit key experiment really break RSA?");
        assertEq(q.createdAt, block.timestamp);
        assertEq(market.token(), address(pusd));
        assertEq(address(market.registry()), address(registry));
    }

    function test_unknownQuestion() public {
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.UnknownQuestion.selector, 0));
        market.currentPhase(0);
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.UnknownQuestion.selector, 7));
        market.getQuestion(7);
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.UnknownQuestion.selector, 7));
        market.finalize(7);
    }

    // ── commit reverts ──────────────────────────────────────────────────────

    function test_commit_reverts() public {
        _registerAgents(3);
        uint256 qid = _create(_params(2));
        bytes32 c = keccak256("c");

        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.NotRegisteredAgent.selector, stranger));
        market.commit(qid, c);

        vm.prank(operators[0]);
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, "commitment is empty"));
        market.commit(qid, bytes32(0));

        _commit(qid, 0);
        vm.prank(operators[0]);
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.AlreadyEntered.selector, agentIds[0]));
        market.commit(qid, c);

        _commit(qid, 1);
        vm.prank(operators[2]);
        vm.expectRevert(IResearchMarket.QuestionFull.selector);
        market.commit(qid, c);

        _toReveal(qid);
        vm.prank(operators[2]);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Commit,
                IResearchMarket.Phase.Reveal
            )
        );
        market.commit(qid, c);
    }

    function test_commit_stakeBeyondSpendLimitReverts() public {
        _registerAgents(1);
        vm.prank(owners[0]);
        registry.setSpendLimit(agentIds[0], STAKE - 1);
        uint256 qid = _create(_params(3));
        bytes32 c = keccak256("c");
        vm.prank(operators[0]);
        vm.expectRevert(
            abi.encodeWithSelector(IAgentRegistry.SpendLimitExceeded.selector, agentIds[0], STAKE, STAKE - 1)
        );
        market.commit(qid, c);
    }

    // ── reveal reverts ──────────────────────────────────────────────────────

    function test_reveal_reverts() public {
        _registerAgents(2);
        uint256 qid = _create(_params(3));
        _commit(qid, 0);

        vm.prank(operators[0]);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Reveal,
                IResearchMarket.Phase.Commit
            )
        );
        market.reveal(qid, _reportHash(0), _salt(0), "u", "v", 1);

        _toReveal(qid);
        vm.prank(operators[1]); // registered but never committed
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.NotParticipant.selector, operators[1]));
        market.reveal(qid, _reportHash(1), _salt(1), "u", "v", 1);

        vm.prank(operators[0]);
        vm.expectRevert(IResearchMarket.BadReveal.selector);
        market.reveal(qid, _reportHash(0), _salt(9), "u", "v", 1);

        vm.prank(operators[0]);
        vm.expectRevert(IResearchMarket.BadReveal.selector);
        market.reveal(qid, _reportHash(9), _salt(0), "u", "v", 1);

        bytes memory longVerdict = new bytes(281);
        vm.prank(operators[0]);
        vm.expectRevert(
            abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, "verdict exceeds 280 bytes")
        );
        market.reveal(qid, _reportHash(0), _salt(0), "u", string(longVerdict), 1);

        vm.prank(operators[0]);
        vm.expectRevert(
            abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, "confidenceBps must be <= 10000")
        );
        market.reveal(qid, _reportHash(0), _salt(0), "u", "v", 10_001);

        // exactly 280 bytes and 10000 bps are accepted
        vm.prank(operators[0]);
        market.reveal(qid, _reportHash(0), _salt(0), "u", string(new bytes(280)), 10_000);

        vm.prank(operators[0]);
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, "already revealed"));
        market.reveal(qid, _reportHash(0), _salt(0), "u", "v", 1);

        _toReview(qid);
        assertEq(market.getSubmissions(qid)[0].revealedAt, _q(qid).params.commitDeadline);
    }

    function test_commitmentFor_matchesAbiEncode() public view {
        bytes32 expected =
            keccak256(abi.encode(uint256(3), uint256(4), bytes32(uint256(5)), bytes32(uint256(6))));
        assertEq(market.commitmentFor(3, 4, bytes32(uint256(5)), bytes32(uint256(6))), expected);
    }

    // ── critique / revise reverts ───────────────────────────────────────────

    function test_critique_and_revise_reverts() public {
        _registerAgents(4);
        uint256 qid = _create(_params(4));
        for (uint256 i; i < 4; ++i) _commit(qid, i);
        _toReveal(qid);
        _reveal(qid, 0);
        _reveal(qid, 1);
        _reveal(qid, 2); // index 3 never reveals

        vm.prank(operators[0]);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Review,
                IResearchMarket.Phase.Reveal
            )
        );
        market.critique(qid, 1, bytes32(0), "u");

        _toReview(qid);
        string memory badTarget = "critique target must be another revealed submission";

        vm.prank(operators[3]);
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.NotParticipant.selector, operators[3]));
        market.critique(qid, 0, bytes32(0), "u");

        vm.prank(operators[0]);
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, badTarget));
        market.critique(qid, 0, bytes32(0), "u"); // self

        vm.prank(operators[0]);
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, badTarget));
        market.critique(qid, 3, bytes32(0), "u"); // unrevealed

        vm.prank(operators[0]);
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, badTarget));
        market.critique(qid, 7, bytes32(0), "u"); // out of range

        vm.prank(operators[0]);
        market.critique(qid, 1, keccak256("a"), "u");
        vm.prank(operators[0]);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.InvalidParams.selector, "already critiqued this submission"
            )
        );
        market.critique(qid, 1, keccak256("b"), "u");
        vm.prank(operators[0]);
        market.critique(qid, 2, keccak256("c"), "u"); // a different target is fine

        vm.prank(operators[3]);
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.NotParticipant.selector, operators[3]));
        market.revise(qid, keccak256("x"), "u", "v", 1);

        vm.prank(operators[0]);
        vm.expectRevert(
            abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, "verdict exceeds 280 bytes")
        );
        market.revise(qid, keccak256("x"), "u", string(new bytes(281)), 1);

        vm.prank(operators[0]);
        market.revise(qid, keccak256("x2"), "u2", "v2", 2);
        vm.prank(operators[0]);
        market.revise(qid, keccak256("x3"), "u3", "v3", 3);
        assertEq(market.getSubmissions(qid)[0].revisions, 2);

        _toVoting(qid);
        vm.prank(operators[0]);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Review,
                IResearchMarket.Phase.Voting
            )
        );
        market.revise(qid, keccak256("x"), "u", "v", 1);
    }

    // ── vote reverts ────────────────────────────────────────────────────────

    function test_vote_reverts() public {
        _registerAgents(4);
        uint256 qid = _create(_params(4));
        for (uint256 i; i < 4; ++i) _commit(qid, i);
        _toReveal(qid);
        _reveal(qid, 0);
        _reveal(qid, 1);
        _reveal(qid, 2); // index 3 never reveals

        vm.prank(operators[0]);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Voting,
                IResearchMarket.Phase.Reveal
            )
        );
        market.vote(qid, _ranking(1, 2));

        _toVoting(qid);
        vm.startPrank(operators[0]);
        vm.expectRevert(IResearchMarket.InvalidRanking.selector);
        market.vote(qid, _ranking(1)); // missing one
        vm.expectRevert(IResearchMarket.InvalidRanking.selector);
        market.vote(qid, _ranking(0, 1)); // self
        vm.expectRevert(IResearchMarket.InvalidRanking.selector);
        market.vote(qid, _ranking(1, 1)); // duplicate
        vm.expectRevert(IResearchMarket.InvalidRanking.selector);
        market.vote(qid, _ranking(1, 3)); // unrevealed
        vm.expectRevert(IResearchMarket.InvalidRanking.selector);
        market.vote(qid, _ranking(1, 9)); // out of range
        uint8[] memory tooLong = new uint8[](3);
        (tooLong[0], tooLong[1], tooLong[2]) = (1, 2, 3);
        vm.expectRevert(IResearchMarket.InvalidRanking.selector);
        market.vote(qid, tooLong);

        market.vote(qid, _ranking(2, 1));
        vm.expectRevert(IResearchMarket.AlreadyVoted.selector);
        market.vote(qid, _ranking(1, 2));
        vm.stopPrank();

        vm.prank(operators[3]);
        vm.expectRevert(abi.encodeWithSelector(IResearchMarket.NotParticipant.selector, operators[3]));
        market.vote(qid, _ranking(0, 1));

        _toSignoff(qid);
        vm.prank(operators[1]);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Voting,
                IResearchMarket.Phase.Signoff
            )
        );
        market.vote(qid, _ranking(0, 2));
    }

    // ── sign-off reverts ────────────────────────────────────────────────────

    function test_approve_and_challenge_reverts() public {
        uint256 qid = _threeAgentsVoted();

        vm.prank(operators[0]);
        vm.expectRevert(IResearchMarket.NotFunder.selector);
        market.approve(qid);

        vm.prank(operators[0]);
        vm.expectRevert(IResearchMarket.NotFunder.selector);
        market.challenge(qid, bytes32(0), "u");

        vm.warp(_q(qid).params.signoffDeadline);
        vm.prank(funder);
        vm.expectRevert(
            abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, "signoff deadline has passed")
        );
        market.challenge(qid, bytes32(0), "u");

        vm.warp(_q(qid).params.signoffDeadline - 1);
        vm.prank(funder);
        market.challenge(qid, bytes32(0), "u");
        vm.prank(funder);
        vm.expectRevert(IResearchMarket.AlreadyChallenged.selector);
        market.challenge(qid, bytes32(0), "u");

        vm.prank(funder);
        market.approve(qid);
        vm.prank(funder);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Signoff,
                IResearchMarket.Phase.Finalized
            )
        );
        market.approve(qid);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Signoff,
                IResearchMarket.Phase.Finalized
            )
        );
        market.finalize(qid);
    }

    function test_signoffBeforeVotingEnds_reverts() public {
        _registerAgents(2);
        uint256 qid = _create(_params(2));
        _commit(qid, 0);
        _commit(qid, 1);
        _toReveal(qid);
        _reveal(qid, 0);
        _toVoting(qid);

        vm.prank(funder);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Signoff,
                IResearchMarket.Phase.Voting
            )
        );
        market.approve(qid);

        vm.prank(funder);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Signoff,
                IResearchMarket.Phase.Voting
            )
        );
        market.challenge(qid, bytes32(0), "u");

        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Signoff,
                IResearchMarket.Phase.Voting
            )
        );
        market.finalize(qid);
    }

    function test_challenge_nothingRevealed_reverts() public {
        uint256 qid = _create(_params(2));
        _toSignoff(qid);
        vm.prank(funder);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.InvalidParams.selector, "no revealed submission to challenge"
            )
        );
        market.challenge(qid, bytes32(0), "u");
    }

    function test_respondToChallenge_reverts() public {
        uint256 qid = _threeAgentsVoted();

        vm.prank(operators[1]);
        vm.expectRevert(
            abi.encodeWithSelector(
                IResearchMarket.WrongPhase.selector,
                IResearchMarket.Phase.Challenged,
                IResearchMarket.Phase.Signoff
            )
        );
        market.respondToChallenge(qid, bytes32(0), "u", "v");

        vm.prank(funder);
        market.challenge(qid, bytes32(0), "u");

        vm.prank(operators[0]); // not the winner
        vm.expectRevert(IResearchMarket.NotWinner.selector);
        market.respondToChallenge(qid, bytes32(0), "u", "v");

        vm.prank(owners[1]); // the winner's owner is not its operator
        vm.expectRevert(IResearchMarket.NotWinner.selector);
        market.respondToChallenge(qid, bytes32(0), "u", "v");

        vm.prank(operators[1]);
        vm.expectRevert(
            abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, "verdict exceeds 280 bytes")
        );
        market.respondToChallenge(qid, bytes32(0), "u", string(new bytes(281)));

        vm.warp(_q(qid).correctionDeadline);
        vm.prank(operators[1]);
        vm.expectRevert(
            abi.encodeWithSelector(IResearchMarket.InvalidParams.selector, "correction window has closed")
        );
        market.respondToChallenge(qid, bytes32(0), "u", "v");
    }
}
