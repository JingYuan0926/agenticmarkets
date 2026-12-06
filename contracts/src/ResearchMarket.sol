// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IResearchMarket} from "./interfaces/IParallax.sol";
import {IResearchMarketAdmin} from "./IParallaxAdmin.sol";
import {FacetRouter} from "./FacetRouter.sol";

/// @title ResearchMarket
/// @notice Bounty escrow + commit/reveal research + critiques + Borda vote + funder sign-off, for every question.
///         Serves the IResearchMarketAdmin ABI (IResearchMarket + accessInfo) by delegating to nine facets that
///         share ERC-7201 storage (see market/MarketBase.sol). Escrowed pUSD is held at this address.
/// @dev Facet order in the constructor array: create, commit, reveal, review, challenge, settlement, query,
///      questionView, submissionView.
contract ResearchMarket is FacetRouter {
    uint256 public constant FACET_COUNT = 9;

    address public immutable createFacet; // createQuestion
    address public immutable commitFacet; // commit, cancel
    address public immutable revealFacet; // reveal, revise, respondToChallenge
    address public immutable reviewFacet; // critique, vote
    address public immutable challengeFacet; // challenge
    address public immutable settlementFacet; // approve, finalize
    address public immutable queryFacet; // scalar views + accessInfo
    address public immutable questionViewFacet; // getQuestion, getCritiques
    address public immutable submissionViewFacet; // getSubmissions, getVotes

    constructor(address[FACET_COUNT] memory facets) {
        for (uint256 i; i < FACET_COUNT; ++i) {
            if (facets[i] == address(0)) revert ZeroFacet();
        }
        createFacet = facets[0];
        commitFacet = facets[1];
        revealFacet = facets[2];
        reviewFacet = facets[3];
        challengeFacet = facets[4];
        settlementFacet = facets[5];
        queryFacet = facets[6];
        questionViewFacet = facets[7];
        submissionViewFacet = facets[8];
    }

    function _facetFor(bytes4 s) internal view override returns (address) {
        if (s == IResearchMarket.createQuestion.selector) return createFacet;
        if (s == IResearchMarket.commit.selector || s == IResearchMarket.cancel.selector) return commitFacet;
        if (
            s == IResearchMarket.reveal.selector || s == IResearchMarket.revise.selector
                || s == IResearchMarket.respondToChallenge.selector
        ) return revealFacet;
        if (s == IResearchMarket.critique.selector || s == IResearchMarket.vote.selector) return reviewFacet;
        if (s == IResearchMarket.challenge.selector) return challengeFacet;
        if (s == IResearchMarket.approve.selector || s == IResearchMarket.finalize.selector) {
            return settlementFacet;
        }
        if (
            s == IResearchMarket.questionCount.selector || s == IResearchMarket.currentPhase.selector
                || s == IResearchMarket.tally.selector || s == IResearchMarket.isParticipant.selector
                || s == IResearchMarket.commitmentFor.selector || s == IResearchMarket.registry.selector
                || s == IResearchMarket.token.selector || s == IResearchMarketAdmin.accessInfo.selector
        ) return queryFacet;
        if (s == IResearchMarket.getQuestion.selector || s == IResearchMarket.getCritiques.selector) {
            return questionViewFacet;
        }
        if (s == IResearchMarket.getSubmissions.selector || s == IResearchMarket.getVotes.selector) {
            return submissionViewFacet;
        }
        return address(0);
    }
}
