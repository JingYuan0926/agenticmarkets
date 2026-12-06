import { schnorr } from "@noble/curves/secp256k1.js";
import { bech32m } from "@scure/base";
import { evmAddressFromPubKey, type EVMSigner } from "@tachibtc/tachi-sdk-ts";
import { bytesToHex, hexToBytes } from "./format";

/**
 * A playground signing key. Tachi accounts are BIP-340 (x-only) secp256k1
 * keys: the same key is the taproot address that owns VTXOs, the signer of
 * EVM transactions, and (via keccak of the full point) the EVM msg.sender.
 *
 * Kept in localStorage for convenience: testnet keys only.
 */
export interface PlaygroundKey {
  secretKeyHex: string;
  /** 32-byte x-only public key, hex. */
  pubKeyHex: string;
  /** bech32m P2TR address for the current network (tb1p… / bcrt1p…). */
  address: string;
  /** 0x EVM address (msg.sender for contracts this key calls). */
  evmAddress: string;
}

export function generateSecretKeyHex(): string {
  return bytesToHex(schnorr.utils.randomSecretKey());
}

/** Taproot (segwit v1) address of an x-only key with no script tree tweak. */
export function taprootAddress(xOnlyPubKeyHex: string, hrp: string): string {
  const pk = hexToBytes(xOnlyPubKeyHex);
  if (pk.length !== 32) throw new Error("x-only public key must be 32 bytes");
  return bech32m.encode(hrp, [1, ...bech32m.toWords(pk)]);
}

export function keyFromSecret(secretKeyHex: string, hrp: string): PlaygroundKey {
  const sk = hexToBytes(secretKeyHex);
  if (sk.length !== 32) throw new Error("Secret key must be 32 bytes (64 hex chars)");
  const pubKeyHex = bytesToHex(schnorr.getPublicKey(sk));
  return {
    secretKeyHex: bytesToHex(sk),
    pubKeyHex,
    address: taprootAddress(pubKeyHex, hrp),
    evmAddress: evmAddressFromPubKey(pubKeyHex),
  };
}

/** A tachi-sdk-ts EVMSigner backed by this key (BIP-340 Schnorr). */
export function signerFor(key: Pick<PlaygroundKey, "secretKeyHex">): EVMSigner {
  const sk = hexToBytes(key.secretKeyHex);
  return (sigHash: Uint8Array) => schnorr.sign(sigHash, sk);
}
