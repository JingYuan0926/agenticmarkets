/**
 * Off-chain document hashing, commitments and validation. Browser-safe.
 *
 * hashDocument(doc) = keccak256(utf8(canonicalJson(doc))) is what goes on-chain,
 * so canonicalJson must produce identical bytes in every runtime.
 */
import { bytesToHex, encodeAbiParameters, keccak256, stringToBytes, type Hex } from "viem";
import { z } from "zod";
import {
  ChallengeSchema,
  CriteriaSchema,
  CritiqueSchema,
  SubmissionReportSchema,
  type ParallaxDocument,
} from "./types";

/**
 * Canonical JSON: object keys sorted (by UTF-16 code unit, like Array.prototype.sort),
 * arrays kept in order, `undefined` object members dropped, no whitespace.
 * Throws on values JSON cannot represent faithfully (bigint, NaN/Infinity, functions, symbols).
 */
export function canonicalJson(value: unknown): string {
  return serialize(value, "$");
}

function serialize(value: unknown, path: string): string {
  if (value === null) return "null";
  if (typeof value === "object" && typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return serialize((value as { toJSON: () => unknown }).toJSON(), path);
  }
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new Error(`canonicalJson: non-finite number at ${path}`);
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) {
        // Like JSON.stringify: undefined array slots become null so indexes are preserved.
        return `[${value.map((item, i) => (item === undefined ? "null" : serialize(item, `${path}[${i}]`))).join(",")}]`;
      }
      const record = value as Record<string, unknown>;
      const members = Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${serialize(record[key], `${path}.${key}`)}`);
      return `{${members.join(",")}}`;
    }
    default:
      throw new Error(`canonicalJson: cannot serialize ${typeof value} at ${path}`);
  }
}

export function hashDocument(doc: unknown): Hex {
  return keccak256(stringToBytes(canonicalJson(doc)));
}

/** 32 random bytes for a commit/reveal salt. */
export function randomSalt(): Hex {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

const COMMITMENT_PARAMS = [{ type: "uint256" }, { type: "uint256" }, { type: "bytes32" }, { type: "bytes32" }] as const;

/** keccak256(abi.encode(questionId, agentId, reportHash, salt)); equals ResearchMarket.commitmentFor. */
export function makeCommitment(questionId: bigint, agentId: bigint, reportHash: Hex, salt: Hex): Hex {
  return keccak256(encodeAbiParameters(COMMITMENT_PARAMS, [questionId, agentId, reportHash, salt]));
}

export const ParallaxDocumentSchema = z.discriminatedUnion("kind", [
  SubmissionReportSchema,
  CritiqueSchema,
  CriteriaSchema,
  ChallengeSchema,
]);

export type ParallaxDocumentKind = ParallaxDocument["kind"];

/**
 * Validate a document (a parsed object or a JSON string). Throws an Error whose
 * message lists every schema problem with its path.
 */
export function parseDocument(json: unknown): ParallaxDocument {
  let value = json;
  if (typeof json === "string") {
    try {
      value = JSON.parse(json);
    } catch (err) {
      throw new Error(`Document is not valid JSON: ${(err as Error).message}`);
    }
  }
  const result = ParallaxDocumentSchema.safeParse(value);
  if (!result.success) {
    const kind = (value as { kind?: unknown } | null)?.kind;
    const label = typeof kind === "string" ? ` (${kind})` : "";
    throw new Error(`Invalid Parallax document${label}:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
