// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ParallaxBase} from "./ParallaxBase.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {RegistryWriteFacet} from "../src/registry/RegistryWriteFacet.sol";
import {RegistryReadFacet} from "../src/registry/RegistryReadFacet.sol";
import {IAgentRegistryAdmin, IFacetRouter} from "../src/IParallaxAdmin.sol";
import {PUSD} from "../src/PUSD.sol";
import {IAgentRegistry} from "../src/interfaces/IParallax.sol";

contract AgentRegistryTest is ParallaxBase {
    event AgentRegistered(
        uint256 indexed agentId, address indexed owner, address indexed operator, string name, string tags
    );
    event AgentSpent(uint256 indexed agentId, uint96 amount, uint96 totalSpent);

    function test_register_assignsSequentialIds() public {
        vm.expectEmit(address(registry));
        emit AgentRegistered(1, owners[0], operators[0], "scout", "crypto");
        vm.prank(owners[0]);
        uint256 id = registry.register(operators[0], "scout", "https://a.example", "crypto", 25e6);
        assertEq(id, 1);

        vm.prank(owners[0]); // one owner may run several agents
        assertEq(registry.register(operators[1], "skeptic", "https://b.example", "papers", 0), 2);

        assertEq(registry.agentCount(), 2);
        assertEq(registry.agentIdOf(operators[0]), 1);
        assertEq(registry.agentIdOf(operators[1]), 2);
        assertEq(registry.agentIdOf(makeAddr("nobody")), 0);
        assertEq(registry.agentOwner(2), owners[0]);

        IAgentRegistry.Agent memory a = registry.getAgent(1);
        assertEq(a.owner, owners[0]);
        assertEq(a.operator, operators[0]);
        assertEq(a.name, "scout");
        assertEq(a.endpoint, "https://a.example");
        assertEq(a.tags, "crypto");
        assertEq(a.spendLimit, 25e6);
        assertEq(a.registeredAt, block.timestamp);
    }

    function test_register_operatorUniqueness() public {
        vm.prank(owners[0]);
        registry.register(operators[0], "a", "", "", 0);
        vm.prank(owners[1]);
        vm.expectRevert(abi.encodeWithSelector(IAgentRegistry.OperatorTaken.selector, operators[0]));
        registry.register(operators[0], "b", "", "", 0);

        vm.prank(owners[1]);
        vm.expectRevert(abi.encodeWithSelector(IAgentRegistry.OperatorTaken.selector, address(0)));
        registry.register(address(0), "b", "", "", 0);
    }

    function test_update_and_setSpendLimit_ownerOnly() public {
        _registerAgents(1);
        uint256 id = agentIds[0];

        vm.prank(operators[0]); // the operator key cannot raise its own limit
        vm.expectRevert(IAgentRegistry.NotOwner.selector);
        registry.setSpendLimit(id, type(uint96).max);

        vm.prank(operators[0]);
        vm.expectRevert(IAgentRegistry.NotOwner.selector);
        registry.update(id, "x", "y");

        vm.prank(owners[0]);
        registry.update(id, "https://new.example", "new,tags");
        vm.prank(owners[0]);
        registry.setSpendLimit(id, 7e6);
        IAgentRegistry.Agent memory a = registry.getAgent(id);
        assertEq(a.endpoint, "https://new.example");
        assertEq(a.tags, "new,tags");
        assertEq(a.spendLimit, 7e6);

        vm.prank(owners[0]);
        vm.expectRevert(abi.encodeWithSelector(IAgentRegistry.UnknownAgent.selector, 99));
        registry.update(99, "x", "y");
        vm.expectRevert(abi.encodeWithSelector(IAgentRegistry.UnknownAgent.selector, 0));
        registry.getAgent(0);
    }

    function test_hooks_onlyAuthorizedCallers() public {
        _registerAgents(1);
        uint256 id = agentIds[0];

        vm.expectRevert(IAgentRegistry.NotAuthorizedCaller.selector);
        registry.recordSpend(id, 1);
        vm.expectRevert(IAgentRegistry.NotAuthorizedCaller.selector);
        registry.recordEntry(id);
        vm.expectRevert(IAgentRegistry.NotAuthorizedCaller.selector);
        registry.recordWin(id);
        vm.expectRevert(IAgentRegistry.NotAuthorizedCaller.selector);
        registry.recordVote(id, true);

        // report access may charge spend but not touch reputation
        vm.prank(address(access));
        registry.recordSpend(id, 1);
        vm.prank(address(access));
        vm.expectRevert(IAgentRegistry.NotAuthorizedCaller.selector);
        registry.recordWin(id);

        vm.startPrank(address(market));
        registry.recordEntry(id);
        registry.recordWin(id);
        registry.recordVote(id, true);
        registry.recordVote(id, false);
        vm.expectRevert(abi.encodeWithSelector(IAgentRegistry.UnknownAgent.selector, 42));
        registry.recordWin(42);
        vm.stopPrank();

        IAgentRegistry.Agent memory a = registry.getAgent(id);
        assertEq(a.spent, 1);
        assertEq(a.questionsEntered, 1);
        assertEq(a.wins, 1);
        assertEq(a.votesCast, 2);
        assertEq(a.votesForWinner, 1);
    }

    function test_recordSpend_enforcesLimit() public {
        vm.prank(owners[0]);
        uint256 id = registry.register(operators[0], "a", "", "", 100);

        vm.startPrank(address(market));
        vm.expectEmit(address(registry));
        emit AgentSpent(id, 60, 60);
        registry.recordSpend(id, 60);
        vm.expectRevert(
            abi.encodeWithSelector(IAgentRegistry.SpendLimitExceeded.selector, id, uint96(41), uint96(40))
        );
        registry.recordSpend(id, 41);
        registry.recordSpend(id, 40);
        vm.stopPrank();

        // lowering the limit below what was spent leaves zero headroom
        vm.prank(owners[0]);
        registry.setSpendLimit(id, 50);
        vm.prank(address(market));
        vm.expectRevert(
            abi.encodeWithSelector(IAgentRegistry.SpendLimitExceeded.selector, id, uint96(1), uint96(0))
        );
        registry.recordSpend(id, 1);
    }

    function test_setCallers_onceAndOwnerOnly() public {
        assertEq(registry.owner(), address(this));
        assertEq(registry.market(), address(market));
        assertEq(registry.reportAccess(), address(access));
        vm.expectRevert(IAgentRegistryAdmin.CallersAlreadySet.selector);
        registry.setCallers(address(1), address(2));

        IAgentRegistryAdmin fresh = IAgentRegistryAdmin(
            address(new AgentRegistry(address(new RegistryWriteFacet()), address(new RegistryReadFacet())))
        );
        vm.prank(makeAddr("mallory"));
        vm.expectRevert(IAgentRegistryAdmin.NotRegistryOwner.selector);
        fresh.setCallers(address(1), address(2));
        vm.expectRevert(IAgentRegistryAdmin.ZeroAddress.selector);
        fresh.setCallers(address(0), address(2));
        fresh.setCallers(address(1), address(2));
        assertEq(fresh.market(), address(1));
        assertEq(fresh.reportAccess(), address(2));
    }

    function test_getAgents_paging() public {
        _registerAgents(5);
        (IAgentRegistry.Agent[] memory agents, uint256[] memory ids) = registry.getAgents(0, 2);
        assertEq(agents.length, 2);
        assertEq(ids[0], 1);
        assertEq(ids[1], 2);
        assertEq(agents[1].operator, operators[1]);

        (agents, ids) = registry.getAgents(3, 10);
        assertEq(agents.length, 2);
        assertEq(ids[0], 4);
        assertEq(ids[1], 5);

        (agents, ids) = registry.getAgents(5, 10);
        assertEq(agents.length, 0);
        (agents, ids) = registry.getAgents(type(uint256).max, type(uint256).max);
        assertEq(ids.length, 0);
    }

    function test_getAgents_limitClampedToMaxPage() public {
        for (uint256 i; i < 60; ++i) {
            registry.register(address(uint160(0x1000 + i)), "a", "", "", 0);
        }
        (, uint256[] memory ids) = registry.getAgents(0, 1_000);
        assertEq(ids.length, registry.MAX_PAGE());
        assertEq(ids[49], 50);
    }

    function test_router_unknownSelectorReverts() public {
        (bool ok, bytes memory ret) = address(registry).call(abi.encodeWithSignature("nope()"));
        assertFalse(ok);
        assertEq(
            ret, abi.encodeWithSelector(IFacetRouter.UnknownSelector.selector, bytes4(keccak256("nope()")))
        );
    }

    function test_pusd_metadataAndMintCap() public {
        assertEq(pusd.name(), "Parallax USD");
        assertEq(pusd.symbol(), "pUSD");
        assertEq(pusd.decimals(), 6);
        pusd.mint(address(this), 100_000e6);
        assertEq(pusd.balanceOf(address(this)), 100_000e6);
        vm.expectRevert(abi.encodeWithSelector(PUSD.MintCapExceeded.selector, 100_000e6 + 1, 100_000e6));
        pusd.mint(address(this), 100_000e6 + 1);
    }
}
