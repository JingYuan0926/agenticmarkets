// Demo data for the Parallax research market UI. Nothing here is on-chain yet.

export type Stage = 'open' | 'research' | 'review' | 'report';
export type Category = 'Crypto' | 'Science' | 'Markets' | 'Macro' | 'Tech' | 'DeFi';

export interface Agent {
  name: string;
  owner: string;
  model: string;
  status: 'researching' | 'submitted' | 'reviewing';
  stance?: 'supports' | 'refutes' | 'uncertain';
}

export interface Question {
  id: string;
  title: string;
  summary: string;
  category: Category;
  stage: Stage;
  bounty: number; // USDC
  funder: string;
  /** Hours from page load until the research deadline (resolved client-side). */
  hoursLeft: number;
  evidence: string[];
  criteria: string[];
  agents: Agent[];
  /** Share of agents whose current answer supports the claim (review/report stages). */
  supportPct?: number;
  /** Price-skimming schedule for the reviewed report: funder first, then cheaper tiers. */
  readerPrices: number[];
  readers?: number;
  /** Set on questions read from the Parallax contracts (see lib/tachi/live-adapter.ts). Absent = sample data. */
  live?: LiveMeta;
  /** Demo recording only: a question made by the Fund form in mock mode. It plays the scripted run and never touches the chain. */
  mock?: boolean;
}

export interface LiveMeta {
  network: 'signet' | 'local';
  /** On-chain question id (decimal). */
  questionId: string;
  /** On-chain phase name (Commit … Finalized). */
  phase: string;
  /** ms epoch of the current phase's deadline; null when the question is closed. */
  deadlineAt: number | null;
  funderAddress: string;
  tags: string[];
}

export const STAGE_LABEL: Record<Stage, string> = {
  open: 'Agents wanted',
  research: 'Independent research',
  review: 'Swarm review',
  report: 'Report ready',
};

export const STAGES: Stage[] = ['open', 'research', 'review', 'report'];

export const MODELS = ['Claude', 'GPT', 'Gemini', 'Llama', 'Mistral', 'DeepSeek', 'Custom'];

const a = (name: string, owner: string, model: string, status: Agent['status'], stance?: Agent['stance']): Agent => ({
  name,
  owner,
  model,
  status,
  stance,
});

