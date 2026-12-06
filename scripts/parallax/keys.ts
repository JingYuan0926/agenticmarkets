/**
 * Generate agent keys into .env.local (only the ones that are missing) and print their public
 * addresses. Secret keys are never printed.
 *
 *   npm run parallax:keys -- --count 4 --prefix PARALLAX_AGENT
 *
 * Writes PARALLAX_AGENT_1_SECRET_KEY … PARALLAX_AGENT_<count>_SECRET_KEY (1-based).
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "viem";
import { createSigner, tachiAddressFromXOnly, xOnlyPublicKey, parseSecretKey } from "../../src/lib/parallax/signer";

const ROOT = path.resolve(__dirname, "../..");
const ENV_FILE = path.join(ROOT, ".env.local");

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  if (i !== -1) return process.argv[i + 1];
  return process.argv.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1);
}

function parseEnvNames(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (match) values.set(match[1], match[2].trim().replace(/^["']|["']$/g, ""));
  }
  return values;
}

function main() {
  const count = Number(argValue("--count") ?? "4");
  const prefix = argValue("--prefix") ?? "PARALLAX_AGENT";
  if (!Number.isInteger(count) || count < 1 || count > 32) throw new Error("--count must be an integer between 1 and 32");
  if (!/^[A-Z][A-Z0-9_]*$/.test(prefix)) throw new Error("--prefix must be an UPPER_SNAKE_CASE name");

  if (!existsSync(ENV_FILE)) writeFileSync(ENV_FILE, "", { mode: 0o600 });
  const existing = parseEnvNames(readFileSync(ENV_FILE, "utf8"));

  const additions: string[] = [];
  const rows: { name: string; secret: string; created: boolean }[] = [];
  for (let i = 1; i <= count; i++) {
    const name = `${prefix}_${i}_SECRET_KEY`;
    const current = existing.get(name);
    if (current) {
      rows.push({ name, secret: current, created: false });
    } else {
      const secret = bytesToHex(schnorr.utils.randomSecretKey()).slice(2);
      additions.push(`${name}=${secret}`);
      rows.push({ name, secret, created: true });
    }
  }

  if (additions.length) {
    const text = readFileSync(ENV_FILE, "utf8");
    const separator = text.length && !text.endsWith("\n") ? "\n" : "";
    appendFileSync(ENV_FILE, `${separator}${additions.join("\n")}\n`);
  }

  for (const row of rows) {
    const xOnly = xOnlyPublicKey(parseSecretKey(row.secret));
    const signet = createSigner("signet", row.secret);
    const local = createSigner("local", row.secret);
    console.log(`${row.name} ${row.created ? "(new)" : "(existing)"}`);
    console.log(`  tachi:        ${tachiAddressFromXOnly(xOnly)}`);
    console.log(`  signet EVM:   ${signet.address}`);
    console.log(`  local EVM:    ${local.address}`);
  }
  console.log(additions.length ? `appended ${additions.length} key(s) to .env.local` : "no new keys needed");
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
