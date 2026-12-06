// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAgentRegistry} from "../src/interfaces/IParallax.sol";
import {IAgentRegistryAdmin, IResearchMarketAdmin} from "../src/IParallaxAdmin.sol";
import {PUSD} from "../src/PUSD.sol";
import {AgentRegistry} from "../src/AgentRegistry.sol";
import {RegistryWriteFacet} from "../src/registry/RegistryWriteFacet.sol";
import {RegistryReadFacet} from "../src/registry/RegistryReadFacet.sol";
import {ResearchMarket} from "../src/ResearchMarket.sol";
import {MarketCreateFacet} from "../src/market/MarketCreateFacet.sol";
import {MarketCommitFacet} from "../src/market/MarketCommitFacet.sol";
import {MarketRevealFacet} from "../src/market/MarketRevealFacet.sol";
import {MarketReviewFacet} from "../src/market/MarketReviewFacet.sol";
import {MarketChallengeFacet} from "../src/market/MarketChallengeFacet.sol";
import {MarketSettlementFacet} from "../src/market/MarketSettlementFacet.sol";
import {MarketQueryFacet} from "../src/market/MarketQueryFacet.sol";
import {MarketQuestionViewFacet} from "../src/market/MarketQuestionViewFacet.sol";
import {MarketSubmissionViewFacet} from "../src/market/MarketSubmissionViewFacet.sol";
import {ReportAccess} from "../src/ReportAccess.sol";

struct ParallaxContracts {
    PUSD pusd;
    IAgentRegistryAdmin registry;
    IResearchMarketAdmin market;
    ReportAccess access;
}

/// @notice The canonical deploy sequence (one contract per transaction: each stays under Tachi's 1M gas cap).
///         scripts/parallax/deploy.ts must follow the same order and constructor arguments:
///          1. PUSD()
///          2. RegistryWriteFacet()                3. RegistryReadFacet()
///          4. AgentRegistry(writeFacet, readFacet)            — deployer becomes registry owner
///          5-13. the nine market facets, each (pusd, registry), in this order:
///                MarketCreateFacet, MarketCommitFacet, MarketRevealFacet, MarketReviewFacet,
///                MarketChallengeFacet, MarketSettlementFacet, MarketQueryFacet,
///                MarketQuestionViewFacet, MarketSubmissionViewFacet
///         14. ResearchMarket(address[9] facets)                — same order as above
///         15. ReportAccess(market, pusd, registry)
///         16. registry.setCallers(market, access)                — from the deployer (a call, not a deploy)
library ParallaxDeploy {
    function deployAll() internal returns (ParallaxContracts memory c) {
        c.pusd = new PUSD();
        c.registry = IAgentRegistryAdmin(
            address(new AgentRegistry(address(new RegistryWriteFacet()), address(new RegistryReadFacet())))
        );
        c.market = deployMarket(c.pusd, c.registry);
        c.access = new ReportAccess(c.market, c.pusd, c.registry);
        c.registry.setCallers(address(c.market), address(c.access));
    }

    function deployMarket(IERC20 token, IAgentRegistry registry) internal returns (IResearchMarketAdmin) {
        address[9] memory facets = [
            address(new MarketCreateFacet(token, registry)),
            address(new MarketCommitFacet(token, registry)),
            address(new MarketRevealFacet(token, registry)),
            address(new MarketReviewFacet(token, registry)),
            address(new MarketChallengeFacet(token, registry)),
            address(new MarketSettlementFacet(token, registry)),
            address(new MarketQueryFacet(token, registry)),
            address(new MarketQuestionViewFacet(token, registry)),
            address(new MarketSubmissionViewFacet(token, registry))
        ];
        return IResearchMarketAdmin(address(new ResearchMarket(facets)));
    }
}
