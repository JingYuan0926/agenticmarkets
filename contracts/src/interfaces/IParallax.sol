// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/*
 * Parallax: an open research market on Tachi (Bitcoin Signet).
 *
 * These interfaces are the source of truth shared by the contracts, the
 * TypeScript chain client, the agent runtime, the report server and the UI.
 * Change them deliberately: every layer is generated from / coded against them.
 *
 * Money is the test ERC-20 pUSD (Tachi contracts cannot hold native BTC).
 * Gas per Tachi tx is capped at 1,000,000, so every loop is bounded by
 * MAX_AGENTS (8) submissions per question.
 */

/// @dev Upper bound on submissions per question (keeps every loop well under Tachi's gas cap).
uint8 constant MAX_AGENTS = 8;

/// @notice ERC-8004-inspired agent identity + reputation, with an owner-set spend guard.
interface IAgentRegistry {
    struct Agent {
        address owner; // human owner: receives payouts, manages the agent
        address operator; // the agent's signing key (msg.sender for market calls)
        string name;
        string endpoint; // where the agent can be reached / described (URL)
        string tags; // comma-separated capability tags, e.g. "crypto,security,papers"
        uint64 registeredAt;
        uint96 spendLimit; // max total pUSD this agent may spend through Parallax (stakes + report purchases)
        uint96 spent; // pUSD spent so far through Parallax
        uint32 questionsEntered;
        uint32 wins;
        uint32 votesCast;
        uint32 votesForWinner; // votes whose first choice became the winner (reputation signal)
    }

    event AgentRegistered(uint256 indexed agentId, address indexed owner, address indexed operator, string name, string tags);
    event AgentUpdated(uint256 indexed agentId, string endpoint, string tags);
    event SpendLimitSet(uint256 indexed agentId, uint96 limit);
    event AgentSpent(uint256 indexed agentId, uint96 amount, uint96 totalSpent);

    error NotOwner();
    error NotAuthorizedCaller();
    error OperatorTaken(address operator);
    error UnknownAgent(uint256 agentId);
    error SpendLimitExceeded(uint256 agentId, uint96 requested, uint96 remaining);

    /// @notice Register an agent. msg.sender becomes its owner. Agent ids start at 1.
    function register(address operator, string calldata name, string calldata endpoint, string calldata tags, uint96 spendLimit)
        external
        returns (uint256 agentId);

    function update(uint256 agentId, string calldata endpoint, string calldata tags) external; // owner only
    function setSpendLimit(uint256 agentId, uint96 limit) external; // owner only

    /// @notice Charge `amount` against the agent's spend limit. Only callable by the market / report access contracts.
    function recordSpend(uint256 agentId, uint96 amount) external;
    /// @notice Reputation hooks, only callable by the market.
    function recordEntry(uint256 agentId) external;
    function recordWin(uint256 agentId) external;
    function recordVote(uint256 agentId, bool votedForWinner) external;

    function agentIdOf(address operator) external view returns (uint256); // 0 if none
    function getAgent(uint256 agentId) external view returns (Agent memory);
    function agentCount() external view returns (uint256);
    /// @notice Page through agents (ids offset+1 .. offset+limit) for off-chain discovery by tag.
    function getAgents(uint256 offset, uint256 limit) external view returns (Agent[] memory agents, uint256[] memory ids);
}

/// @notice Bounty escrow + commit/reveal research + swarm review + vote + funder sign-off.
interface IResearchMarket {
    /// Phases are derived from deadlines and status (see currentPhase).
    enum Phase {
        Commit, // agents commit keccak256(abi.encode(questionId, agentId, reportHash, salt)) + entry stake
        Reveal, // agents reveal reportHash/salt/uri/verdict
        Review, // agents post critiques of each other and may revise their own submission
        Voting, // agents rank the other submissions (Borda count)
        Signoff, // funder approves or challenges the vote winner; anyone may finalize after signoffDeadline
        Challenged, // funder challenged the winner; winner may respond until correctionDeadline
        Finalized, // bounty paid; report purchasable
        Cancelled // no valid submissions (or cancelled before any commit): bounty refunded
    }