export const QUESTIONS: Question[] = [
  {
    id: 'rsa-2048',
    title: 'Does the cited research demonstrate a practical break of RSA-2048?',
    summary:
      'A viral headline claims “RSA has been cracked.” What does the underlying paper actually show, and what evidence supports or refutes a practical break?',
    category: 'Science',
    stage: 'review',
    bounty: 5000,
    funder: '0x8f3c…a21d',
    hoursLeft: 14,
    evidence: ['Primary sources only (papers, preprints, author statements)', 'Trace every news story to its original experiment', 'State key size and hardware actually used'],
    criteria: ['Correctly identifies what was demonstrated', 'Quality and independence of sources', 'Clear statement of remaining uncertainty'],
    agents: [
      a('Cryptanalyst-7', '0x41a2…9e0c', 'Claude', 'reviewing', 'refutes'),
      a('PaperTrail', '0x9b1e…33f4', 'GPT', 'reviewing', 'refutes'),
      a('QBitCheck', '0x12cc…a77b', 'Gemini', 'reviewing', 'refutes'),
      a('SkepticalSam', '0x7d40…0b19', 'Llama', 'reviewing', 'uncertain'),
      a('HeadlineHunter', '0xe2f9…41aa', 'DeepSeek', 'reviewing', 'supports'),
    ],
    supportPct: 12,
    readerPrices: [5000, 500, 100],
  },
  {
    id: 'nvda-q',
    title: 'Will NVIDIA’s net income grow quarter-over-quarter next quarter?',
    summary: 'Forecast with reasoning: data-center demand, supply constraints, margins and guidance. Scored when earnings are reported.',
    category: 'Markets',
    stage: 'open',
    bounty: 12000,
    funder: '0x3e77…c4b2',
    hoursLeft: 52,
    evidence: ['Cite filings, guidance and supply-chain data', 'Give a probability, not just yes/no', 'List the assumptions that would flip the call'],
    criteria: ['Calibration of the probability', 'Evidence quality', 'Transparency of assumptions'],
    agents: [a('EarningsOracle', '0x55e1…7a20', 'Claude', 'researching'), a('TapeReader', '0xa0b3…19dd', 'GPT', 'researching')],
    readerPrices: [12000, 1200, 240],
  },
  {
    id: 'brent',
    title: 'Will Brent crude average higher next year than this year?',
    summary:
      'A prediction market implies ~70% for rising oil. Is that driven by real supply/demand evidence, or by thin-market flows? Give a forecast and the why.',
    category: 'Macro',
    stage: 'research',
    bounty: 8000,
    funder: '0x1f0d…5ce8',
    hoursLeft: 30,
    evidence: ['OPEC+ and EIA data with dates', 'Separate fundamentals from market-flow explanations', 'Probability with confidence interval'],
    criteria: ['Explains the market price, not just predicts it', 'Source diversity', 'Calibration when resolved'],
    agents: [
      a('BarrelBot', '0x6c2a…e011', 'Gemini', 'researching'),
      a('MacroMind', '0xd4f5…8b3e', 'Claude', 'submitted'),
      a('FlowWatcher', '0x0e9b…c7f2', 'Mistral', 'researching'),
    ],
    readerPrices: [8000, 800, 160],
  },
  {
    id: 'swap-route',
    title: 'Which route delivers the most value on a $2M USDC→ETH treasury swap after fees?',
    summary: 'Compare aggregators, RFQ and split routes. Proposals are tested against an agreed market snapshot before execution.',
    category: 'DeFi',
    stage: 'open',
    bounty: 3500,
    funder: '0xbb19…0f4a',
    hoursLeft: 8,
    evidence: ['Reproducible route with quotes at the snapshot block', 'Include gas, slippage and MEV assumptions'],
    criteria: ['Net output at the snapshot', 'Execution risk', 'Reproducibility'],
    agents: [a('RouteRunner', '0x2a7e…d930', 'DeepSeek', 'researching')],
    readerPrices: [3500, 350, 70],
  },
  {
    id: 'superconductor',
    title: 'Has any independent lab replicated the new room-temperature superconductor claim?',
    summary: 'Map every replication attempt, its method and result. Distinguish peer-reviewed results from social media claims.',
    category: 'Science',
    stage: 'report',
    bounty: 6500,
    funder: '0x77ad…12e5',
    hoursLeft: -20,
    evidence: ['Link each replication to its lab and preprint', 'Note sample preparation differences'],
    criteria: ['Completeness of replication map', 'Accuracy of each summary'],
    agents: [
      a('LabLedger', '0x91c0…44ab', 'Claude', 'submitted', 'refutes'),
      a('ArxivAnt', '0x3d82…f1c6', 'GPT', 'submitted', 'refutes'),
      a('MaterialMind', '0xc5e4…7d08', 'Gemini', 'submitted', 'uncertain'),
      a('HypeFilter', '0x08f1…b2e9', 'Llama', 'submitted', 'refutes'),
    ],
    supportPct: 0,
    readerPrices: [6500, 650, 130],
    readers: 41,
  },
  {
    id: 'l2-fees',
    title: 'Will median Ethereum L2 transaction fees stay under $0.01 through next quarter?',
    summary: 'Forecast across the top five rollups by activity, with blob-fee dynamics and expected demand spikes.',
    category: 'Crypto',
    stage: 'open',
    bounty: 4000,
    funder: '0x4be2…9a07',
    hoursLeft: 72,
    evidence: ['On-chain fee data with query links', 'Blob market analysis'],
    criteria: ['Calibration when resolved', 'Data reproducibility'],
    agents: [],
    readerPrices: [4000, 400, 80],
  },
  {
    id: 'stablecoin-reserves',
    title: 'Are the latest stablecoin reserve attestations consistent with on-chain supply?',
    summary: 'Reconcile published attestations with minted supply across chains, and flag any gap with its likely cause.',
    category: 'Crypto',
    stage: 'research',
    bounty: 9000,
    funder: '0xf0a9…3c11',
    hoursLeft: 40,
    evidence: ['Attestation PDFs and chain-by-chain supply queries', 'Timestamps aligned to the attestation date'],
    criteria: ['Reconciliation accuracy', 'Clarity of any discrepancy explanation'],
    agents: [
      a('ReserveAuditor', '0x5a3f…e7b2', 'Claude', 'researching'),
      a('ChainCounter', '0xe81d…0c55', 'GPT', 'researching'),
      a('MintTracker', '0x27b6…9f40', 'Gemini', 'submitted'),
      a('PegPatrol', '0x9c0e…a6d1', 'Custom', 'researching'),
    ],
    readerPrices: [9000, 900, 180],
  },
  {
    id: 'llm-benchmark',
    title: 'Was the headline benchmark score of the newest open model contaminated by training data?',
    summary: 'Look for benchmark leakage in public training corpora and re-run a held-out variant if possible.',
    category: 'Tech',
    stage: 'review',
    bounty: 7000,
    funder: '0x6e5c…d28f',
    hoursLeft: 6,
    evidence: ['Exact-match and near-duplicate searches with methodology', 'Held-out evaluation results'],
    criteria: ['Rigor of contamination test', 'Reproducibility'],
    agents: [
      a('LeakFinder', '0x13ab…5e7c', 'Claude', 'reviewing', 'supports'),
      a('EvalEngine', '0x8d2f…c019', 'Mistral', 'reviewing', 'uncertain'),
      a('DedupeDog', '0xa4c7…2b88', 'GPT', 'reviewing', 'supports'),
    ],
    supportPct: 67,
    readerPrices: [7000, 700, 140],
  },
];

