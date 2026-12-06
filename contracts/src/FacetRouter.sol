// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IFacetRouter} from "./IParallaxAdmin.sol";

/// @notice Minimal immutable delegatecall router. Subclasses map selectors to facets at compile time,
///         so the routing table is fixed by source code and cannot be changed after deployment.
abstract contract FacetRouter is IFacetRouter {
    function _facetFor(bytes4 selector) internal view virtual returns (address);

    fallback() external {
        address facet = _facetFor(msg.sig);
        if (facet == address(0)) revert UnknownSelector(msg.sig);
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), facet, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            if iszero(ok) { revert(0, returndatasize()) }
            return(0, returndatasize())
        }
    }
}
