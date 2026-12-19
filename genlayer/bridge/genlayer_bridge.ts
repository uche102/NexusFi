import { createAccount, createClient, isSuccessful } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";

export const EVALUATOR_ADDRESS = "0x45BEcc09DE1985DD3b6A670d8F916f10867f00B9" as Address;
export const EVIDENCE_REGISTRY_ADDRESS = "0x6a6c95C558Ad0f79eF2D4b7832A2D90A4dC739da" as Address;
export const GENLAYER_CHAIN_ID = 61999;

export type LoanRequest = {
  request_id: string;
  borrower: Address;
  asset: Address;
  pool: Address;
  collateral_value: bigint;
  requested_amount: bigint;
  liquidity: bigint;
  policy_version: bigint;
  max_ltv_bps: bigint;
  expires_at: bigint;
};

export type DecisionStatus = "APPROVED" | "REJECTED" | "REQUIRES_REVIEW";
export type RiskAssessment = {
  riskClassification: "LOW" | "MEDIUM" | "HIGH" | "INSUFFICIENT_EVIDENCE";
  assessmentRationale: string;
  marketRiskFindings: string;
  liquidityRiskFindings: string;
  marketEvidenceStatus: "VERIFIED" | "UNAVAILABLE";
  assessedCollateralValue: bigint;
  verifiedCollateralAmount: bigint;
  borrowerClaimedCollateralValue: bigint;
  borrowerClaimedLiquidity: bigint;
  verifiedLiquidity: bigint;
  evidenceHash: Hex;
  evidenceBlockHash: Hex;
  evidenceChainId: bigint;
  evidenceAsset: Address;
  evidencePool: Address;
  evidenceRegistry: Address;
  evidenceBlockNumber: bigint;
  evidenceBlockTimestamp: bigint;
  evidenceObservedAt: bigint;
  evidenceTotalSupplied: bigint;
  evidenceTotalBorrowed: bigint;
  evidenceTokenSupply: bigint;
  evidenceCollateralFactorBps: bigint;
  evidencePoolPaused: boolean;
  evidencePoolCodeHash: Hex;
  evidenceTokenCodeHash: Hex;
  evidenceSources: string[];
  evidenceFresh: boolean;
};
export type StructuredDecision = {
  decisionId: Hex;
  requestId: Hex;
  status: DecisionStatus;
  reason: string;
  borrower: Address;
  asset: Address;
  pool: Address;
  policyVersion: bigint;
  maxAmount: bigint;
  maxLtvBps: bigint;
  expiresAt: bigint;
  payloadHash: Hex;
  assessment: RiskAssessment;
};

type GenLayerClient = ReturnType<typeof createClient>;
export type GenLayerGateway = Pick<
  GenLayerClient,
  "getChainId" | "getContractSchema" | "estimateTransactionFeesForWrite" | "writeContract" | "waitForFinalization"
>;
export type RegistryReceipt = { transactionHash: Hex; blockNumber: bigint };
export type RegistryRegistrationContext = { requestFingerprint: Hex; genlayerTxId: string };
export type RegistryRecovery = { decision: StructuredDecision; genlayerTxId: string };
export type RegistryWriter = {
  register(decision: StructuredDecision, context: RegistryRegistrationContext): Promise<RegistryReceipt>;
  recover?(request: LoanRequest): Promise<RegistryRecovery | undefined>;
};