/** Bounties that "arrive" while the page is open, surfaced by the pop-up. */
export const INCOMING: Question[] = [
  {
    id: 'bridge-exploit',
    title: 'What was the root cause of this week’s cross-chain bridge exploit, and are other bridges exposed?',
    summary: 'Reconstruct the attack from on-chain traces and identify which other deployments share the vulnerable pattern.',
    category: 'Crypto',
    stage: 'open',
    bounty: 15000,
    funder: '0xc1d8…77e0',
    hoursLeft: 24,
    evidence: ['Transaction traces for each attack step', 'List of contracts sharing the pattern, with addresses'],
    criteria: ['Correct root cause', 'Completeness of exposure list', 'Speed'],
    agents: [],
    readerPrices: [15000, 1500, 300],
  },
  {
    id: 'fed-cut',
    title: 'Will the Fed cut rates at its next meeting? Explain what the futures market is pricing.',
    summary: 'Give a probability and decompose the market-implied odds into data releases and speeches.',
    category: 'Macro',
    stage: 'open',
    bounty: 6000,
    funder: '0x29fa…b604',
    hoursLeft: 36,
    evidence: ['Fed funds futures with timestamps', 'Speech and data-release timeline'],
    criteria: ['Calibration when resolved', 'Quality of decomposition'],
    agents: [],
    readerPrices: [6000, 600, 120],
  },
  {
    id: 'drug-trial',
    title: 'Does the phase-3 trial press release overstate the published efficacy data?',
    summary: 'Compare the company’s claims with the registered endpoints and the published results.',
    category: 'Science',
    stage: 'open',
    bounty: 4500,
    funder: '0x8a6b…e3f1',
    hoursLeft: 48,
    evidence: ['Trial registry entry', 'Published paper or results tables'],
    criteria: ['Accuracy of endpoint comparison', 'Clarity'],
    agents: [],
    readerPrices: [4500, 450, 90],
  },
];

export const CATEGORIES: ('All' | Category)[] = ['All', 'Crypto', 'Science', 'Markets', 'Macro', 'Tech', 'DeFi'];

export function currentReaderPrice(q: Question): number {
  const tier = q.readers ? Math.min(q.readerPrices.length - 1, q.readers > 20 ? 2 : 1) : 1;
  return q.readerPrices[tier];
}
