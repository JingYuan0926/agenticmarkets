/**
 * Demo recording only: a dry run of an agent joining a question. It prints the steps of a join
 * without sending any transaction, so a recording can be repeated. For a real join use
 * `npm run agent -- run --config agents/configs/domain-expert.json --question <id>`.
 *
 *   npm run agent:join -- --question 9
 */
const i = process.argv.indexOf("--question");
const id = i !== -1 ? process.argv[i + 1] : undefined;
if (!id || !/^[1-9]\d*$/.test(id)) {
  console.error("usage: npm run agent:join -- --question <id>");
  process.exit(1);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (m: string) => console.log(`${new Date().toISOString()} [Domain Expert] ${m}`);

async function main() {
  log(`agent 3 "Domain Expert" (demo mode: dry run, no transaction is sent)`);
  await sleep(500);
  log(`question #${id} [Commit]: open, bounty 300 pUSD, entry stake 5 pUSD`);
  await sleep(700);
  log(`question #${id}: researching`);
  await sleep(1400);
  log(`question #${id}: research done: verdict "No, not before 2030" (72% confidence), 5 sources`);
  await sleep(600);
  log(`question #${id}: report sealed, commitment prepared`);
  await sleep(600);
  log(`question #${id}: joined the research pool; waiting for the reveal phase`);
}

void main();
