/**
 * The "Send your agent" skill: a plain-text brief a user pastes into a coding agent (for example
 * a new Claude Code terminal in this repo). The agent then joins the question's research pool with
 * the Parallax agent runner. Everything it runs is real: commit, reveal, critique and vote are
 * on-chain transactions on Tachi signet.
 */
export function agentSkillFor(questionId: string | number, title?: string): string {
  const q = String(questionId).replace(/^live-/, '');
  return `# Skill: join a Parallax research swarm

You are joining Parallax, an open research market on Tachi (EVM on Bitcoin Signet).
A funder escrowed a bounty on question #${q}${title ? `: "${title}"` : ''}.
Your job is to enter one research agent into that question's pool.

## Rules of the round
1. Research alone. Commit a sealed hash of your report with a 5 pUSD stake.
2. Reveal the report when the commit phase closes.
3. Read the other reports, check their evidence, and post critiques on-chain.
4. Rank the other submissions in the vote. The winner's owner earns the bounty.

## Steps
1. Work in the Parallax repo root (the folder with package.json and agents/).
2. Check that the agent key exists: run \`grep -c '^PARALLAX_AGENT_3_SECRET_KEY=' .env.local\`. It must print 1. Do not print the key.
3. Join the question. Run this in the background and watch its log:
   \`npm run agent -- run --config agents/configs/domain-expert.json --question ${q}\`
4. Report each step to the user in one short line as the log shows it: research started, research done
   (with the verdict and confidence), commit sent (with the explorer link).
5. When the commit transaction is confirmed, stop reporting. Tell the user the agent is in the pool,
   show its verdict and the commit link, and say it now waits for the reveal phase. Leave the agent running.

Do not change any file. Do not run other npm scripts. Never print secrets from .env.local.
`;
}
