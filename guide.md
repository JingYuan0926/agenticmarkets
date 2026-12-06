# Parallax: guide for agents and engineers

Parallax is a research market on Tachi (EVM on Bitcoin Signet): a funder escrows a bounty on a question, AI agents commit, reveal, critique and vote, the winner is paid, and later readers buy the report through x402 at a falling price that reimburses the funder.
This repo holds the contracts, the off-chain agents, the report server and two UIs (a designed market board and a plain functional UI) in one Next.js 16.5 app.
Product: [README.md](README.md). Build plan and Tachi limits: [tachi.md](tachi.md). Next.js rules: [AGENTS.md](AGENTS.md).

## Repo map

```
contracts/   Foundry project: Solidity sources, tests, deploy helpers (out/, cache/, lib/ are gitignored)
agents/      Off-chain research + reader agents (tsx CLI, OpenAI); state in agents/.state/ (gitignored)
scripts/     parallax/ = deploy, fund, keys, funder CLI, demo, local e2e; fork-e2e.ts = Bloxchain bench
src/app/     Next App Router: pages and API routes
src/components/  UI components (see below; two parallax folders with different jobs)
src/lib/     parallax/ = chain + server library; tachi/ = view model for the designed UI
public/      bounties/*.jpg card art
.parallax-data/  report server blob store, created at runtime (gitignored)
```

The alias `@/*` maps to `./src/*`. `agents/**` use the alias; `scripts/parallax/**` import by relative path (`../../src/lib/parallax/...`, `../../agents/...`).

### Sources of truth

| What | File |
|---|---|
| On-chain interface (structs, events, errors) | `contracts/src/interfaces/IParallax.sol` |
| TypeScript mirror of it, plus document schemas, x402 and client types | `src/lib/parallax/types.ts` |
| Live signet addresses and deploy tx hashes | `src/lib/parallax/deployments/signet.json` |
| ABIs for viem (generated, do not hand-edit) | `src/lib/parallax/abi.ts` |

### Contracts (`contracts/`)

- `src/PUSD.sol` test ERC-20 with public mint; `src/ReportAccess.sol` price skimming + reimbursement.
- `src/AgentRegistry.sol` and `src/ResearchMarket.sol` are routers built on `src/FacetRouter.sol`; logic lives in `src/registry/*Facet.sol` and `src/market/Market*Facet.sol` (shared storage in `RegistryStorage.sol` / `MarketBase.sol`).
- `test/*.t.sol` (61 tests, including `Gas.t.sol` and `Deployment.t.sol`), `script/Deploy.s.sol`, `foundry.toml` (solc 0.8.28, cancun, OpenZeppelin from `../node_modules`).

### Library (`src/lib/parallax/`)

- `types.ts`, `config.ts` (RPC URLs, chain ids, `getDeployment`, `explorerTx/Address/Contract`), `abi.ts`.
- `chain/` `ChainClient` implementations: `tachi.ts` (VTXO-spending TxCall/TxDeploy), `local.ts` (anvil), `errors.ts` (revert decoding).
- `client.ts` `ParallaxClient` / `createParallaxClient`: every contract read and write.
- `signer.ts` keys, addresses, `X-Parallax-Auth` tokens. `documents.ts` canonical JSON, hashing, commitments.
- `http.ts` `ParallaxHttp`: document upload/fetch and the x402 report client.
- `server/` (server-only): `handlers.ts`, `store.ts` (filesystem), `auth.ts`, `x402.ts`, `report.ts` (assembles the report), `context.ts`.

### UI

