import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import lockfile from "proper-lockfile";
import type { Address, Hex } from "viem";
import type { DecisionStatus, RegistryReceipt, RiskAssessment, StructuredDecision } from "./genlayer_bridge.js";

export type RegistryJournalEntry = {
  requestFingerprint: Hex;
  genlayerTxId: string;
  decision: StructuredDecision;
} & (
  | { status: "prepared" }
  | { status: "pending"; rawTransaction: Hex; transactionHash: Hex }
  | { status: "completed"; transactionHash: Hex; receipt: RegistryReceipt }
);

export interface LockedRegistryJournal {
  get(requestId: string): RegistryJournalEntry | undefined;
  entries(): Array<[string, RegistryJournalEntry]>;
  set(requestId: string, entry: RegistryJournalEntry): Promise<void>;
  delete(requestId: string): Promise<void>;
}

export interface RegistryJournalStore {
  withLock<T>(operation: (journal: LockedRegistryJournal) => Promise<T>): Promise<T>;
}

export class MemoryRegistryJournalStore implements RegistryJournalStore {
  private readonly records = new Map<string, RegistryJournalEntry>();
  private tail: Promise<void> = Promise.resolve();

  async withLock<T>(operation: (journal: LockedRegistryJournal) => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.tail;
    this.tail = new Promise<void>((resolvePromise) => { release = resolvePromise; });
    await previous;
    try {
      return await operation({
        get: (requestId) => this.records.get(requestId),
        entries: () => [...this.records.entries()],
        set: async (requestId, entry) => { this.records.set(requestId, entry); },
        delete: async (requestId) => { this.records.delete(requestId); },
      });
    } finally {
      release();
    }
  }
}

export class FileRegistryJournalStore implements RegistryJournalStore {
  private readonly path: string;

  constructor(path: string) {
    this.path = resolve(path);
  }

