/**
 * Key handling and request authentication. Browser-safe.
 *
 * signet: the key is a Tachi (BIP-340, x-only) key; msg.sender = evmAddressFromPubKey(xonly).
 * local:  the key is an ordinary anvil key; auth uses EIP-191 ECDSA over the same message.
 */
import { evmAddressFromPubKey } from "@tachibtc/tachi-sdk-ts";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base64, bech32m } from "@scure/base";
import { bytesToHex, getAddress, hashMessage, hexToBytes, isHex, type Address, type Hex } from "viem";
import { publicKeyToAddress } from "viem/accounts";
import type { AuthToken, ParallaxNetwork } from "./types";

export interface ParallaxSigner {
  network: ParallaxNetwork;
  scheme: "bip340" | "ecdsa";
  /** EVM address of the key (msg.sender on-chain). */
  address: Address;
  /** What goes in AuthToken.signer: x-only pubkey hex (bip340) or 0x address (ecdsa). */
  authSigner: string;
  signAuth(questionId: string, timestamp?: number): AuthToken;
}

export const AUTH_MAX_AGE_SEC = 300;
/** Tolerated clock skew for tokens stamped slightly in the future. */
const AUTH_FUTURE_SKEW_SEC = 60;

export function authMessage(network: ParallaxNetwork, questionId: string, ts: number): string {
  return `parallax-auth:v1:${network}:${questionId}:${ts}`;
}