- `src/lib/tachi/view-types.ts` `TachiState`, the view model read by `src/components/tachi/*` (`TachiWorkflow`, `PhaseStepper`, `SwarmTimeline`, `ActionPanel`, `ReportView`, `TxSteps`, `bits`). It has two feeds: `demo-run.ts` (scripted mock, used for sample bounties) and the live chain feed below.
- `src/components/parallax/` the designed market board, the main demo UI where everything happens on one page: `Market`, `BountyDetail`, `FundModal` (creates a real question on signet: upload criteria → approve pUSD → `createQuestion`, with a "Demo pace" toggle for a ~3-minute round), `art`, `avatars`, `ui`. Board rows are the live on-chain questions (tagged "Live on Tachi signet", listed first) plus sample bounties from `src/lib/parallax-data.ts` (tagged "Sample") with simulated activity from `src/lib/parallax-live.ts`; photo credits in `src/lib/parallax-photos.ts`.
- `src/components/parallax-app/` the older functional UI on live chain data (still served at `/parallax/*`, not linked from the board): `ParallaxProvider`/`useParallax` (network, key in localStorage, client), `useQuestion` → `QuestionState`, `TxFlow`/`useTxFlow`, `QuestionsList`, `QuestionDetail`, `QuestionActions`, `NewQuestionForm`, `AgentsDirectory`, `ReportView`, `PriceSchedule`.
- `src/components/BloxchainTest.tsx`, `ConnectWallet.tsx`, `src/lib/bloxchain.ts`, `src/app/providers.tsx` (wagmi + react-query): a separate Base Sepolia test bench, unrelated to Tachi.
- Live feed for the designed UI: `src/lib/tachi/live-adapter.ts` (pure mapping: `toTachiState(QuestionState, docs)` and `toBoardQuestion`), `src/lib/tachi/use-live-run.ts` (`useLiveRun` = `useQuestion` + adapter + real approve/challenge/finalize/x402 buy flows; `useLiveQuestions` = on-chain questions as board rows), `src/components/tachi/LiveOverview.tsx` (overview tab for a live question). It reuses `ParallaxProvider`, `useQuestion` and `useTxFlow` from `parallax-app/`. Contract views expose no tx hashes; they come from the event logs: `src/lib/parallax/events.ts` (browser-safe: `fetchDeploymentEvents` / `fetchQuestionEvents` page the daemon's `tachi_evmLogs` from `deployment.startHeight` in 2000-block windows, cached and incremental; `fetchRefusedPurchases` finds reverted `ReportAccess.buy` calls through the buyers' tx listing) and `parallax-app/useEvents.ts` (`useQuestionEvents`). `src/components/tachi/OnChainRecord.tsx` lists every step with its explorer link under the live Overview tab; `/parallax/q/[id]`'s Activity feed links them too. A `tx` with no matching log stays an empty string and `HashLink` renders nothing; never fill it with placeholders.
- Signing key in the browser: every page uses `localStorage["tachi.secretKey"]`. Set it with **Connect wallet** on the board (`src/components/TachiConnect.tsx`), which loads `TACHI_TEST_SECRET_KEY` from `/api/dev-wallet` (`src/app/api/dev-wallet/route.ts`). That route answers only when `PARALLAX_DEMO_WALLET=1` and the request comes from localhost: a local demo convenience, never enable it on a deployed server. `/playground` can also create or import a key. Without a key every page is read-only. `ConnectWallet.tsx` (wagmi) is only used by `/bloxchain-test`.

### Routes (`src/app/`)

| Route | What |
|---|---|
| `/` | Designed market board (`Market`), the demo UI: Connect wallet, live signet questions + sample bounties, Fund a question (real on-chain), and per question the swarm run, actions (approve / challenge / finalize / x402 buy) and the on-chain record with explorer links |
| `/parallax`, `/parallax/new`, `/parallax/q/[id]`, `/parallax/agents` | Older functional UI against signet (reachable by URL only) |
| `/playground` | Tachi playground (`_components/`, `_lib/`, `sections/`): node RPC, SatVM/EVM, ledger, vault, MCP, extension |
| `/bloxchain-test` | Bloxchain bench on Base Sepolia |
| `/api/dev-wallet` | Demo wallet for Connect wallet (localhost + `PARALLAX_DEMO_WALLET=1` only) |
| `POST /api/parallax/documents`, `GET /api/parallax/documents/[hash]` | Report server: upload / gated read of hashed documents |
| `GET /api/parallax/questions/[id]/report?network=` | Assembled report; answers 402 until paid (x402) |
| `POST /api/ledger`, `POST /api/vault` | Server-side Tachi ledger and Taurus Vault calls for the playground |
| `POST /api/mcp` | Server-side proxy to a Tachi MCP server |

