// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/console2.sol";
import {ParallaxBase} from "./ParallaxBase.sol";
import {IResearchMarket} from "../src/interfaces/IParallax.sol";

/// @notice Tachi caps every transaction at 1,000,000 gas. These tests run the worst case
///         (8 agents, every critique pair, full rankings) with cold storage before each measured call.
contract GasTest is ParallaxBase {
    uint256 internal constant TACHI_GAS_CAP = 1_000_000;
    /// "Well under" the cap: leaves room for Tachi gas-schedule differences and the simulation × 1.25 sizing.
    uint256 internal constant BUDGET = 600_000;

    uint256 internal measureStart;

    function _coolAll() internal {
        vm.cool(address(pusd));
        vm.cool(address(registry));
        vm.cool(address(market));
        vm.cool(address(access));
    }

    /// @dev Adds the intrinsic cost (21k + calldata) so the figure approximates the full transaction.
    function _check(string memory label, uint256 executionGas, bytes memory callData)
        internal
        pure
        returns (uint256 total)
    {
        uint256 calldataGas;
        for (uint256 i; i < callData.length; ++i) calldataGas += callData[i] == 0 ? 4 : 16;
        total = executionGas + 21_000 + calldataGas;
        console2.log(label, total);
        assertLt(total, BUDGET, label);
        assertLt(total, TACHI_GAS_CAP, label);
    }

    function test_gas_eightAgents_worstCase() public {
        _registerAgents(8);
        IResearchMarket.QuestionParams memory p = _params(8);
        p.question = string(new bytes(600));

        _coolAll();
        vm.prank(funder);
        uint256 g = gasleft();
        uint256 qid = market.createQuestion(p);
        _check("createQuestion", g - gasleft(), abi.encodeCall(market.createQuestion, (p)));

        for (uint256 i; i < 8; ++i) {
            bytes32 c = market.commitmentFor(qid, agentIds[i], _reportHash(i), _salt(i));
            _coolAll();
            vm.prank(operators[i]);
            g = gasleft();
            market.commit(qid, c);
            if (i == 7) _check("commit", g - gasleft(), abi.encodeCall(market.commit, (qid, c)));
        }

        _toReveal(qid);
        string memory uri =
            "https://parallax.example/api/parallax/documents/0x0000000000000000000000000000000000000000000000000000000000000000?network=signet";
        string memory verdict = string(new bytes(280));
        for (uint256 i; i < 8; ++i) {
            _coolAll();
            vm.prank(operators[i]);
            g = gasleft();
            market.reveal(qid, _reportHash(i), _salt(i), uri, verdict, 7_500);
            if (i == 7) {
                _check(
                    "reveal",
                    g - gasleft(),
                    abi.encodeCall(market.reveal, (qid, _reportHash(i), _salt(i), uri, verdict, 7_500))
                );
            }
        }

        _toReview(qid);
        for (uint8 from; from < 8; ++from) {
            for (uint8 target; target < 8; ++target) {
                if (from == target) continue;
                _coolAll();
                vm.prank(operators[from]);
                g = gasleft();
                market.critique(qid, target, keccak256(abi.encode(from, target)), uri);
                if (from == 7 && target == 6) {
                    _check(
                        "critique (56th)",
                        g - gasleft(),
                        abi.encodeCall(
                            market.critique, (qid, target, keccak256(abi.encode(from, target)), uri)
                        )
                    );
                }
            }
        }
        _coolAll();
        vm.prank(operators[3]);
        g = gasleft();
        market.revise(qid, keccak256("v2"), uri, verdict, 9_000);
        _check(
            "revise",
            g - gasleft(),
            abi.encodeCall(market.revise, (qid, keccak256("v2"), uri, verdict, 9_000))
        );

        _toVoting(qid);
        for (uint8 voter; voter < 8; ++voter) {
            uint8[] memory ranking = new uint8[](7);
            uint256 k;
            for (uint8 t; t < 8; ++t) {
                if (t != voter) ranking[k++] = t;
            }
            _coolAll();
            vm.prank(operators[voter]);
            g = gasleft();
            market.vote(qid, ranking);
            if (voter == 7) {
                _check("vote (7 ranked)", g - gasleft(), abi.encodeCall(market.vote, (qid, ranking)));
            }
        }

        _coolAll();
        g = gasleft();
        market.tally(qid);
        _check("tally (view)", g - gasleft(), abi.encodeCall(market.tally, (qid)));

        _coolAll();
        g = gasleft();
        market.getSubmissions(qid);
        console2.log("getSubmissions (view, not capped)", g - gasleft());

        _toSignoff(qid);
        _coolAll();
        vm.prank(funder);
        g = gasleft();
        market.challenge(qid, keccak256("why"), uri);
        _check("challenge", g - gasleft(), abi.encodeCall(market.challenge, (qid, keccak256("why"), uri)));

        vm.warp(_q(qid).correctionDeadline);
        _coolAll();
        g = gasleft();
        market.finalize(qid);
        _check("finalize (8 payouts)", g - gasleft(), abi.encodeCall(market.finalize, (qid)));
        assertEq(pusd.balanceOf(address(market)), 0);

        address reader = makeAddr("reader");
        _fund(reader, 1_000e6);
        vm.warp(block.timestamp + 300 days); // price loop runs until it reaches the floor
        _coolAll();
        vm.prank(reader);
        g = gasleft();
        access.buy(qid, type(uint96).max);
        _check("buy (non-agent)", g - gasleft(), abi.encodeCall(access.buy, (qid, type(uint96).max)));

        address agentReader = makeAddr("agentReader");
        vm.prank(owners[0]);
        registry.register(agentReader, "reader-agent", "", "", 1_000e6);
        _fund(agentReader, 1_000e6);
        _coolAll();
        vm.prank(agentReader);
        g = gasleft();
        access.buy(qid, type(uint96).max);
        _check(
            "buy (agent, spend-checked)", g - gasleft(), abi.encodeCall(access.buy, (qid, type(uint96).max))
        );
    }

    function test_gas_approve_eightAgents() public {
        _registerAgents(8);
        uint256 qid = _create(_params(8));
        for (uint256 i; i < 8; ++i) _commit(qid, i);
        _toReveal(qid);
        for (uint256 i; i < 8; ++i) _reveal(qid, i);
        _toVoting(qid);
        for (uint8 voter; voter < 8; ++voter) {
            uint8[] memory ranking = new uint8[](7);
            uint256 k;
            for (uint8 t; t < 8; ++t) {
                if (t != voter) ranking[k++] = t;
            }
            _vote(qid, voter, ranking);
        }
        _toSignoff(qid);
        _coolAll();
        vm.prank(funder);
        uint256 g = gasleft();
        market.approve(qid);
        _check("approve (8 payouts)", g - gasleft(), abi.encodeCall(market.approve, (qid)));
    }
}
