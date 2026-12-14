import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  http,
  keccak256,
  parseAbi,
  parseTransaction,
  recoverTransactionAddress,
  type Address,
  type Hex,
  type TransactionSerialized,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type {
  LoanRequest,
  RegistryReceipt,
  RegistryRegistrationContext,
  RegistryRecovery,
  RegistryWriter,
  StructuredDecision,
} from "./genlayer_bridge.js";
import { fingerprintLoanRequest } from "./genlayer_bridge.js";
import {
  FileRegistryJournalStore,
  MemoryRegistryJournalStore,
  type LockedRegistryJournal,
  type RegistryJournalEntry,
  type RegistryJournalStore,
} from "./registry_journal.js";

const registryAbi = parseAbi([
  "function RELAYER_ROLE() view returns (bytes32)",
  "function hasRole(bytes32 role, address account) view returns (bool)",
  "function record((address borrower,address asset,address lendingPool,bytes32 requestId,bytes32 decisionId,uint256 policyVersion,uint256 maxAmount,uint256 maxLtvBps,uint256 expiresAt,bytes32 payloadHash,uint8 status) d)",
]);
type RegistryFields = {
  borrower: Address;
  asset: Address;
  lendingPool: Address;
  requestId: Hex;
  decisionId: Hex;
  policyVersion: bigint;
  maxAmount: bigint;
  maxLtvBps: bigint;
  expiresAt: bigint;
  payloadHash: Hex;
  status: 1 | 2 | 3;
};

export type RegistryGateway = {
  getChainId(): Promise<number>;
  hasRelayerRole(registry: Address, account: Address): Promise<boolean>;
  prepareRecord(registry: Address, record: RegistryFields): Promise<{ rawTransaction: Hex; transactionHash: Hex }>;
  broadcastTransaction(rawTransaction: Hex): Promise<Hex>;
  waitForReceipt(hash: Hex): Promise<{ status: "success" | "reverted"; blockNumber: bigint }>;
};

export type EvmRegistryConfig = {
  rpcUrl: string;
  chainId: number;
  registryAddress: Address;
  poolAddress: Address;
  assetAddress: Address;
  relayerAddress: Address;
};

export class EvmDecisionRegistryWriter implements RegistryWriter {
  constructor(
    private readonly config: EvmRegistryConfig,
    private readonly gateway: RegistryGateway,
    private readonly journal: RegistryJournalStore = new MemoryRegistryJournalStore(),
  ) {}

  async recover(request: LoanRequest): Promise<RegistryRecovery | undefined> {
    const requestId = request.request_id.toLowerCase();
    const requestFingerprint = fingerprintLoanRequest(request);
    return this.journal.withLock(async (entries) => {
      const entry = entries.get(requestId);
      if (!entry) return undefined;
      if (entry.requestFingerprint !== requestFingerprint) {
        throw new Error("request ID is already associated with a different loan request");
      }
      return { decision: entry.decision, genlayerTxId: entry.genlayerTxId };
    });
  }

  async register(decision: StructuredDecision, context: RegistryRegistrationContext): Promise<RegistryReceipt> {
    if (decision.pool.toLowerCase() !== this.config.poolAddress.toLowerCase() ||
        decision.asset.toLowerCase() !== this.config.assetAddress.toLowerCase()) {
      throw new Error("decision does not match the configured lending pool and asset");
    }
    const requestId = decision.requestId.toLowerCase();
    return this.journal.withLock(async (entries) => {
      let entry = entries.get(requestId);
      if (entry && (entry.requestFingerprint !== context.requestFingerprint ||
          entry.decision.decisionId !== decision.decisionId)) {
        throw new Error("request ID is already associated with a different decision");
      }
      if (entry?.status === "completed") return entry.receipt;

      for (const [otherRequestId, otherEntry] of entries.entries()) {
        if (otherRequestId !== requestId && otherEntry.status === "pending") {
          await this.completePending(otherRequestId, otherEntry, entries);
        }
      }

      if (entry?.status === "pending") return this.completePending(requestId, entry, entries);
      if (!entry) {
        entry = {
          status: "prepared",
          requestFingerprint: context.requestFingerprint,
          genlayerTxId: context.genlayerTxId,
          decision,
        };
        await entries.set(requestId, entry);
      }
      const chainId = await this.gateway.getChainId();
      if (chainId !== this.config.chainId) {
        throw new Error(`EVM RPC chain ID mismatch: expected ${this.config.chainId}, received ${chainId}`);
      }
      if (!await this.gateway.hasRelayerRole(this.config.registryAddress, this.config.relayerAddress)) {
        throw new Error(`relayer ${this.config.relayerAddress} does not have registry RELAYER_ROLE`);
      }
      const prepared = await this.gateway.prepareRecord(this.config.registryAddress, toRegistryFields(entry.decision));
      await this.validatePreparedTransaction(prepared, entry.decision);
      entry = {
        status: "pending",
        requestFingerprint: entry.requestFingerprint,
        genlayerTxId: entry.genlayerTxId,
        decision: entry.decision,
        rawTransaction: prepared.rawTransaction,
        transactionHash: prepared.transactionHash,
      };
      await entries.set(requestId, entry);
      return this.completePending(requestId, entry, entries);
    });
  }