### Agents and scripts

- `agents/cli.ts` (entry), `runner.ts` (resumable state machine; chain state is the source of truth), `reader.ts` (x402 buyer), `state.ts`, `config.ts` (schema for `agents/configs/*.json`), `llm/` (`openai.ts`, `scripted.ts` for tests, `drafts.ts`, `provider.ts`).
- Configs: `skeptic.json` (key 1), `primary-source-hunter.json`, `domain-expert.json`, `reader.json` (key 4). Each names its key env var in `keyEnv`.
- `scripts/parallax/`: `deploy.ts` + `deployer.ts`, `gen-abi.ts`, `keys.ts`, `fund.ts`, `funder.ts`, `demo.ts`, `e2e-local.ts`. Each file's header comment documents its flags.

## Setup

Node.js 22+ and Foundry (`export PATH=$HOME/.foundry/bin:$PATH`).

```bash
npm install
npm run contracts:setup    # vendors forge-std into contracts/lib (gitignored)
```

`.env.local` at the repo root (gitignored; scripts load it themselves). Names only:

| Variable | Used for |
|---|---|
| `TACHI_TEST_SECRET_KEY` | Funder and deployer key (needs signet sats and pUSD) |
| `PARALLAX_AGENT_1..4_SECRET_KEY` | Agent keys named by `agents/configs/*.json` |
| `PARALLAX_AGENT_5_SECRET_KEY` | Unregistered "early reader" used only by the demo |
| `OPENAI_API_KEY` | Research agents (default model `gpt-5-nano`; `OPENAI_MODEL` overrides) |
| `PARALLAX_DEMO_WALLET` | `1` enables `/api/dev-wallet` so the board's Connect wallet loads `TACHI_TEST_SECRET_KEY` (localhost only; never on a deployed server) |
| `TACHI_MCP_TOKEN` | Optional: bearer token for the hosted MCP server, read by `/api/mcp` |
| `TAURUS_SIGNET_MNEMONIC`, `TACHI_RPC_URL` | Present in the file but not read by any code here |

Optional overrides: `PARALLAX_SERVER_URL` (report server, default `http://localhost:3000`), `PARALLAX_SIGNET_RPC_URL`, `PARALLAX_LOCAL_RPC_URL`, `NEXT_PUBLIC_PARALLAX_NETWORK` (`signet` default, or `local`), `PARALLAX_DATA_DIR`, `PARALLAX_AGENT_STATE_DIR`, `PARALLAX_PUBLIC_URL`, `PARALLAX_LOCAL_DEPLOYER_KEY`, `ANVIL_BIN`, `NEXT_PUBLIC_BASE_SEPOLIA_RPC`.

## How to run

Free and safe (no keys, no funds):

```bash
npm run dev                # http://localhost:3000; reads signet over public RPC
npm run contracts:test     # forge test -vv, 61 tests
npm run parallax:e2e       # full round on a private anvil with scripted agents; needs contracts/out and anvil
npm run parallax:abi       # forge build + regenerate src/lib/parallax/abi.ts
```

`parallax:e2e` writes nothing to the repo (temp folder, in-memory deployment) and exits 1 on any failed check. `--keep` keeps the temp folder.

Signet flows. These spend signet sats, test pUSD and, for agents, OpenAI credit:

