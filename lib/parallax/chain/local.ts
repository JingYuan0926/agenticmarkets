/**
 * ChainClient for a local anvil node (standard EVM via viem). Used for fast end-to-end tests.
 */
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  type Address,
  type Hex,
  type PublicClient,
  type TestClient,
  type TransactionReceipt,
  type WalletClient,
  type PrivateKeyAccount,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { LOCAL_CHAIN_ID, NETWORKS } from "../config";
import type { ChainClient, TxResult } from "../types";
import { ParallaxRevertError, decodeRevert, revertDataFromViemError } from "./errors";

/** anvil's first default account (public test key, funded with 10,000 ETH on every anvil start). */
export const ANVIL_DEFAULT_KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
] as const satisfies readonly Hex[];

export interface LocalChainOptions {
  rpcUrl?: string;
  /** Secret key hex; omit for a read-only client. */
  secretKeyHex?: string;
}

function asHex(value: string): Hex {
  return (value.startsWith("0x") ? value : `0x${value}`) as Hex;
}

const localChain = (rpcUrl: string) =>
  defineChain({
    id: LOCAL_CHAIN_ID,
    name: "Anvil",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });

/** Per-account send queue so concurrent sends from one key never race on nonces. */
const sendQueues = new Map<string, Promise<void>>();

function runExclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = sendQueues.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  sendQueues.set(key, tail);
  void tail.then(() => {
    if (sendQueues.get(key) === tail) sendQueues.delete(key);
  });
  return run;
}

export class LocalChainClient implements ChainClient {
  readonly network = "local" as const;
  readonly chainId = LOCAL_CHAIN_ID;
  readonly address?: Address;
  readonly rpcUrl: string;
  readonly publicClient: PublicClient;
  readonly testClient: TestClient;
  private readonly walletClient?: WalletClient;
  private readonly account?: PrivateKeyAccount;

  constructor(options: LocalChainOptions = {}) {
    this.rpcUrl = options.rpcUrl ?? NETWORKS.local.rpcUrl;
    const chain = localChain(this.rpcUrl);
    const transport = http(this.rpcUrl);
    this.publicClient = createPublicClient({ chain, transport });
    this.testClient = createTestClient({ chain, transport, mode: "anvil" });
    if (options.secretKeyHex) {
      this.account = privateKeyToAccount(asHex(options.secretKeyHex.trim()));
      this.address = this.account.address;
      this.walletClient = createWalletClient({ chain, transport, account: this.account });
    }
  }

  async call(to: Address, data: Hex): Promise<Hex> {
    try {
      const res = await this.publicClient.call({ account: this.address, to, data });
      return res.data ?? "0x";
    } catch (err) {
      const reason = decodeRevert(revertDataFromViemError(err));
      if (reason) throw new ParallaxRevertError(reason, `call to ${to}`);
      throw err;
    }
  }

  async now(): Promise<bigint> {
    const block = await this.publicClient.getBlock({ blockTag: "latest" });
    return block.timestamp;
  }

  async getReceipt(hash: Hex): Promise<TxResult | null> {
    try {
      const receipt = await this.publicClient.getTransactionReceipt({ hash });
      return this.toTxResult(receipt);
    } catch (err) {
      if ((err as Error).name === "TransactionReceiptNotFoundError") return null;
      throw err;
    }
  }

  /**
   * Without `opts.gasLimit` the call is simulated first and a revert throws ParallaxRevertError
   * (nothing is sent); with an explicit gasLimit the tx is mined even if it reverts.
   */
  send(to: Address | undefined, data: Hex, opts?: { gasLimit?: bigint }): Promise<TxResult> {
    const account = this.requireAccount();
    return runExclusive(account.address, () => this.sendNow(account, to, data, opts?.gasLimit));
  }

  private async sendNow(account: PrivateKeyAccount, to: Address | undefined, data: Hex, gasLimit?: bigint): Promise<TxResult> {
    const wallet = this.walletClient!;
    const context = to ? `call to ${to}` : "deploy";
    let gas = gasLimit;
    if (gas === undefined) {
      try {
        gas = await this.publicClient.estimateGas({ account, to, data });
      } catch (err) {
        const reason = decodeRevert(revertDataFromViemError(err));
        if (reason) throw new ParallaxRevertError(reason, context);
        throw err;
      }
      gas = (gas * BigInt(125)) / BigInt(100);
    }
    const hash = await wallet.sendTransaction({ account, chain: wallet.chain, to: to ?? null, data, gas });
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    const result = this.toTxResult(receipt);
    if (result.status === "reverted") result.error = await this.replayRevert(account.address, to, data, receipt.blockNumber);
    return result;
  }

  /** Re-executes a mined, reverted tx against its parent block to recover the revert reason. */
  private async replayRevert(from: Address, to: Address | undefined, data: Hex, blockNumber: bigint): Promise<string> {
    try {
      await this.publicClient.call({ account: from, to, data, blockNumber: blockNumber - BigInt(1) });
      return "execution reverted";
    } catch (err) {
      return decodeRevert(revertDataFromViemError(err)) ?? "execution reverted";
    }
  }

  /** anvil only: move block time forward and mine a block so deadlines can pass in tests. */
  async advanceTime(seconds: number | bigint): Promise<bigint> {
    await this.testClient.increaseTime({ seconds: Number(seconds) });
    await this.testClient.mine({ blocks: 1 });
    return this.now();
  }

  /** anvil only: give an account ETH for gas. */
  async setEthBalance(address: Address, wei: bigint): Promise<void> {
    await this.testClient.setBalance({ address, value: wei });
  }

  private toTxResult(receipt: TransactionReceipt): TxResult {
    return {
      hash: receipt.transactionHash,
      status: receipt.status === "success" ? "success" : "reverted",
      gasUsed: receipt.gasUsed,
      logs: receipt.logs.map((log) => ({ address: getAddress(log.address), topics: [...log.topics] as Hex[], data: log.data })),
      contractAddress: receipt.contractAddress ? getAddress(receipt.contractAddress) : undefined,
    };
  }

  private requireAccount(): PrivateKeyAccount {
    if (!this.account || !this.walletClient) throw new Error("This local chain client is read-only (no secret key)");
    return this.account;
  }
}
