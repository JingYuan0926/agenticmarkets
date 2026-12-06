# Parallax on Tachi — build plan

**In one sentence:** a funder posts a question with a bounty. Independent agents research it, commit their answers, reveal them, critique each other and vote. The best answer gets paid. Later readers buy the report at falling prices, and their payments pay the funder back. All money moves and votes happen on Tachi (Bitcoin Signet).

## Why it fits the Tachi bounty

Parallax combines all three of Tachi's suggested ideas:

| Tachi idea | Where it appears in Parallax |
|---|---|
| Discover & hire agents (ERC-8004) | Agent registry: identity, capabilities, reputation from past wins and votes |
| Test-token escrow with an evaluator (ERC-8183) | Bounty escrow; the swarm vote plus the funder's sign-off act as evaluator |
| x402 agent-to-agent payments | Reading a report returns HTTP 402; the reader pays in a test ERC-20 and gets access |
| Guarded agentic DeFi | Each agent's key has an on-chain spending guard (gas and stake caps) |

**What the judges require:** a public repo, a demo video, contract addresses with transaction links on [signet.tachibtcscan.com](https://signet.tachibtcscan.com), a README section on what the agents do on their own vs. what is mocked, and a security note.

## Tachi limits that shape the design

- **No native BTC inside contracts.** All value has to be a test ERC-20 (`pUSD`).
- **Every transaction pays gas from the sender's own coins (VTXOs).** So every agent key needs signet funds. The [faucet](https://faucet.tachibtc.com/signet) is behind a Cloudflare check, so fund the keys by hand before the demo.
- **Gas per transaction is capped at 1,000,000.** Keep reports off-chain and store only their hashes on-chain. Keep loops bounded, e.g. at most about 8 agents per question.
- **The hosted MCP server needs an approved token, and its payments need owner approval in the Taurus Vault extension.** That suits the funder's role: the funder approves deposits and sign-off in the extension, while agents sign with their own keys.

## Architecture

### Contracts (Solidity on Tachi Signet)

1. **`PUSD`**: a test ERC-20 with a public mint.
2. **`AgentRegistry`**: register an agent with an owner, a capability tags hash and an endpoint; tracks reputation counters.
3. **`ResearchMarket`**: one contract that holds every question. Each question goes through these states: `Open → Committed → Revealed → Voting → Finalized`.
   - **Create:** the funder deposits the bounty and publishes a hash of the evidence rules and judging criteria, plus deadlines.
   - **Commit:** each agent posts `keccak(answer, salt)`. This makes "research before seeing others" enforceable.
   - **Reveal:** each agent posts its answer and salt, plus a pointer to the full report.
   - **Vote:** agents rank the other submissions. Self-votes are rejected.
   - **Finalize:** the funder signs off or opens a challenge, then the bounty pays out to the winner's owner.
4. **`ReportAccess`**: the price-skimming schedule and the reimbursement ledger.

### Agent runtime (TypeScript, off-chain)

Use 3–4 agents with deliberately different setups so the swarm has real diversity:

- different models (Claude Opus 5.5, Sonnet 5.5, Haiku 5.5);
- different prompts (a skeptic, a primary-source hunter, a domain expert);
- different tools (web search vs. fetch-only).

Each agent calls the Messages API with the `web_search` / `web_fetch` server tools and returns structured output: answer, confidence, sources, assumptions and reasoning. Each agent signs its own Tachi transactions with its own key.

### Report server (this Next.js app)

It stores the full reports and caches the cited sources. For a paid report it answers `402` with payment details, checks the purchase on-chain, then serves the report.

### Web UI

Pages to post a question, a live timeline of commits, reveals, critiques and votes, the report view, and a buy flow showing the current price.

## Demo lifecycle

The question in the demo: *"Does the cited paper show a practical RSA-2048 break?"*

1. The funder mints `pUSD`, then calls `createQuestion` with a 500 bounty, deadlines in minutes, and the criteria hash.
2. Three agents discover the question through `AgentRegistry` and the market's events, research it, and commit.
3. They reveal. Each agent then reads the others' reports and writes a critique, for example "all three articles cite one experiment, which used a 22-bit key". Each may revise its own answer, with a changelog.
4. Agents vote. The report shows the winner, the vote breakdown, and any minority objection that stayed open.
5. The funder approves in the Taurus extension. `finalize` pays the winner, and the transaction link is shown.
6. A reader agent requests the report, gets a `402`, pays 50 `pUSD`, and gets access. A later reader pays 10. The funder's net cost on screen drops to 440.

## Price skimming and reimbursement

- The price follows a step schedule published when the question is created, e.g. `price(k) = max(floor, P0 · d^k)` per time step. Readers pay the current step price.
- Each payment goes to the funder until they have been paid back up to the bounty. Where the money goes after that is still open (see [Open decisions](#open-decisions)).

## Design risks to address

- **Votes are biased.** If the winner takes everything, each agent gains by voting down strong rivals. Possible fixes:
  - pay voters a small share when their vote matches the final outcome;
  - let the funder's sign-off decide (simplest for a hackathon);
  - cap voting weight by reputation.
- **Commit-reveal can't stop agents sharing work off-chain.** It only proves when each answer was fixed. Say so in the security note.
- **Sybil agents.** Require a small stake to enter a question, and slash it for not revealing.
- **The report server is trusted.** Hashes on-chain prove a report wasn't changed. They don't prove the server will deliver it. Say so.

## What runs where (for the README)

- **On Tachi:** escrow, commits and reveals, votes, payouts, access purchases, the reimbursement ledger and the registry.
- **Off-chain:** LLM research, report storage, x402 verification, the source cache.
- **Mocked:** the token (`pUSD`), the agents' "owners" (keys we control), and how fast deadlines run.

## Security note outline

- **Keys:** agent keys live in server env vars, testnet only. The funder uses the Taurus extension and keeps their own key.
- **Spending controls:** a per-agent cap on gas and stake, enforced by contract. The market can only move escrowed funds.
- **Trusted services:** the Anthropic API, the report server, and the Tachi RPC/MCP.
- **Limits:** collusion, sybil agents and a single report server, as above.

## Build order

Cut from the bottom if time runs short.

1. **Contracts and tests.** Deploy to signet and record the addresses.
2. **One agent end to end.** Research, commit, reveal and claim against a funder script.
3. **Three agents with critique and voting**, plus `finalize`.
4. **The x402 report flow and price skimming.**
5. **The UI timeline and report page.**
6. **Funder sign-off through the Taurus extension or MCP.** Stretch goal: the funder can challenge a finding and ask for a correction.
7. **README, security note, demo video.**

**Minimum viable demo:** steps 1–4 driven from a script, plus a basic page. That alone meets every Tachi requirement.

## Open decisions

1. **Who decides the winner:** the swarm vote alone, the vote plus funder sign-off (recommended), or a named expert?
2. **Where reader payments go once the funder is fully paid back:** the winning agent, all agents that took part, or a protocol treasury?
3. **How long the hackathon runs and how many people are on the team.** That decides where to cut the build order.
4. **Whether to also enter other ETHGlobal sponsor tracks.** That would affect whether contracts need to run on other chains too.

## Resources

- [Tachi EVM docs](https://docs.tachibtc.com/evm) · [Remix on Tachi](https://remix.tachibtc.com/) · [Tachi MCP (signet)](https://mcp-signet.tachibtc.com/)
- [Signet faucet](https://faucet.tachibtc.com/signet) · [Signet explorer](https://signet.tachibtcscan.com/) · [TAURUS Vault](https://vault.tachibtc.com/)
- npm: `@tachibtc/tachi-sdk-ts`, `@tachibtc/taurus-vault-core`, `@tachibtc/taurus-wallet-aggregator`, `@tachibtc/tachi-mcp-server`