/** Parse a 32-byte secret key given as hex with or without 0x. */
export function parseSecretKey(secretKeyHex: string): Uint8Array {
  const trimmed = secretKeyHex.trim();
  const hex = (trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`) as Hex;
  if (!isHex(hex) || hex.length !== 66) throw new Error("Secret key must be 32 bytes of hex");
  const bytes = hexToBytes(hex);
  if (!secp256k1.utils.isValidSecretKey(bytes)) throw new Error("Secret key is not a valid secp256k1 scalar");
  return bytes;
}

/** 32-byte x-only public key (lowercase hex, no 0x) of a Tachi key. */
export function xOnlyPublicKey(secretKey: Uint8Array): string {
  return bytesToHex(schnorr.getPublicKey(secretKey)).slice(2);
}

/** Tachi accounts are addressed by the raw x-only key as a taproot (tb1p…) address, untweaked. */
export function tachiAddressFromXOnly(xOnlyHex: string, hrp: "tb" | "bc" | "bcrt" = "tb"): string {
  const bytes = hexToBytes(`0x${xOnlyHex.replace(/^0x/, "")}`);
  if (bytes.length !== 32) throw new Error("x-only public key must be 32 bytes");
  return bech32m.encode(hrp, [1, ...bech32m.toWords(bytes)]);
}

export function evmAddressFromXOnly(xOnlyHex: string): Address {
  return getAddress(evmAddressFromPubKey(xOnlyHex.replace(/^0x/, "")));
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function ethSignatureHex(digest: Uint8Array, secretKey: Uint8Array): Hex {
  const recovered = secp256k1.sign(digest, secretKey, { prehash: false, format: "recovered" });
  const sig = secp256k1.Signature.fromBytes(recovered, "recovered");
  const compact = sig.toBytes("compact");
  const out = new Uint8Array(65);
  out.set(compact, 0);
  out[64] = 27 + (sig.recovery ?? 0);
  return bytesToHex(out);
}

function recoverEthAddress(digest: Uint8Array, signature: Hex): Address {
  const bytes = hexToBytes(signature);
  if (bytes.length !== 65) throw new Error("ECDSA signature must be 65 bytes");
  const v = bytes[64];
  const recovery = v >= 27 ? v - 27 : v;
  if (recovery !== 0 && recovery !== 1) throw new Error("ECDSA signature has an invalid recovery id");
  const sig = secp256k1.Signature.fromBytes(bytes.slice(0, 64), "compact").addRecoveryBit(recovery);
  const point = sig.recoverPublicKey(digest);
  return publicKeyToAddress(bytesToHex(point.toBytes(false)));
}

export function createSigner(network: ParallaxNetwork, secretKeyHex: string): ParallaxSigner {
  const secretKey = parseSecretKey(secretKeyHex);

  if (network === "signet") {
    const xOnly = xOnlyPublicKey(secretKey);
    return {
      network,
      scheme: "bip340",
      address: evmAddressFromXOnly(xOnly),
      authSigner: xOnly,
      signAuth(questionId, timestamp = nowSeconds()) {
        const digest = sha256(new TextEncoder().encode(authMessage(network, questionId, timestamp)));
        const signature = bytesToHex(schnorr.sign(digest, secretKey)).slice(2);
        return { scheme: "bip340", signer: xOnly, questionId, timestamp, signature };
      },
    };
  }

  const address = publicKeyToAddress(bytesToHex(secp256k1.getPublicKey(secretKey, false)));
  return {
    network,
    scheme: "ecdsa",
    address,
    authSigner: address,
    signAuth(questionId, timestamp = nowSeconds()) {
      const digest = hexToBytes(hashMessage(authMessage(network, questionId, timestamp)));
      return { scheme: "ecdsa", signer: address, questionId, timestamp, signature: ethSignatureHex(digest, secretKey) };
    },
  };
}

/**
 * Verify an AuthToken and return the EVM address it proves control of.
 * Throws on a wrong scheme for the network, a bad signature or an expired token.
 * Callers must still check token.questionId against the resource requested.
 */
export function verifyAuthToken(network: ParallaxNetwork, token: AuthToken, maxAgeSec = AUTH_MAX_AGE_SEC): { address: Address } {
  if (!token || typeof token !== "object") throw new Error("Auth token missing");
  const { scheme, signer, questionId, timestamp, signature } = token;
  if (typeof questionId !== "string" || typeof signer !== "string" || typeof signature !== "string") {
    throw new Error("Auth token is malformed");
  }
  if (!Number.isInteger(timestamp)) throw new Error("Auth token timestamp must be integer unix seconds");
  const now = nowSeconds();
  if (timestamp < now - maxAgeSec) throw new Error("Auth token expired");
  if (timestamp > now + AUTH_FUTURE_SKEW_SEC) throw new Error("Auth token timestamp is in the future");

  const message = authMessage(network, questionId, timestamp);

  if (network === "signet") {
    if (scheme !== "bip340") throw new Error("signet auth tokens must use the bip340 scheme");
    const xOnly = signer.replace(/^0x/, "").toLowerCase();
    const sigHex = signature.replace(/^0x/, "");
    if (!/^[0-9a-f]{64}$/.test(xOnly)) throw new Error("bip340 signer must be a 32-byte x-only public key");
    if (!/^[0-9a-fA-F]{128}$/.test(sigHex)) throw new Error("bip340 signature must be 64 bytes");
    const digest = sha256(new TextEncoder().encode(message));
    const ok = schnorr.verify(hexToBytes(`0x${sigHex}`), digest, hexToBytes(`0x${xOnly}`));
    if (!ok) throw new Error("Auth token signature is invalid");
    return { address: evmAddressFromXOnly(xOnly) };
  }

  if (scheme !== "ecdsa") throw new Error("local auth tokens must use the ecdsa scheme");
  const sigHex = (signature.startsWith("0x") ? signature : `0x${signature}`) as Hex;
  if (!isHex(sigHex)) throw new Error("ecdsa signature must be hex");
  let claimed: Address;
  try {
    claimed = getAddress(signer);
  } catch {
    throw new Error("ecdsa signer must be an address");
  }
  let recovered: Address;
  try {
    recovered = recoverEthAddress(hexToBytes(hashMessage(message)), sigHex);
  } catch (err) {
    throw new Error(`Auth token signature is invalid: ${(err as Error).message}`);
  }
  if (recovered !== claimed) throw new Error("Auth token signature is invalid");
  return { address: recovered };
}

/** `X-Parallax-Auth` header value: base64(JSON.stringify(token)). */
export function encodeAuthHeader(token: AuthToken): string {
  return base64.encode(new TextEncoder().encode(JSON.stringify(token)));
}

export function decodeAuthHeader(header: string): AuthToken {
  try {
    return JSON.parse(new TextDecoder().decode(base64.decode(header.trim()))) as AuthToken;
  } catch {
    throw new Error("X-Parallax-Auth header is not base64 JSON");
  }
}
