/**
 * Hash-addressed document store for the report server (server-only).
 *
 * Each document is stored as its canonical JSON under
 * <root>/<network>/<hash>.json, so keccak256(file bytes) == hash and anyone
 * holding a copy can verify it against the on-chain hash. Writes are atomic
 * (temp file + hard link) and never overwrite: the first upload's mtime is
 * kept as the document's server-observed `storedAt`.
 *
 * Only names of the form 0x + 64 hex digits ever reach the filesystem, so a
 * request cannot address anything outside the network directory.
 */
import { randomBytes } from "node:crypto";
import { mkdir, link, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Hex } from "viem";
import type { ParallaxNetwork } from "../types";

const HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const NETWORK_RE = /^[a-z][a-z0-9-]{0,31}$/;

/** Lower-cased 0x-prefixed 32-byte hash, or null if `value` is anything else. */
export function normalizeHash(value: unknown): Hex | null {
  return typeof value === "string" && HASH_RE.test(value) ? (value.toLowerCase() as Hex) : null;
}

export function defaultDataDir(): string {
  return process.env.PARALLAX_DATA_DIR || path.join(process.cwd(), ".parallax-data");
}

export interface StoredBlob {
  /** Canonical JSON text exactly as hashed. */
  json: string;
  /** When this server first stored the document. */
  storedAt: Date;
}

export class DocumentStore {
  readonly root: string;

  constructor(root: string = defaultDataDir()) {
    // Runtime data dir, not a source path: keep Next's file tracer from bundling the whole repo.
    this.root = path.resolve(/*turbopackIgnore: true*/ root);
  }

  private dirFor(network: ParallaxNetwork): string {
    if (!NETWORK_RE.test(network)) throw new Error("invalid network name for document store");
    return path.join(this.root, network);
  }

  private fileFor(network: ParallaxNetwork, hash: Hex): string {
    const safe = normalizeHash(hash);
    if (!safe) throw new Error("document hash must be 0x followed by 64 hex digits");
    return path.join(this.dirFor(network), `${safe}.json`);
  }

  /** Store `json` under `hash`. Returns created=false when it was already stored. */
  async put(network: ParallaxNetwork, hash: Hex, json: string): Promise<{ created: boolean }> {
    const file = this.fileFor(network, hash);
    const dir = path.dirname(file);
    await mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `.tmp-${randomBytes(8).toString("hex")}`);
    await writeFile(tmp, json, { encoding: "utf8", flag: "wx" });
    try {
      await link(tmp, file);
      return { created: true };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return { created: false };
      // Filesystems without hard links: fall back to rename (atomic, may replace identical content).
      if (code === "EPERM" || code === "ENOTSUP" || code === "EXDEV") {
        await rename(tmp, file);
        return { created: true };
      }
      throw e;
    } finally {
      await unlink(tmp).catch(() => undefined);
    }
  }

  async get(network: ParallaxNetwork, hash: Hex): Promise<StoredBlob | null> {
    const file = this.fileFor(network, hash);
    try {
      const [json, info] = await Promise.all([readFile(file, "utf8"), stat(file)]);
      return { json, storedAt: info.mtime };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }
}