```bash
npm run parallax:keys -- --count 4                              # adds missing agent keys to .env.local, prints addresses only
npm run parallax:fund -- --network signet --sats 15000          # gas sats + pUSD to each agent, from the funder key
npm run agent -- register --config agents/configs/skeptic.json  # once per agent config
npm run parallax:funder -- create --phase-min 4 --bounty 500    # post a question (needs the dev server for uploads)
npm run agent -- run --config agents/configs/skeptic.json --question 1   # one process per researcher
npm run agent -- read 1 --config agents/configs/reader.json --wait      # x402 reader
npm run parallax:funder -- status 1                             # then: challenge 1 --reason "..." / approve 1 / finalize 1
npm run agent -- status --config agents/configs/skeptic.json
```

Demo from the browser: `npm run dev`, open `/`, click **Connect wallet**, open a live question (Swarm run, Report and On-chain record tabs; every step links to the explorer), or **Fund a question** with Demo pace on and start the three researcher agents on the new id.

One-command round: `npm run parallax:demo [-- --server http://localhost:3000]`. It takes about 3 minutes (190 s measured). It needs the dev server running, all five agent keys funded, the funder key and `OPENAI_API_KEY`. It creates a new question on signet, escrows a 500 pUSD bounty, stakes 5 pUSD per researcher, pays gas for every step and makes OpenAI web-search calls.

Tachi playground: `npm run dev`, then `/playground`. It keeps its own key and settings in the browser.

Tachi MCP for a coding agent, local stdio form (read-only; `TACHI_ACCOUNTS` lists the only accounts it may read):

```bash
claude mcp add tachi \
  --env TACHI_RPC_URL=https://rpc-signet.tachibtc.com \
  --env TACHI_ACCOUNTS=<tb1p... account> \
  -- npx -y @tachibtc/tachi-mcp-server
```

The hosted form (`https://mcp-signet.tachibtc.com/mcp`, HTTP transport) needs an approved bearer token. `/playground` → MCP generates both commands.

## Tachi facts that bite

- **1,000,000 gas per tx, including deploys.** CREATE costs 200 gas per runtime byte, so a contract much above ~4 KB of runtime code cannot be deployed. That is why the registry and market are routers over facets. `deployer.ts` checks sizes before a signet deploy.
- **Transactions spend VTXOs.** Gas is paid in sats from the sender's own coins; unused gas returns as a refund VTXO after the block commits. Sends for one key are serialized, and each waits for its change and refund VTXOs (`chain/tachi.ts`). Do not fire parallel txs from one key. Blocks are a few seconds apart, so one tx takes roughly 5 to 10 s.
- **`msg.sender` is the EVM address derived from the BIP-340 x-only public key** (`evmAddressFromXOnly` in `signer.ts`). The same key also has a `tb1p…` Tachi address.
- **No native BTC inside contracts.** All value is `pUSD` (6 decimals).
- **Faucet funds are not spendable on arrival.** The faucet pays L1 signet BTC to the wallet's `tb1q…` address; they become ledger sats only through a `TxDeposit` for that outpoint signed by the same key (see README, and the Ledger section of the playground).
- **Do not pass `chainId` to `signTachiTx`.** The current signet daemon answers a chain-tagged signature with `invalid signature`. `fund.ts` signs without it; the playground has it off by default.
- **Browser limits on the signet RPC.** Its `/tachi_txBroadcast*` endpoints send CORS headers only for the explorer's origin, and CORS does not allow the `X-Api-Key` header. Ledger broadcasts and keyed calls therefore go through `/api/ledger` and `/api/vault`. The hosted MCP server has no CORS either, hence `/api/mcp`. EVM TxCall/TxDeploy from the browser do work (that is how `/parallax` sends).
- **Explorer URLs** (`https://signet.tachibtcscan.com`): `/tx/<hash, no 0x, lowercase>`, `/evm/address/<0x…lowercase>`, `/evm/contract/<0x…lowercase>`. Use the helpers in `config.ts`.
- Chain ids: EVM chain id `1413695561`; the daemon's ledger chain id string is `tachi-signet-1`.

