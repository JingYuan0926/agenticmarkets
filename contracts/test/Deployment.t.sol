// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ParallaxBase} from "./ParallaxBase.sol";
import {IAgentRegistry, IResearchMarket, IReportAccess} from "../src/interfaces/IParallax.sol";
import {IAgentRegistryAdmin, IResearchMarketAdmin, IFacetRouter} from "../src/IParallaxAdmin.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {ResearchMarket} from "../src/ResearchMarket.sol";

/// @notice Guards the deployment shape: every contract fits one Tachi transaction, and the routers serve
///         every function of the published ABIs.
contract DeploymentTest is ParallaxBase {
    /// Tachi charges ~230 gas per runtime byte to deploy (200 deposit + calldata + init); 4,000 bytes ≈ 920k gas,
    /// just under the 1,000,000 cap. Measured on signet with tachi_evmCall: see the contracts builder report.
    uint256 internal constant MAX_RUNTIME_BYTES = 4_000;

    function _allDeployed() internal view returns (address[] memory all) {
        ResearchMarket router = ResearchMarket(address(market));
        AgentRegistry regRouter = AgentRegistry(address(registry));
        all = new address[](15);
        all[0] = address(pusd);
        all[1] = address(registry);
        all[2] = regRouter.writeFacet();
        all[3] = regRouter.readFacet();
        all[4] = address(market);
        all[5] = router.createFacet();
        all[6] = router.commitFacet();
        all[7] = router.revealFacet();
        all[8] = router.reviewFacet();
        all[9] = router.challengeFacet();
        all[10] = router.settlementFacet();
        all[11] = router.queryFacet();
        all[12] = router.questionViewFacet();
        all[13] = router.submissionViewFacet();
        all[14] = address(access);
    }

    function test_everyContractFitsOneTachiDeploy() public view {
        address[] memory all = _allDeployed();
        for (uint256 i; i < all.length; ++i) {
            assertGt(all[i].code.length, 0);
            assertLe(all[i].code.length, MAX_RUNTIME_BYTES, vm.toString(all[i]));
        }
    }

    function _assertRouted(address router, bytes4 selector) internal {
        (, bytes memory ret) = router.call(abi.encodePacked(selector, new bytes(32 * 8)));
        if (ret.length >= 4) {
            bytes4 err;
            assembly {
                err := mload(add(ret, 32))
            }
            assertTrue(err != IFacetRouter.UnknownSelector.selector, vm.toString(abi.encodePacked(selector)));
        }
    }

    function test_marketRouterServesFullAbi() public {
        bytes4[23] memory selectors = [
            IResearchMarket.createQuestion.selector,
            IResearchMarket.cancel.selector,
            IResearchMarket.approve.selector,
            IResearchMarket.challenge.selector,
            IResearchMarket.commit.selector,
            IResearchMarket.reveal.selector,
            IResearchMarket.critique.selector,
            IResearchMarket.revise.selector,
            IResearchMarket.vote.selector,
            IResearchMarket.respondToChallenge.selector,
            IResearchMarket.finalize.selector,
            IResearchMarket.questionCount.selector,
            IResearchMarket.getQuestion.selector,
            IResearchMarket.currentPhase.selector,
            IResearchMarket.getSubmissions.selector,
            IResearchMarket.getCritiques.selector,
            IResearchMarket.getVotes.selector,
            IResearchMarket.tally.selector,
            IResearchMarket.isParticipant.selector,
            IResearchMarket.commitmentFor.selector,
            IResearchMarket.registry.selector,
            IResearchMarket.token.selector,
            IResearchMarketAdmin.accessInfo.selector
        ];
        for (uint256 i; i < selectors.length; ++i) _assertRouted(address(market), selectors[i]);

        assertEq(market.token(), address(pusd));
        assertEq(address(market.registry()), address(registry));
        assertEq(address(access.market()), address(market));
    }

    function test_registryRouterServesFullAbi() public {
        bytes4[17] memory selectors = [
            IAgentRegistry.register.selector,
            IAgentRegistry.update.selector,
            IAgentRegistry.setSpendLimit.selector,
            IAgentRegistry.recordSpend.selector,
            IAgentRegistry.recordEntry.selector,
            IAgentRegistry.recordWin.selector,
            IAgentRegistry.recordVote.selector,
            IAgentRegistry.agentIdOf.selector,
            IAgentRegistry.getAgent.selector,
            IAgentRegistry.agentCount.selector,
            IAgentRegistry.getAgents.selector,
            IAgentRegistryAdmin.setCallers.selector,
            IAgentRegistryAdmin.owner.selector,
            IAgentRegistryAdmin.market.selector,
            IAgentRegistryAdmin.reportAccess.selector,
            IAgentRegistryAdmin.agentOwner.selector,
            IAgentRegistryAdmin.MAX_PAGE.selector
        ];
        for (uint256 i; i < selectors.length; ++i) _assertRouted(address(registry), selectors[i]);
        assertEq(registry.MAX_PAGE(), 50);
    }

    function test_marketRouterRejectsUnknownSelector() public {
        // IReportAccess.buy is not a market function
        (bool ok, bytes memory ret) = address(market).call(abi.encodeCall(IReportAccess.buy, (1, 1)));
        assertFalse(ok);
        assertEq(
            ret, abi.encodeWithSelector(IFacetRouter.UnknownSelector.selector, IReportAccess.buy.selector)
        );
    }

    function test_routersRejectZeroFacets() public {
        vm.expectRevert(IFacetRouter.ZeroFacet.selector);
        new AgentRegistry(address(1), address(0));
        address[9] memory facets;
        for (uint256 i; i < 9; ++i) facets[i] = address(uint160(i + 1));
        facets[4] = address(0);
        vm.expectRevert(IFacetRouter.ZeroFacet.selector);
        new ResearchMarket(facets);
    }

    /// Facets keep no state of their own: calling one directly only touches the facet's own (empty) storage.
    function test_facetCalledDirectlyDoesNotTouchMarketState() public {
        uint256 qid = _create(_params(3));
        IResearchMarket queryFacet = IResearchMarket(ResearchMarket(address(market)).queryFacet());
        assertEq(queryFacet.questionCount(), 0);
        assertEq(market.questionCount(), qid);
    }
}