  private async completePending(
    requestId: string,
    entry: Extract<RegistryJournalEntry, { status: "pending" }>,
    journal: LockedRegistryJournal,
  ): Promise<RegistryReceipt> {
    await this.validatePreparedTransaction(entry, entry.decision);
    let broadcastError: unknown;
    try {
      const hash = await this.gateway.broadcastTransaction(entry.rawTransaction);
      if (hash.toLowerCase() !== entry.transactionHash.toLowerCase()) {
        throw new Error("RPC returned a transaction hash that does not match the signed transaction");
      }
    } catch (error) {
      broadcastError = error;
    }

    let receipt: { status: "success" | "reverted"; blockNumber: bigint };
    try {
      receipt = await this.gateway.waitForReceipt(entry.transactionHash);
    } catch (error) {
      if (broadcastError) {
        throw new Error(`could not confirm registry transaction ${entry.transactionHash}`, { cause: error });
      }
      throw error;
    }
    if (receipt.status !== "success") {
      await journal.delete(requestId);
      throw new Error(`DecisionRegistry.record reverted in transaction ${entry.transactionHash}`);
    }
    const confirmed = { transactionHash: entry.transactionHash, blockNumber: receipt.blockNumber };
    await journal.set(requestId, {
      status: "completed",
      requestFingerprint: entry.requestFingerprint,
      genlayerTxId: entry.genlayerTxId,
      decision: entry.decision,
      transactionHash: entry.transactionHash,
      receipt: confirmed,
    });
    return confirmed;
  }

  private async validatePreparedTransaction(
    transaction: { rawTransaction: Hex; transactionHash: Hex },
    decision: StructuredDecision,
  ): Promise<void> {
    if (keccak256(transaction.rawTransaction).toLowerCase() !== transaction.transactionHash.toLowerCase()) {
      throw new Error("signed registry transaction hash does not match its serialized bytes");
    }
    const serializedTransaction = transaction.rawTransaction as TransactionSerialized;
    const parsed = parseTransaction(serializedTransaction);
    const expectedData = encodeFunctionData({
      abi: registryAbi,
      functionName: "record",
      args: [toRegistryFields(decision)],
    });
    if (parsed.chainId !== this.config.chainId ||
        parsed.to?.toLowerCase() !== this.config.registryAddress.toLowerCase() ||
        (parsed.value ?? 0n) !== 0n ||
        parsed.data?.toLowerCase() !== expectedData.toLowerCase()) {
      throw new Error("signed transaction does not match the configured registry decision");
    }
    const sender = await recoverTransactionAddress({ serializedTransaction });
    if (sender.toLowerCase() !== this.config.relayerAddress.toLowerCase()) {
      throw new Error("signed registry transaction was not authorized by the configured relayer");
    }
  }
}

function toRegistryFields(decision: StructuredDecision): RegistryFields {
  const status = decision.status === "APPROVED" ? 1 : decision.status === "REJECTED" ? 2 : 3;
  return {
    borrower: decision.borrower,
    asset: decision.asset,
    lendingPool: decision.pool,
    requestId: decision.requestId,
    decisionId: decision.decisionId,
    policyVersion: decision.policyVersion,
    maxAmount: decision.maxAmount,
    maxLtvBps: decision.maxLtvBps,
    expiresAt: decision.expiresAt,
    payloadHash: decision.payloadHash,
    status,
  };
}

export function createEvmRegistryWriter(
  config: EvmRegistryConfig,
  relayerPrivateKey: Hex,
  journalPath: string,
): EvmDecisionRegistryWriter {
  const account = privateKeyToAccount(relayerPrivateKey);
  if (account.address.toLowerCase() !== config.relayerAddress.toLowerCase()) {
    throw new Error("RELAYER_ADDRESS does not match RELAYER_PRIVATE_KEY");
  }
  const resolvedConfig = { ...config, relayerAddress: account.address };
  const chain = defineChain({
    id: config.chainId,
    name: `NexusFi EVM ${config.chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [config.rpcUrl] } },
  });
  const publicClient = createPublicClient({ chain, transport: http(config.rpcUrl) });
  const walletClient = createWalletClient({ account, chain, transport: http(config.rpcUrl) });
  const gateway: RegistryGateway = {
    getChainId: () => publicClient.getChainId(),
    hasRelayerRole: async (registry, address) => {
      const role = await publicClient.readContract({ address: registry, abi: registryAbi, functionName: "RELAYER_ROLE" });
      return publicClient.readContract({
        address: registry,
        abi: registryAbi,
        functionName: "hasRole",
        args: [role, address],
      });
    },
    prepareRecord: async (registry, record) => {
      const request = await walletClient.prepareTransactionRequest({
        to: registry,
        data: encodeFunctionData({
          abi: registryAbi,
          functionName: "record",
          args: [record],
        }),
      });
      const rawTransaction = await walletClient.signTransaction(request);
      return { rawTransaction, transactionHash: keccak256(rawTransaction) };
    },
    broadcastTransaction: (rawTransaction) => publicClient.sendRawTransaction({ serializedTransaction: rawTransaction }),
    waitForReceipt: async (hash) => {
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      return { status: receipt.status, blockNumber: receipt.blockNumber };
    },
  };
  return new EvmDecisionRegistryWriter(resolvedConfig, gateway, new FileRegistryJournalStore(journalPath));
}