const addressPattern = /^0x[0-9a-fA-F]{40}$/;
const bytes32Pattern = /^0x[0-9a-fA-F]{64}$/;
const uint256Max = (1n << 256n) - 1n;
const derivationTypes = [
  { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "address" },
  { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" },
] as const;
const payloadTypes = [
  { type: "bytes32" }, { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "address" },
  { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" },
] as const;
const evidenceTypes = [
  { type: "uint256" }, { type: "uint256" }, { type: "uint256" },
  { type: "address" }, { type: "address" }, { type: "address" },
  { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" },
  { type: "uint256" }, { type: "uint256" }, { type: "bool" },
  { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" },
] as const;
const requestFingerprintTypes = [
  { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "address" },
  { type: "uint256" }, { type: "uint256" }, { type: "uint256" },
  { type: "uint256" }, { type: "uint256" }, { type: "uint256" },
] as const;

export function fingerprintLoanRequest(request: LoanRequest): Hex {
  validateLoanRequest(request);
  return keccak256(encodeAbiParameters(requestFingerprintTypes, [
    request.request_id as Hex,
    request.borrower,
    request.asset,
    request.pool,
    request.collateral_value,
    request.requested_amount,
    request.liquidity,
    request.policy_version,
    request.max_ltv_bps,
    request.expires_at,
  ]));
}

function assertAddress(value: string, field: string): asserts value is Address {
  if (!addressPattern.test(value)) throw new Error(`request ${field} is not a valid Ethereum address`);
}

function assertUint256(value: bigint, field: string): void {
  if (value < 0n || value > uint256Max) throw new Error(`request ${field} is outside uint256 range`);
}

export function validateLoanRequest(request: LoanRequest): void {
  if (!bytes32Pattern.test(request.request_id) || /^0x0{64}$/i.test(request.request_id)) {
    throw new Error("request ID must be a nonzero bytes32");
  }
  assertAddress(request.borrower, "borrower");
  assertAddress(request.asset, "asset");
  assertAddress(request.pool, "pool");
  for (const [field, value] of Object.entries({
    collateral_value: request.collateral_value,
    requested_amount: request.requested_amount,
    liquidity: request.liquidity,
    policy_version: request.policy_version,
    max_ltv_bps: request.max_ltv_bps,
    expires_at: request.expires_at,
  })) {
    if (typeof value !== "bigint") throw new Error(`request ${field} must be a bigint`);
    assertUint256(value, field);
  }
  if (request.requested_amount <= 0n || request.collateral_value <= 0n || request.policy_version <= 0n || request.expires_at <= 0n) {
    throw new Error("request amount, collateral, policy version, and expiry must be positive");
  }
  if (request.max_ltv_bps <= 0n || request.max_ltv_bps > 10_000n) {
    throw new Error("request LTV limit must be between 1 and 10000 bps");
  }
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      throw new Error("GenLayer result is not valid JSON");
    }
    return asObject(parsed);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("GenLayer result is not a JSON object");
  }
  return value as Record<string, unknown>;
}

function uintValue(value: unknown, field: string): bigint {
  let parsed: bigint;
  try {
    if (typeof value === "bigint") parsed = value;
    else if (typeof value === "number" && Number.isSafeInteger(value)) parsed = BigInt(value);
    else if (typeof value === "string" && value.length <= 78 && /^\d+$/.test(value)) parsed = BigInt(value);
    else throw new Error();
  } catch {
    throw new Error(`decision ${field} is not an unsigned integer`);
  }
  if (parsed < 0n || parsed > uint256Max) throw new Error(`decision ${field} is outside uint256 range`);
  return parsed;
}

function statusCode(status: DecisionStatus): 1 | 2 | 3 {
  if (status === "APPROVED") return 1;
  if (status === "REJECTED") return 2;
  return 3;
}

function finalizedResult(value: unknown): unknown {
  if (value === null || typeof value !== "object") throw new Error("GenLayer finalization response is malformed");
  const transaction = value as Record<string, unknown>;
  if (!isSuccessful(value as Parameters<typeof isSuccessful>[0])) {
    throw new Error(
      `GenLayer execution failed: ${String(transaction.statusName ?? "unknown status")} / ${String(transaction.txExecutionResultName ?? "unknown result")}`,
    );
  }
  const result = transaction.result;
  if (result !== undefined && typeof result !== "number") return result;
  if (transaction.return_data !== undefined) return transaction.return_data;
  if (transaction.execution_result !== undefined) return transaction.execution_result;
  throw new Error("GenLayer finalized transaction did not contain an execution result");
}

export function computeEvidenceHash(evidence: RiskAssessment): Hex {
  return keccak256(encodeAbiParameters(evidenceTypes, [
    evidence.evidenceChainId,
    evidence.evidenceBlockNumber,
    evidence.evidenceBlockTimestamp,
    evidence.evidenceAsset,
    evidence.evidencePool,
    evidence.evidenceRegistry,
    evidence.verifiedCollateralAmount,
    evidence.evidenceTotalSupplied,
    evidence.evidenceTotalBorrowed,
    evidence.verifiedLiquidity,
    evidence.evidenceTokenSupply,
    evidence.evidenceCollateralFactorBps,
    evidence.evidencePoolPaused,
    evidence.evidenceBlockHash,
    evidence.evidencePoolCodeHash,
    evidence.evidenceTokenCodeHash,
  ]));
}

function validateAssessment(value: unknown, request: LoanRequest, now: bigint): RiskAssessment {
  const raw = typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
  if (!raw) throw new Error("decision assessment is missing or malformed");
  if (
    raw.riskClassification !== "LOW" && raw.riskClassification !== "MEDIUM" &&
    raw.riskClassification !== "HIGH" && raw.riskClassification !== "INSUFFICIENT_EVIDENCE"
  ) throw new Error("decision assessment has an invalid risk classification");
  if (raw.marketEvidenceStatus !== "VERIFIED" && raw.marketEvidenceStatus !== "UNAVAILABLE") {
    throw new Error("decision assessment has an invalid market evidence status");
  }
  for (const field of ["assessmentRationale", "marketRiskFindings", "liquidityRiskFindings"] as const) {
    if (typeof raw[field] !== "string" || raw[field].length === 0 || raw[field].length > 512) {
      throw new Error(`decision assessment ${field} is invalid`);
    }
  }
  if (typeof raw.evidenceFresh !== "boolean" || typeof raw.evidencePoolPaused !== "boolean") {
    throw new Error("decision assessment evidence flags are invalid");
  }
  if (!Array.isArray(raw.evidenceSources) || raw.evidenceSources.length < 2 ||
      raw.evidenceSources.some((source) => typeof source !== "string" || source.length > 128) ||
      new Set(raw.evidenceSources).size < 2) {
    throw new Error("decision assessment must identify independent evidence sources");
  }
  const evidence: RiskAssessment = {
    riskClassification: raw.riskClassification,
    assessmentRationale: raw.assessmentRationale as string,
    marketRiskFindings: raw.marketRiskFindings as string,
    liquidityRiskFindings: raw.liquidityRiskFindings as string,
    marketEvidenceStatus: raw.marketEvidenceStatus,
    assessedCollateralValue: uintValue(raw.assessedCollateralValue, "assessment.assessedCollateralValue"),
    verifiedCollateralAmount: uintValue(raw.verifiedCollateralAmount, "assessment.verifiedCollateralAmount"),
    borrowerClaimedCollateralValue: uintValue(raw.borrowerClaimedCollateralValue, "assessment.borrowerClaimedCollateralValue"),
    borrowerClaimedLiquidity: uintValue(raw.borrowerClaimedLiquidity, "assessment.borrowerClaimedLiquidity"),
    verifiedLiquidity: uintValue(raw.verifiedLiquidity, "assessment.verifiedLiquidity"),
    evidenceHash: String(raw.evidenceHash) as Hex,
    evidenceBlockHash: String(raw.evidenceBlockHash) as Hex,
    evidenceChainId: uintValue(raw.evidenceChainId, "assessment.evidenceChainId"),
    evidenceAsset: String(raw.evidenceAsset) as Address,
    evidencePool: String(raw.evidencePool) as Address,
    evidenceRegistry: String(raw.evidenceRegistry) as Address,
    evidenceBlockNumber: uintValue(raw.evidenceBlockNumber, "assessment.evidenceBlockNumber"),
    evidenceBlockTimestamp: uintValue(raw.evidenceBlockTimestamp, "assessment.evidenceBlockTimestamp"),
    evidenceObservedAt: uintValue(raw.evidenceObservedAt, "assessment.evidenceObservedAt"),
    evidenceTotalSupplied: uintValue(raw.evidenceTotalSupplied, "assessment.evidenceTotalSupplied"),
    evidenceTotalBorrowed: uintValue(raw.evidenceTotalBorrowed, "assessment.evidenceTotalBorrowed"),
    evidenceTokenSupply: uintValue(raw.evidenceTokenSupply, "assessment.evidenceTokenSupply"),
    evidenceCollateralFactorBps: uintValue(raw.evidenceCollateralFactorBps, "assessment.evidenceCollateralFactorBps"),
    evidencePoolPaused: raw.evidencePoolPaused,
    evidencePoolCodeHash: String(raw.evidencePoolCodeHash) as Hex,
    evidenceTokenCodeHash: String(raw.evidenceTokenCodeHash) as Hex,
    evidenceSources: raw.evidenceSources as string[],
    evidenceFresh: raw.evidenceFresh,
  };
  for (const [field, hash] of [
    ["evidenceHash", evidence.evidenceHash],
    ["evidenceBlockHash", evidence.evidenceBlockHash],
    ["evidencePoolCodeHash", evidence.evidencePoolCodeHash],
    ["evidenceTokenCodeHash", evidence.evidenceTokenCodeHash],
  ] as const) {
    if (!bytes32Pattern.test(hash)) throw new Error(`decision assessment ${field} is invalid`);
  }
  for (const [field, address] of [
    ["evidenceAsset", evidence.evidenceAsset],
    ["evidencePool", evidence.evidencePool],
    ["evidenceRegistry", evidence.evidenceRegistry],
  ] as const) assertAddress(address, `assessment.${field}`);
  if (
    evidence.evidenceAsset.toLowerCase() !== request.asset.toLowerCase() ||
    evidence.evidencePool.toLowerCase() !== request.pool.toLowerCase()
  ) {
    throw new Error("decision assessment evidence chain or scope mismatch");
  }
  const noEvidence = evidence.evidenceBlockNumber === 0n && !evidence.evidenceFresh;
  if (
    (noEvidence && (evidence.evidenceChainId !== 0n ||
      evidence.evidenceBlockHash !== `0x${"00".repeat(32)}` ||
      evidence.evidenceHash !== `0x${"00".repeat(32)}`)) ||
    (!noEvidence && (
      evidence.evidenceChainId !== 11155111n ||
      evidence.evidenceRegistry.toLowerCase() !== EVIDENCE_REGISTRY_ADDRESS.toLowerCase()
    ))
  ) throw new Error("decision assessment evidence chain or registry mismatch");
  if (evidence.evidenceFresh &&
      (evidence.evidenceBlockTimestamp > now ||
        now - evidence.evidenceBlockTimestamp > 1_800n ||
        evidence.evidenceObservedAt < evidence.evidenceBlockTimestamp)) {
    throw new Error("decision assessment evidence is stale");
  }
  if (evidence.evidenceBlockNumber > 0n) {
    const expectedEvidenceHash = computeEvidenceHash(evidence);
    if (expectedEvidenceHash.toLowerCase() !== evidence.evidenceHash.toLowerCase()) {
      throw new Error("decision assessment evidence hash mismatch");
    }
  } else if (evidence.evidenceHash !== `0x${"00".repeat(32)}`) {
    throw new Error("decision without evidence must use an empty evidence hash");
  }
  return evidence;
}

export function validateDecision(raw: unknown, request: LoanRequest, now = BigInt(Math.floor(Date.now() / 1000))): StructuredDecision {
  validateLoanRequest(request);
  const decision = asObject(raw);
  const assessment = validateAssessment(decision.assessment, request, now);
  for (const field of [
    "decisionId", "requestId", "status", "reason", "borrower", "asset", "pool",
    "policyVersion", "maxAmount", "maxLtvBps", "expiresAt", "payloadHash",
  ]) {
    if (decision[field] === undefined || decision[field] === null) throw new Error(`missing decision field: ${field}`);
  }
  if (typeof decision.requestId !== "string" || !bytes32Pattern.test(decision.requestId) ||
      decision.requestId.toLowerCase() !== request.request_id.toLowerCase()) {
    throw new Error("decision request ID mismatch");
  }
  if (typeof decision.borrower !== "string" || typeof decision.asset !== "string" || typeof decision.pool !== "string") {
    throw new Error("decision scope fields must be addresses");
  }
  assertAddress(decision.borrower, "borrower");
  assertAddress(decision.asset, "asset");
  assertAddress(decision.pool, "pool");
  if (decision.borrower.toLowerCase() !== request.borrower.toLowerCase() ||
      decision.asset.toLowerCase() !== request.asset.toLowerCase() ||
      decision.pool.toLowerCase() !== request.pool.toLowerCase()) {
    throw new Error("decision scope mismatch");
  }
  if (decision.status !== "APPROVED" && decision.status !== "REJECTED" && decision.status !== "REQUIRES_REVIEW") {
    throw new Error("invalid decision status");
  }
  if (typeof decision.reason !== "string" || decision.reason.length === 0 || decision.reason.length > 512) {
    throw new Error("decision reason is missing or too long");
  }
  const status = decision.status;
  const policyVersion = uintValue(decision.policyVersion, "policyVersion");
  const maxAmount = uintValue(decision.maxAmount, "maxAmount");
  const maxLtvBps = uintValue(decision.maxLtvBps, "maxLtvBps");
  const expiresAt = uintValue(decision.expiresAt, "expiresAt");
  if (policyVersion !== request.policy_version) throw new Error("decision policy version mismatch");
  if (maxAmount > request.requested_amount || maxAmount > assessment.verifiedLiquidity) throw new Error("decision amount exceeds request or independently verified liquidity");
  if (maxLtvBps <= 0n || maxLtvBps > 10_000n || maxLtvBps > 5_000n) {
    throw new Error("decision LTV limit is invalid");
  }
  if (status === "APPROVED") {
    throw new Error("approval is disabled until a verified market-price source is configured");
  }
  if (maxAmount !== 0n) throw new Error("non-approved decision cannot authorize an amount");
  if (expiresAt <= now || expiresAt > request.expires_at) throw new Error("decision expiry is invalid or expired");
  if (typeof decision.decisionId !== "string" || !bytes32Pattern.test(decision.decisionId)) {
    throw new Error("invalid decision ID");
  }
  if (typeof decision.payloadHash !== "string" || !bytes32Pattern.test(decision.payloadHash)) {
    throw new Error("invalid payload hash");
  }

  const code = statusCode(status);
  const expectedDecisionId = keccak256(encodeAbiParameters(derivationTypes, [
    request.request_id as Hex,
    request.borrower,
    request.asset,
    request.pool,
    policyVersion,
    maxAmount,
    maxLtvBps,
    expiresAt,
    code,
  ]));
  if (decision.decisionId.toLowerCase() !== expectedDecisionId.toLowerCase()) {
    throw new Error("decision ID derivation mismatch");
  }
  const expectedPayloadHash = keccak256(encodeAbiParameters(payloadTypes, [
    request.request_id as Hex,
    expectedDecisionId,
    request.borrower,
    request.asset,
    request.pool,
    policyVersion,
    maxAmount,
    maxLtvBps,
    expiresAt,
    code,
  ]));
  if (decision.payloadHash.toLowerCase() !== expectedPayloadHash.toLowerCase()) {
    throw new Error("payload hash mismatch");
  }
  return {
    decisionId: expectedDecisionId,
    requestId: request.request_id as Hex,
    status,
    reason: decision.reason,
    borrower: request.borrower,
    asset: request.asset,
    pool: request.pool,
    policyVersion,
    maxAmount,
    maxLtvBps,
    expiresAt,
    payloadHash: expectedPayloadHash,
    assessment,
  };
}

export type BridgeOptions = {
  endpoint: string;
  accountPrivateKey?: Hex;
  client?: GenLayerGateway;
  now?: () => bigint;
};

export class GenLayerRiskBridge {
  private readonly client: GenLayerGateway;
  private readonly now: () => bigint;

  constructor(options: BridgeOptions) {
    if (studionet.id !== GENLAYER_CHAIN_ID) throw new Error(`Installed GenLayerJS Studionet ID mismatch: expected ${GENLAYER_CHAIN_ID}, received ${studionet.id}`);
    if (!options.endpoint) throw new Error("GenLayer Studionet RPC endpoint is required");
    if (!options.client && !options.accountPrivateKey) throw new Error("GenLayer signing key is required");
    this.client = options.client ?? createClient({
      chain: studionet,
      endpoint: options.endpoint,
      account: createAccount(options.accountPrivateKey),
    });
    this.now = options.now ?? (() => BigInt(Math.floor(Date.now() / 1000)));
  }

  async evaluate(request: LoanRequest): Promise<{ decision: StructuredDecision; txId: string }> {
    validateLoanRequest(request);
    const chainId = await this.client.getChainId();
    if (chainId !== GENLAYER_CHAIN_ID) throw new Error(`GenLayer RPC chain ID mismatch: expected ${GENLAYER_CHAIN_ID}, received ${chainId}`);
    const schema = await this.client.getContractSchema(EVALUATOR_ADDRESS);
    if (!schema) throw new Error("Unable to retrieve the deployed Studionet evaluator schema");
    const args = [{
      request_id: request.request_id,
      borrower: request.borrower,
      asset: request.asset,
      pool: request.pool,
      collateral_value: request.collateral_value,
      requested_amount: request.requested_amount,
      liquidity: request.liquidity,
      policy_version: request.policy_version,
      max_ltv_bps: request.max_ltv_bps,
      expires_at: request.expires_at,
    }];
    const fees = await this.client.estimateTransactionFeesForWrite({
      address: EVALUATOR_ADDRESS,
      functionName: "evaluate",
      args,
    });
    const txId = String(await this.client.writeContract({
      address: EVALUATOR_ADDRESS,
      functionName: "evaluate",
      args,
      fees: { distribution: fees.distribution, feeValue: fees.feeValue },
    }));
    const finalized = await this.client.waitForFinalization({
      hash: txId as Parameters<GenLayerClient["waitForFinalization"]>[0]["hash"],
    });
    return {
      decision: validateDecision(finalizedResult(finalized), request, this.now()),
      txId,
    };
  }
}

export class GenLayerDecisionService {
  private readonly inFlight = new Set<string>();
  private readonly completed = new Set<string>();

  constructor(
    private readonly bridge: Pick<GenLayerRiskBridge, "evaluate">,
    private readonly registry: RegistryWriter,
    private readonly expectedScope?: { pool: Address; asset: Address },
    private readonly now = () => BigInt(Math.floor(Date.now() / 1000)),
  ) {}

  async evaluateAndRegister(request: LoanRequest): Promise<{
    decision: StructuredDecision;
    genlayerTxId: string;
    registryReceipt: RegistryReceipt;
  }> {
    if (this.expectedScope && (
      request.pool.toLowerCase() !== this.expectedScope.pool.toLowerCase() ||
      request.asset.toLowerCase() !== this.expectedScope.asset.toLowerCase()
    )) {
      throw new Error("request does not match the configured lending pool and asset");
    }
    const key = request.request_id.toLowerCase();
    if (this.inFlight.has(key) || this.completed.has(key)) throw new Error("request already submitted");
    this.inFlight.add(key);
    try {
      const requestFingerprint = fingerprintLoanRequest(request);
      const recovered = await this.registry.recover?.(request);
      const evaluation = recovered
        ? {
          decision: validateDecision(recovered.decision, request, this.now()),
          txId: recovered.genlayerTxId,
        }
        : await this.bridge.evaluate(request);
      const registryReceipt = await this.registry.register(evaluation.decision, {
        requestFingerprint,
        genlayerTxId: evaluation.txId,
      });
      this.completed.add(key);
      return {
        decision: evaluation.decision,
        genlayerTxId: evaluation.txId,
        registryReceipt,
      };
    } finally {
      this.inFlight.delete(key);
    }
  }
}
