/**
 * The Tachi account that the Taurus Vault extension shares on connect. Browser-safe.
 *
 * The shape of `window.tachi.connect()`'s result is not documented, so the account
 * is found defensively: first under likely key names, then anywhere one or two levels deep.
 */
import { bech32m } from "@scure/base";
import { bytesToHex, type Address } from "viem";
import { evmAddressFromXOnly, tachiAddressFromXOnly } from "./signer";

export interface ExtensionAccount {
  /** x-only public key, lowercase hex without 0x. */
  xOnly: string;
  /** tb1p… Tachi address (the untweaked x-only key in bech32m). */
  tachiAddress: string;
  evmAddress: Address;
}

const XONLY_RE = /^(0x)?[0-9a-fA-F]{64}$/;
const TB1P_RE = /^tb1p[02-9ac-hj-np-z]{58}$/i;

/** The x-only key inside a tb1p… address, or null when the string is not a valid one. */
export function xOnlyFromTachiAddress(address: string): string | null {
  if (!TB1P_RE.test(address)) return null;
  try {
    const { prefix, words } = bech32m.decode(address.toLowerCase() as `${string}1${string}`);
    if (prefix !== "tb" || words[0] !== 1) return null;
    const bytes = bech32m.fromWords(words.slice(1));
    return bytes.length === 32 ? bytesToHex(bytes).slice(2) : null;
  } catch {
    return null;
  }
}

function asXOnly(v: unknown): string | null {
  return typeof v === "string" && XONLY_RE.test(v.trim()) ? v.trim().replace(/^0x/, "").toLowerCase() : null;
}

function asTb1p(v: unknown): string | null {
  return typeof v === "string" && xOnlyFromTachiAddress(v.trim()) ? v.trim().toLowerCase() : null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Read a dotted path; numeric parts index arrays. */
function at(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const part of path.split(".")) {
    if (Array.isArray(cur) && /^\d+$/.test(part)) cur = cur[Number(part)];
    else if (isRecord(cur)) cur = cur[part];
    else return undefined;
  }
  return cur;
}

const XONLY_PATHS = [
  "pubKey", "pubkey", "publicKey", "xOnlyPubKey", "xOnlyPublicKey", "xonly", "xOnly", "xonlyPubkey",
  "account.pubKey", "account.publicKey", "account.xOnlyPubKey", "account.xonly",
  "accounts.0", "accounts.0.pubKey", "accounts.0.publicKey", "accounts.0.xOnlyPubKey", "accounts.0.xonly",
];

const ADDRESS_PATHS = [
  "address", "tachiAddress", "taprootAddress", "account", "account.address", "account.tachiAddress",
  "accounts.0", "accounts.0.address", "accounts.0.tachiAddress", "addresses.0",
];

/** Every string value up to `depth` levels below `root` (arrays included). */
function strings(root: unknown, depth: number): string[] {
  if (typeof root === "string") return [root];
  if (depth < 0 || root === null || typeof root !== "object") return [];
  const values = Array.isArray(root) ? root : Object.values(root);
  return values.flatMap((v) => strings(v, depth - 1));
}

function fromXOnly(xOnly: string): ExtensionAccount {
  return { xOnly, tachiAddress: tachiAddressFromXOnly(xOnly), evmAddress: evmAddressFromXOnly(xOnly) };
}

/** The account in a connect result, or null when nothing usable is in it. */
export function accountFromConnectResult(result: unknown): ExtensionAccount | null {
  for (const p of XONLY_PATHS) {
    const x = asXOnly(at(result, p));
    if (x) return fromXOnly(x);
  }
  for (const p of ADDRESS_PATHS) {
    const a = asTb1p(at(result, p));
    if (a) return fromXOnly(xOnlyFromTachiAddress(a)!);
  }
  // The named keys missed: scan two levels of nesting. A tb1p address is unambiguous,
  // a bare 64-hex string could also be a hash, so the address goes first.
  const found = strings(result, 2);
  const a = found.map(asTb1p).find(Boolean);
  if (a) return fromXOnly(xOnlyFromTachiAddress(a)!);
  const x = found.map(asXOnly).find(Boolean);
  if (x) return fromXOnly(x);
  return null;
}

/** The result's key names (never values), for an error message. */
export function describeResultKeys(result: unknown): string {
  if (Array.isArray(result)) return `an array of ${result.length}`;
  if (!isRecord(result)) return result === null ? "null" : typeof result;
  const keys = Object.keys(result);
  return keys.length ? keys.join(", ") : "no keys";
}

/** Parse a stored account; null when it is missing or not consistent. */
export function parseStoredAccount(json: string | null): ExtensionAccount | null {
  if (!json) return null;
  try {
    const v: unknown = JSON.parse(json);
    const x = isRecord(v) ? asXOnly(v.xOnly) : null;
    return x ? fromXOnly(x) : null;
  } catch {
    return null;
  }
}