  async withLock<T>(operation: (journal: LockedRegistryJournal) => Promise<T>): Promise<T> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    await this.ensureFile();
    const unlock = await lockfile.lock(this.path, {
      realpath: false,
      stale: 120_000,
      update: 30_000,
      retries: { retries: 30, minTimeout: 100, maxTimeout: 1_000 },
    });
    try {
      const records = await this.readRecords();
      const persist = async () => this.writeRecords(records);
      return await operation({
        get: (requestId) => records.get(requestId),
        entries: () => [...records.entries()],
        set: async (requestId, entry) => {
          records.set(requestId, entry);
          await persist();
        },
        delete: async (requestId) => {
          records.delete(requestId);
          await persist();
        },
      });
    } finally {
      await unlock();
    }
  }

  private async ensureFile(): Promise<void> {
    try {
      const handle = await open(this.path, "wx", 0o600);
      try {
        await handle.writeFile('{"version":1,"records":{}}', "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
    await chmod(this.path, 0o600);
  }

  private async readRecords(): Promise<Map<string, RegistryJournalEntry>> {
    const parsed: unknown = JSON.parse(await readFile(this.path, "utf8"));
    if (!isObject(parsed) || parsed.version !== 1 || !isObject(parsed.records)) {
      throw new Error("registry journal has an unsupported or invalid format");
    }
    const records = new Map<string, RegistryJournalEntry>();
    for (const [requestId, value] of Object.entries(parsed.records)) {
      records.set(requestId, parseEntry(value));
    }
    return records;
  }

  private async writeRecords(records: Map<string, RegistryJournalEntry>): Promise<void> {
    const tempPath = `${this.path}.${process.pid}.${randomUUID()}.tmp`;
    const serialized = JSON.stringify({
      version: 1,
      records: Object.fromEntries(records),
    }, (_key, value: unknown) => typeof value === "bigint" ? value.toString() : value);
    const handle = await open(tempPath, "wx", 0o600);
    try {
      await handle.writeFile(serialized, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await rename(tempPath, this.path);
      const directory = await open(dirname(this.path), "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } catch (error) {
      await rm(tempPath, { force: true });
      throw error;
    }
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseEntry(value: unknown): RegistryJournalEntry {
  if (!isObject(value) || !isObject(value.decision) ||
      typeof value.requestFingerprint !== "string" ||
      typeof value.genlayerTxId !== "string") {
    throw new Error("registry journal contains an invalid entry");
  }
  const decision = parseDecision(value.decision);
  if (value.status === "prepared") {
    return {
      status: "prepared",
      requestFingerprint: value.requestFingerprint as Hex,
      genlayerTxId: value.genlayerTxId,
      decision,
    };
  }
  if (value.status === "pending" && typeof value.rawTransaction === "string" &&
      typeof value.transactionHash === "string") {
    return {
      status: "pending",
      requestFingerprint: value.requestFingerprint as Hex,
      genlayerTxId: value.genlayerTxId,
      decision,
      rawTransaction: value.rawTransaction as Hex,
      transactionHash: value.transactionHash as Hex,
    };
  }
  if (value.status === "completed" && typeof value.transactionHash === "string" &&
      isObject(value.receipt) && typeof value.receipt.transactionHash === "string" &&
      typeof value.receipt.blockNumber === "string" && /^\d+$/.test(value.receipt.blockNumber)) {
    return {
      status: "completed",
      requestFingerprint: value.requestFingerprint as Hex,
      genlayerTxId: value.genlayerTxId,
      decision,
      transactionHash: value.transactionHash as Hex,
      receipt: {
        transactionHash: value.receipt.transactionHash as Hex,
        blockNumber: BigInt(value.receipt.blockNumber),
      },
    };
  }
  throw new Error("registry journal contains an invalid transaction state");
}

function parseDecision(value: Record<string, unknown>): StructuredDecision {
  const bigintFields = ["policyVersion", "maxAmount", "maxLtvBps", "expiresAt"] as const;
  for (const field of ["decisionId", "requestId", "borrower", "asset", "pool", "payloadHash", "reason"] as const) {
    if (typeof value[field] !== "string") throw new Error(`registry journal decision is missing ${field}`);
  }
  if (value.status !== "APPROVED" && value.status !== "REJECTED" && value.status !== "REQUIRES_REVIEW") {
    throw new Error("registry journal decision has an invalid status");
  }
  const integers: Record<(typeof bigintFields)[number], bigint> = {} as Record<(typeof bigintFields)[number], bigint>;
  for (const field of bigintFields) {
    if (typeof value[field] !== "string" || !/^\d+$/.test(value[field])) {
      throw new Error(`registry journal decision has an invalid ${field}`);
    }
    integers[field] = BigInt(value[field]);
  }
  const rawAssessment = value.assessment;
  if (!isObject(rawAssessment)) throw new Error("registry journal decision is missing its risk assessment");
  const assessmentBigintFields = [
    "assessedCollateralValue", "verifiedCollateralAmount", "borrowerClaimedCollateralValue",
    "borrowerClaimedLiquidity", "verifiedLiquidity", "evidenceChainId",
    "evidenceBlockNumber", "evidenceBlockTimestamp", "evidenceObservedAt", "evidenceTotalSupplied",
    "evidenceTotalBorrowed", "evidenceTokenSupply", "evidenceCollateralFactorBps",
  ] as const;
  const assessmentIntegers: Record<(typeof assessmentBigintFields)[number], bigint> =
    {} as Record<(typeof assessmentBigintFields)[number], bigint>;
  for (const field of assessmentBigintFields) {
    if (typeof rawAssessment[field] !== "string" || !/^\d+$/.test(rawAssessment[field])) {
      throw new Error(`registry journal assessment has an invalid ${field}`);
    }
    assessmentIntegers[field] = BigInt(rawAssessment[field]);
  }
  if (
    (rawAssessment.riskClassification !== "LOW" && rawAssessment.riskClassification !== "MEDIUM" &&
      rawAssessment.riskClassification !== "HIGH" && rawAssessment.riskClassification !== "INSUFFICIENT_EVIDENCE") ||
    (rawAssessment.marketEvidenceStatus !== "VERIFIED" && rawAssessment.marketEvidenceStatus !== "UNAVAILABLE") ||
    typeof rawAssessment.assessmentRationale !== "string" ||
    typeof rawAssessment.marketRiskFindings !== "string" ||
    typeof rawAssessment.liquidityRiskFindings !== "string" ||
    typeof rawAssessment.evidenceHash !== "string" ||
    typeof rawAssessment.evidenceBlockHash !== "string" ||
    typeof rawAssessment.evidenceAsset !== "string" ||
    typeof rawAssessment.evidencePool !== "string" ||
    typeof rawAssessment.evidenceRegistry !== "string" ||
    typeof rawAssessment.evidencePoolCodeHash !== "string" ||
    typeof rawAssessment.evidenceTokenCodeHash !== "string" ||
    typeof rawAssessment.evidencePoolPaused !== "boolean" ||
    typeof rawAssessment.evidenceFresh !== "boolean" ||
    !Array.isArray(rawAssessment.evidenceSources) ||
    rawAssessment.evidenceSources.some((source) => typeof source !== "string")
  ) throw new Error("registry journal contains an invalid risk assessment");
  const assessment: RiskAssessment = {
    riskClassification: rawAssessment.riskClassification,
    marketEvidenceStatus: rawAssessment.marketEvidenceStatus,
    assessmentRationale: rawAssessment.assessmentRationale,
    marketRiskFindings: rawAssessment.marketRiskFindings,
    liquidityRiskFindings: rawAssessment.liquidityRiskFindings,
    evidenceHash: rawAssessment.evidenceHash as Hex,
    evidenceBlockHash: rawAssessment.evidenceBlockHash as Hex,
    evidenceAsset: rawAssessment.evidenceAsset as Address,
    evidencePool: rawAssessment.evidencePool as Address,
    evidenceRegistry: rawAssessment.evidenceRegistry as Address,
    evidencePoolCodeHash: rawAssessment.evidencePoolCodeHash as Hex,
    evidenceTokenCodeHash: rawAssessment.evidenceTokenCodeHash as Hex,
    evidencePoolPaused: rawAssessment.evidencePoolPaused,
    evidenceFresh: rawAssessment.evidenceFresh,
    evidenceSources: rawAssessment.evidenceSources as string[],
    ...assessmentIntegers,
  };
  return {
    decisionId: value.decisionId as Hex,
    requestId: value.requestId as Hex,
    borrower: value.borrower as Address,
    asset: value.asset as Address,
    pool: value.pool as Address,
    payloadHash: value.payloadHash as Hex,
    reason: value.reason as string,
    status: value.status as DecisionStatus,
    assessment,
    ...integers,
  };
}