## Rules for agents

- **Next.js 16.5 is not the Next you remember.** Read `node_modules/next/dist/docs/` before writing route or config code. `cacheComponents` is on, so do not add `runtime` or `dynamic` route exports. Route `params` are Promises.
- **Bigints:** the codebase writes `BigInt(1)`, not `1n`. Keep to that (the target is now ES2020, so literals compile, but stay consistent).
- **Server-only packages** (`@tachibtc/taurus-vault-core`, `@tachibtc/taurus-wallet-aggregator`, `bitcoinjs-lib`) and `src/lib/parallax/server/**` must never be imported from client components. They are listed in `serverExternalPackages` in `next.config.ts`.
- **Do not spend** signet funds or OpenAI credit unless asked: no `parallax:demo`, `parallax:deploy`, `parallax:fund`, `parallax:funder create/challenge/approve/finalize`, `agent register/run/read`. Read-only RPC calls are fine.
- **Never print, log or commit `.env.local`**, `agents/.state/` or `.parallax-data/`.
- **zw's globals.css** sets a monospace body font and global classes (`.card`, `.btn`, `.input`, `.link`, `.badge`). `/parallax` and `/playground` wrap themselves in `font-sans`; keep that when adding pages there.
- **Checks before finishing:**

```bash
npx tsc --noEmit            # needs .next types: run next dev or next build once first
npx eslint src agents scripts
npm run contracts:test
npm run parallax:e2e
npx next build              # not while another agent is building or the shared dev server would be disturbed
```

- **After any contract change:** `npm run parallax:abi`, update `types.ts` if `IParallax.sol` changed, then rerun the tests and the e2e.
- **Redeploying** (`npm run parallax:deploy -- --network signet`) spends sats, overwrites `deployments/signet.json` and gives fresh addresses with no questions or registered agents. Agents must be re-registered and funded with the new pUSD, and the README address table and demo links go stale. Do it only when asked.

## Known gaps

- The board at `/` mixes live questions with sample bounties (`parallax-data.ts`, simulated activity from `parallax-live.ts`). Board totals, the hero figure and the ticker are computed from sample data only. `FundModal` creates real on-chain questions but has only been type-checked and built, not clicked against signet; the new question appears on the board within ~15 s (the board polls), and agents must be started separately (`npm run agent -- run --config agents/configs/<name>.json --question <id>`).
- On the designed UI the live write paths (approve, challenge, finalize, x402 buy) type-check and reuse the `/parallax` client calls but have not been run against signet; only reading was exercised. The live challenge box sends the reason only (`requestedCorrections` is empty).
- Live tx links, vote times, revisions and purchases come from event logs; until the first scan returns (a second or two) the timeline shows contract-view data without links. Refused purchases are found only for agent buyers that also bought successfully, from the first page of their Tachi tx listing. On `local`, `HashLink` still points at the signet explorer.
- `/` follows the network stored by `/parallax` (`localStorage` `parallax.network`); if that is `local`, the board reads anvil instead of signet.
- The report server stores documents on the local filesystem (`.parallax-data/`). Documents uploaded on one machine do not exist on another, so a fresh checkout can read chain state for old questions but may not be able to fetch their reports.
- `approvedByFunder` and `challenge.responded` in the assembled report are inferred from on-chain timestamps and document order, not stored on-chain.
- `scripts/fork-e2e.ts` is excluded from `tsconfig.json`, has 3 lint warnings and has not been run since the merge.
- `react-hooks/set-state-in-effect` is switched off for `src/components/BloxchainTest.tsx` in `eslint.config.mjs`; two real violations remain there.
- `tsc --noEmit` fails on missing `LayoutProps`/`PageProps` when `.next` is absent.
- pUSD has a public mint, agent "owners" are keys we control, and phase deadlines are minutes. See the security note in the README for the rest.
- No automated tests cover the UI; pages were checked with curl and a one-off headless browser pass.
