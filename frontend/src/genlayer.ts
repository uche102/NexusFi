import type { Address, Hex } from "viem";
import { computePayloadHash, deriveDecisionId } from "./authorization";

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

const riskApiUrl = import.meta.env.VITE_RISK_API_URL;
const addressPattern = /^0x[0-9a-fA-F]{40}$/;
const bytes32Pattern = /^0x[0-9a-fA-F]{64}$/;

export const genlayerConfig = {
  mode: import.meta.env.VITE_GENLAYER_MODE === "local" ? "local" : "live",
  network: "studionet",
  chainId: 61999,
  evaluator: import.meta.env.VITE_GENLAYER_RISK_CONTRACT ?? "",
} as const;

function objectValue(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Risk API response is not an object");
  return value as Record<string, unknown>;
}

function bigintValue(value: unknown, field: string): bigint {
  if (typeof value !== "string" || value.length > 78 || !/^\d+$/.test(value)) throw new Error(`Risk API decision ${field} is invalid`);
  return BigInt(value);
}

function hexValue(value: unknown, pattern: RegExp, field: string): Hex {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`Risk API decision.assessment.${field} is invalid`);
  return value as Hex;
}

export async function evaluateLive(request: LoanRequest): Promise<{
  decision: StructuredDecision;
  genlayerTxId: string;
  registryTransactionHash: Hex;
  registryBlockNumber: bigint;
}> {
  if (!riskApiUrl) throw new Error("VITE_RISK_API_URL is required for server-side live evaluation");
  const response = await fetch(riskApiUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...request,
      collateral_value: request.collateral_value.toString(),
      requested_amount: request.requested_amount.toString(),
      liquidity: request.liquidity.toString(),
      policy_version: request.policy_version.toString(),
      max_ltv_bps: request.max_ltv_bps.toString(),
      expires_at: request.expires_at.toString(),
    }),
  });
  let raw: unknown;
  try {
    raw = await response.json() as unknown;
  } catch {
    throw new Error("Risk API returned invalid JSON");
  }
  const result = objectValue(raw);
  if (!response.ok) {
    throw new Error(typeof result.error === "string" ? result.error : `Risk API failed with HTTP ${response.status}`);
  }
  const rawDecision = objectValue(result.decision);
  if (rawDecision.assessment === undefined) throw new Error("Risk API decision.assessment is missing");
  const rawAssessment = objectValue(rawDecision.assessment);
  const status = rawDecision.status;
  if (status !== "APPROVED" && status !== "REJECTED" && status !== "REQUIRES_REVIEW") {
    throw new Error("Risk API returned an invalid decision status");
  }
  if (status === "APPROVED" && rawAssessment.marketEvidenceStatus !== "VERIFIED") {
    throw new Error("Risk API cannot approve borrowing without verified market evidence");
  }
  if (!["LOW", "MEDIUM", "HIGH", "INSUFFICIENT_EVIDENCE"].includes(String(rawAssessment.riskClassification)) ||
      !["VERIFIED", "UNAVAILABLE"].includes(String(rawAssessment.marketEvidenceStatus))) {
    throw new Error("Risk API decision.assessment has invalid classification or market evidence status");
  }
  for (const field of ["assessmentRationale", "marketRiskFindings", "liquidityRiskFindings"] as const) {
    if (typeof rawAssessment[field] !== "string" || rawAssessment[field].length === 0) {
      throw new Error(`Risk API decision.assessment.${field} is missing or invalid`);
    }
  }
  if (typeof rawAssessment.evidenceFresh !== "boolean" || typeof rawAssessment.evidencePoolPaused !== "boolean") {
    throw new Error("Risk API decision.assessment evidence flags are invalid");
  }
  if (!Array.isArray(rawAssessment.evidenceSources) || rawAssessment.evidenceSources.length < 2 ||
      rawAssessment.evidenceSources.some((source) => typeof source !== "string" || !source.length || source.length > 128) ||
      new Set(rawAssessment.evidenceSources).size < 2) {
    throw new Error("Risk API decision.assessment must identify independent evidence sources");
  }
  const decision: StructuredDecision = {
    decisionId: String(rawDecision.decisionId) as Hex,
    requestId: String(rawDecision.requestId) as Hex,
    status,
    reason: String(rawDecision.reason),
    borrower: String(rawDecision.borrower) as Address,
    asset: String(rawDecision.asset) as Address,
    pool: String(rawDecision.pool) as Address,
    policyVersion: bigintValue(rawDecision.policyVersion, "policyVersion"),
    maxAmount: bigintValue(rawDecision.maxAmount, "maxAmount"),
    maxLtvBps: bigintValue(rawDecision.maxLtvBps, "maxLtvBps"),
    expiresAt: bigintValue(rawDecision.expiresAt, "expiresAt"),
    payloadHash: String(rawDecision.payloadHash) as Hex,
    assessment: {
      riskClassification: rawAssessment.riskClassification as RiskAssessment["riskClassification"],
      assessmentRationale: String(rawAssessment.assessmentRationale),
      marketRiskFindings: String(rawAssessment.marketRiskFindings),
      liquidityRiskFindings: String(rawAssessment.liquidityRiskFindings),
      marketEvidenceStatus: rawAssessment.marketEvidenceStatus as RiskAssessment["marketEvidenceStatus"],
      assessedCollateralValue: bigintValue(rawAssessment.assessedCollateralValue, "assessment.assessedCollateralValue"),
      verifiedCollateralAmount: bigintValue(rawAssessment.verifiedCollateralAmount, "assessment.verifiedCollateralAmount"),
      borrowerClaimedCollateralValue: bigintValue(rawAssessment.borrowerClaimedCollateralValue, "assessment.borrowerClaimedCollateralValue"),
      borrowerClaimedLiquidity: bigintValue(rawAssessment.borrowerClaimedLiquidity, "assessment.borrowerClaimedLiquidity"),
      verifiedLiquidity: bigintValue(rawAssessment.verifiedLiquidity, "assessment.verifiedLiquidity"),
      evidenceHash: hexValue(rawAssessment.evidenceHash, bytes32Pattern, "evidenceHash"),
      evidenceBlockHash: hexValue(rawAssessment.evidenceBlockHash, bytes32Pattern, "evidenceBlockHash"),
      evidenceChainId: bigintValue(rawAssessment.evidenceChainId, "assessment.evidenceChainId"),
      evidenceAsset: hexValue(rawAssessment.evidenceAsset, addressPattern, "evidenceAsset") as Address,
      evidencePool: hexValue(rawAssessment.evidencePool, addressPattern, "evidencePool") as Address,
      evidenceRegistry: hexValue(rawAssessment.evidenceRegistry, addressPattern, "evidenceRegistry") as Address,
      evidenceBlockNumber: bigintValue(rawAssessment.evidenceBlockNumber, "assessment.evidenceBlockNumber"),
      evidenceBlockTimestamp: bigintValue(rawAssessment.evidenceBlockTimestamp, "assessment.evidenceBlockTimestamp"),
      evidenceObservedAt: bigintValue(rawAssessment.evidenceObservedAt, "assessment.evidenceObservedAt"),
      evidenceTotalSupplied: bigintValue(rawAssessment.evidenceTotalSupplied, "assessment.evidenceTotalSupplied"),
      evidenceTotalBorrowed: bigintValue(rawAssessment.evidenceTotalBorrowed, "assessment.evidenceTotalBorrowed"),
      evidenceTokenSupply: bigintValue(rawAssessment.evidenceTokenSupply, "assessment.evidenceTokenSupply"),
      evidenceCollateralFactorBps: bigintValue(rawAssessment.evidenceCollateralFactorBps, "assessment.evidenceCollateralFactorBps"),
      evidencePoolPaused: rawAssessment.evidencePoolPaused,
      evidencePoolCodeHash: hexValue(rawAssessment.evidencePoolCodeHash, bytes32Pattern, "evidencePoolCodeHash"),
      evidenceTokenCodeHash: hexValue(rawAssessment.evidenceTokenCodeHash, bytes32Pattern, "evidenceTokenCodeHash"),
      evidenceSources: rawAssessment.evidenceSources as string[],
      evidenceFresh: rawAssessment.evidenceFresh,
    },
  };
  if (!bytes32Pattern.test(decision.decisionId) || !bytes32Pattern.test(decision.requestId) ||
      !bytes32Pattern.test(decision.payloadHash) || !addressPattern.test(decision.borrower) ||
      !addressPattern.test(decision.asset) || !addressPattern.test(decision.pool)) {
    throw new Error("Risk API returned invalid decision identifiers");
  }
  if (decision.requestId.toLowerCase() !== request.request_id.toLowerCase() ||
      decision.borrower.toLowerCase() !== request.borrower.toLowerCase() ||
      decision.asset.toLowerCase() !== request.asset.toLowerCase() ||
      decision.pool.toLowerCase() !== request.pool.toLowerCase()) {
    throw new Error("Risk API decision scope mismatch");
  }
  if (decision.policyVersion !== request.policy_version ||
      decision.maxAmount > request.requested_amount ||
      decision.maxAmount > decision.assessment.verifiedLiquidity ||
      decision.maxLtvBps <= 0n ||
      decision.maxLtvBps > 5_000n ||
      decision.expiresAt <= BigInt(Math.floor(Date.now() / 1000)) ||
      decision.expiresAt > request.expires_at ||
      (status === "APPROVED" && decision.maxAmount * 10_000n > decision.assessment.assessedCollateralValue * decision.maxLtvBps)) {
    throw new Error("Risk API decision limits or expiry are invalid");
  }
  if ((status === "APPROVED" && decision.maxAmount === 0n) ||
      (status !== "APPROVED" && decision.maxAmount !== 0n)) {
    throw new Error("Risk API returned an invalid authorization amount");
  }
  const statusCode = status === "APPROVED" ? 1 : status === "REJECTED" ? 2 : 3;
  const fields = {
    requestId: decision.requestId,
    borrower: decision.borrower,
    asset: decision.asset,
    lendingPool: decision.pool,
    policyVersion: decision.policyVersion,
    maxAmount: decision.maxAmount,
    maxLtvBps: decision.maxLtvBps,
    expiresAt: decision.expiresAt,
    status: statusCode,
  };
  const expectedDecisionId = deriveDecisionId(fields);
  if (decision.decisionId.toLowerCase() !== expectedDecisionId.toLowerCase() ||
      decision.payloadHash.toLowerCase() !== computePayloadHash({ ...fields, decisionId: expectedDecisionId }).toLowerCase()) {
    throw new Error("Risk API decision hash mismatch");
  }
  if (typeof result.genlayerTxId !== "string" || result.genlayerTxId.length === 0 ||
      typeof result.registryTransactionHash !== "string" || !bytes32Pattern.test(result.registryTransactionHash)) {
    throw new Error("Risk API did not confirm both GenLayer and registry transactions");
  }
  return {
    decision,
    genlayerTxId: result.genlayerTxId,
    registryTransactionHash: result.registryTransactionHash as Hex,
    registryBlockNumber: bigintValue(result.registryBlockNumber, "registryBlockNumber"),
  };
}