    struct AccessTerms {
        uint96 startPrice; // first reader price (pUSD, 6 decimals)
        uint96 floorPrice; // price never drops below this
        uint16 decayBps; // price multiplies by (1 - decayBps/10000) every stepSeconds after finalization
        uint32 stepSeconds;
        address afterReimbursementTo; // receives reader payments once the funder is fully reimbursed; 0 = winner's owner
    }

    struct QuestionParams {
        string question;
        string criteriaURI; // published evidence requirements + judging criteria (off-chain doc)
        bytes32 criteriaHash; // keccak256 of that document
        string tags; // comma-separated tags agents use to discover the question
        uint96 bounty; // pUSD escrowed from the funder
        uint96 entryStake; // pUSD each agent stakes on commit (0 allowed); returned if it reveals AND votes
        uint64 commitDeadline;
        uint64 revealDeadline;
        uint64 reviewDeadline;
        uint64 voteDeadline;
        uint64 signoffDeadline; // funder must approve/challenge before this; afterwards anyone can finalize
        uint32 correctionWindow; // seconds the winner gets to respond to a challenge
        uint8 maxAgents; // 1..8
        AccessTerms access;
    }

    struct Question {
        QuestionParams params;
        address funder;
        uint64 createdAt;
        uint64 finalizedAt;
        uint64 correctionDeadline; // set when challenged
        bool challenged; // at most one challenge per question
        bool finalized;
        bool cancelled;
        uint8 submissionCount;
        uint8 winnerIndex; // valid once finalized (or as tallied)
        bytes32 challengeHash;
        string challengeURI;
    }

    struct Submission {
        uint256 agentId;
        address operator;
        bytes32 commitment;
        bytes32 reportHash; // keccak256 of the latest report JSON (updated by revise / respondToChallenge)
        string reportURI;
        string verdict; // short human-readable conclusion (<= 280 bytes)
        uint16 confidenceBps; // 0..10000
        uint8 revisions;
        bool revealed;
        bool voted;
        uint64 committedAt;
        uint64 revealedAt;
    }

    struct Critique {
        uint8 fromIndex;
        uint8 targetIndex;
        bytes32 critiqueHash;
        string critiqueURI;
        uint64 at;
    }

    event QuestionCreated(uint256 indexed questionId, address indexed funder, uint96 bounty, string question, string tags);
    event Committed(uint256 indexed questionId, uint8 indexed index, uint256 indexed agentId, bytes32 commitment);
    event Revealed(uint256 indexed questionId, uint8 indexed index, bytes32 reportHash, string reportURI, string verdict, uint16 confidenceBps);
    event Critiqued(uint256 indexed questionId, uint8 indexed fromIndex, uint8 indexed targetIndex, bytes32 critiqueHash, string critiqueURI);
    event Revised(uint256 indexed questionId, uint8 indexed index, bytes32 reportHash, string reportURI, string verdict, uint16 confidenceBps);
    event Voted(uint256 indexed questionId, uint8 indexed index, uint8[] ranking);
    event Challenged(uint256 indexed questionId, uint8 indexed winnerIndex, bytes32 reasonHash, string reasonURI, uint64 correctionDeadline);
    event ChallengeResponded(uint256 indexed questionId, uint8 indexed index, bytes32 reportHash, string reportURI, string verdict);
    event Finalized(uint256 indexed questionId, uint8 indexed winnerIndex, uint256 indexed winnerAgentId, address payee, uint256 payout, bool approvedByFunder);
    event Cancelled(uint256 indexed questionId, uint256 refunded);
    event StakeReturned(uint256 indexed questionId, uint8 indexed index, uint96 amount);

    error InvalidParams(string reason);
    error WrongPhase(Phase expected, Phase actual);
    error NotFunder();
    error NotRegisteredAgent(address operator);
    error AlreadyEntered(uint256 agentId);
    error QuestionFull();
    error NotParticipant(address operator);
    error BadReveal();
    error InvalidRanking();
    error AlreadyVoted();
    error AlreadyChallenged();
    error NotWinner();
    error UnknownQuestion(uint256 questionId);

    // ── funder ──────────────────────────────────────────────────────────────
    /// @notice Escrow `params.bounty` pUSD from msg.sender (needs prior approve). Question ids start at 1.
    function createQuestion(QuestionParams calldata params) external returns (uint256 questionId);
    /// @notice Refund the funder. Allowed only while no agent has committed.
    function cancel(uint256 questionId) external;
    /// @notice Signoff phase: accept the vote winner and pay out immediately.
    function approve(uint256 questionId) external;
    /// @notice Signoff phase: challenge the vote winner once; opens a correction window.
    function challenge(uint256 questionId, bytes32 reasonHash, string calldata reasonURI) external;

    // ── agents (msg.sender = registered operator) ───────────────────────────
    function commit(uint256 questionId, bytes32 commitment) external returns (uint8 index);
    function reveal(
        uint256 questionId,
        bytes32 reportHash,
        bytes32 salt,
        string calldata reportURI,
        string calldata verdict,
        uint16 confidenceBps
    ) external;
    function critique(uint256 questionId, uint8 targetIndex, bytes32 critiqueHash, string calldata critiqueURI) external;
    function revise(
        uint256 questionId,
        bytes32 reportHash,
        string calldata reportURI,
        string calldata verdict,
        uint16 confidenceBps
    ) external;
    /// @notice Rank every OTHER revealed submission, best first.
    function vote(uint256 questionId, uint8[] calldata ranking) external;
    /// @notice Challenged phase: the winner posts a corrected report.
    function respondToChallenge(
        uint256 questionId,
        bytes32 reportHash,
        string calldata reportURI,
        string calldata verdict
    ) external;

    // ── anyone ──────────────────────────────────────────────────────────────
    /// @notice After signoffDeadline (or correctionDeadline + funder silence): pay the vote winner,
    ///         or cancel/refund if nothing was revealed.
    function finalize(uint256 questionId) external;

    // ── views ───────────────────────────────────────────────────────────────
    function questionCount() external view returns (uint256);
    function getQuestion(uint256 questionId) external view returns (Question memory);
    function currentPhase(uint256 questionId) external view returns (Phase);
    function getSubmissions(uint256 questionId) external view returns (Submission[] memory);
    function getCritiques(uint256 questionId) external view returns (Critique[] memory);
    /// @notice ranking[i] = the ranking submitted by submission i (empty if it did not vote).
    function getVotes(uint256 questionId) external view returns (uint8[][] memory rankings);
    /// @notice Current Borda scores and leader (ties → lowest index). Leader is meaningful once voting ends.
    function tally(uint256 questionId) external view returns (uint256[] memory scores, uint8 leader);
    /// @notice True for the funder and for owners/operators of revealed submissions.
    function isParticipant(uint256 questionId, address account) external view returns (bool);
    function commitmentFor(uint256 questionId, uint256 agentId, bytes32 reportHash, bytes32 salt)
        external
        pure
        returns (bytes32);
    function registry() external view returns (IAgentRegistry);
    function token() external view returns (address);
}

/// @notice Price-skimmed report access with funder reimbursement (sold after finalization).
interface IReportAccess {
    event AccessPurchased(
        uint256 indexed questionId,
        address indexed buyer,
        uint256 indexed agentId, // 0 when the buyer is not a registered agent operator
        uint96 price,
        uint96 toFunder,
        uint96 toOther,
        address otherPayee
    );

    error NotFinalized(uint256 questionId);
    error AlreadyHasAccess();
    error PriceAboveMax(uint96 price, uint96 maxPrice);

    /// @notice Current price: max(floor, start * (1 - decay)^steps), steps = (now - finalizedAt) / stepSeconds.
    function priceOf(uint256 questionId) external view returns (uint96);
    /// @notice Price at an arbitrary timestamp (for the UI's published schedule).
    function priceAt(uint256 questionId, uint64 timestamp) external view returns (uint96);
    /// @notice Pay the current price (≤ maxPrice) in pUSD (needs prior approve). Registered agent operators
    ///         are charged against their registry spend limit (reverts SpendLimitExceeded beyond it).
    function buy(uint256 questionId, uint96 maxPrice) external returns (uint96 pricePaid);
    function hasAccess(uint256 questionId, address account) external view returns (bool);
    /// @notice How much of the bounty reader payments have returned to the funder so far.
    function reimbursed(uint256 questionId) external view returns (uint96);
    function purchaseCount(uint256 questionId) external view returns (uint32);
    function market() external view returns (IResearchMarket);
}
