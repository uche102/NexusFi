import assert from "node:assert/strict";
import test from "node:test";
import { encodeAbiParameters, encodeFunctionData, keccak256, parseAbi, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { abi, decodeLocalnetTransaction } from "genlayer-js";
import {
  EVALUATOR_ADDRESS,
  EVIDENCE_REGISTRY_ADDRESS,
  computeEvidenceHash,
  fingerprintLoanRequest,
  GenLayerDecisionService,
  GenLayerRiskBridge,
  validateDecision,
  type GenLayerGateway,
  type LoanRequest,
  type RegistryReceipt,
  type RegistryWriter,
  type RiskAssessment,
  type StructuredDecision,
} from "./genlayer_bridge.js";
import {
  EvmDecisionRegistryWriter,
  type EvmRegistryConfig,
  type RegistryGateway,
} from "./evm_registry_writer.js";
import { FileRegistryJournalStore } from "./registry_journal.js";
import { parseLoanRequest, serializeResponse } from "./server.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const now = 1_900_000_000n;
const request: LoanRequest = {
  request_id: `0x${"11".repeat(32)}`,
  borrower: `0x${"22".repeat(20)}`,
  asset: `0x${"33".repeat(20)}`,
  pool: `0x${"44".repeat(20)}`,
  collateral_value: 1_000n,
  requested_amount: 100n,
  liquidity: 500n,
  policy_version: 1n,
  max_ltv_bps: 7_500n,
  expires_at: now + 600n,
};
const dummyHash = `0x${"aa".repeat(32)}` as Hex;
const testRelayer = privateKeyToAccount(generatePrivateKey());
const writerTestRegistryAbi = parseAbi([
  "function record((address borrower,address asset,address lendingPool,bytes32 requestId,bytes32 decisionId,uint256 policyVersion,uint256 maxAmount,uint256 maxLtvBps,uint256 expiresAt,bytes32 payloadHash,uint8 status) d)",
]);
const registrationContext = {
  requestFingerprint: fingerprintLoanRequest(request),
  genlayerTxId: "test-genlayer-tx",
};
const registryReceipt: RegistryReceipt = { transactionHash: dummyHash, blockNumber: 23n };
const derivationTypes = [
  { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "address" },
  { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" },
] as const;
const payloadTypes = [
  { type: "bytes32" }, { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "address" },
  { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" },
] as const;

function makeDecision(
  status: StructuredDecision["status"] = "APPROVED",
  expiresAt = now + 300n,
  maxAmount = status === "APPROVED" ? request.requested_amount : 0n,
): StructuredDecision {
  const statusCode = status === "APPROVED" ? 1 : status === "REJECTED" ? 2 : 3;
  const maxLtvBps = 5_000n;
  const decisionId = keccak256(encodeAbiParameters(derivationTypes, [
    request.request_id as Hex,
    request.borrower,
    request.asset,
    request.pool,
    request.policy_version,
    maxAmount,
    maxLtvBps,
    expiresAt,
    statusCode,
  ]));
  const payloadHash = keccak256(encodeAbiParameters(payloadTypes, [
    request.request_id as Hex,
    decisionId,
    request.borrower,
    request.asset,
    request.pool,
    request.policy_version,
    maxAmount,
    maxLtvBps,
    expiresAt,
    statusCode,
  ]));
  const assessment: RiskAssessment = {
    riskClassification: "INSUFFICIENT_EVIDENCE",
    assessmentRationale: "No verified market source is configured for the Sepolia MockERC20.",
    marketRiskFindings: "Market value unavailable.",
    liquidityRiskFindings: "Pool facts are independently read from Sepolia.",
    marketEvidenceStatus: "UNAVAILABLE",
    assessedCollateralValue: 0n,
    verifiedCollateralAmount: request.collateral_value,
    borrowerClaimedCollateralValue: request.collateral_value,
    borrowerClaimedLiquidity: request.liquidity,
    verifiedLiquidity: request.liquidity,
    evidenceHash: `0x${"00".repeat(32)}`,
    evidenceBlockHash: dummyHash,
    evidenceChainId: 11155111n,
    evidenceAsset: request.asset,
    evidencePool: request.pool,
    evidenceRegistry: EVIDENCE_REGISTRY_ADDRESS,
    evidenceBlockNumber: 23n,
    evidenceBlockTimestamp: now - 20n,
    evidenceObservedAt: now,
    evidenceTotalSupplied: request.liquidity,
    evidenceTotalBorrowed: 0n,
    evidenceTokenSupply: 1_000n,
    evidenceCollateralFactorBps: 7_500n,
    evidencePoolPaused: false,
    evidencePoolCodeHash: dummyHash,
    evidenceTokenCodeHash: dummyHash,
    evidenceSources: ["ethereum-sepolia-rpc.publicnode.com", "1rpc.io"],
    evidenceFresh: true,
  };
  assessment.evidenceHash = computeEvidenceHash(assessment);
  return {
    decisionId,
    requestId: request.request_id as Hex,
    status,
    reason: status === "APPROVED" ? "policy_checks_passed" : "policy rejected request",
    borrower: request.borrower,
    asset: request.asset,
    pool: request.pool,
    policyVersion: request.policy_version,
    maxAmount,
    maxLtvBps,
    expiresAt,
    payloadHash,
    assessment,
  };
}

function finalized(decision: StructuredDecision) {
  return {
    result: JSON.stringify({
      ...decision,
      policyVersion: decision.policyVersion.toString(),
      maxAmount: decision.maxAmount.toString(),
      maxLtvBps: decision.maxLtvBps.toString(),
      expiresAt: decision.expiresAt.toString(),
      assessment: Object.fromEntries(
        Object.entries(decision.assessment).map(([key, value]) => [
          key,
          typeof value === "bigint" ? value.toString() : value,
        ]),
      ),
    }),
    statusName: "FINALIZED",
    txExecutionResultName: "FINISHED_WITH_RETURN",
  };
}

function flatDecision(decision: StructuredDecision) {
  const { assessment, ...fields } = decision;
  return { ...fields, ...assessment };
}

function studioReceipt(decision: unknown, decoded = true) {
  const json = JSON.stringify(decision, (_key, value) => typeof value === "bigint" ? value.toString() : value);
  const raw = Buffer.concat([Buffer.from([0]), Buffer.from(abi.calldata.encode(json))]).toString("base64");
  const receipt = {
    status: 7, statusName: "FINALIZED", result: 1, txExecutionResult: 1, txExecutionResultName: "FINISHED_WITH_RETURN",
    data: {}, consensus_data: { final: true, leader_receipt: [{ execution_result: "SUCCESS", result: raw }] },
  };
  return decoded ? decodeLocalnetTransaction(receipt as never) : receipt;
}

function mockGateway(response: unknown, calls: string[] = []): GenLayerGateway {
  return {
    getChainId: async () => {
      calls.push("chain");
      return 61999;
    },
    getContractSchema: async (address) => {
      calls.push("schema");
      assert.equal(address, EVALUATOR_ADDRESS);
      return { methods: { evaluate: {} } } as never;
    },
    estimateTransactionFeesForWrite: async (write) => {
      calls.push("estimate");
      assert.equal(write.address, EVALUATOR_ADDRESS);
      return { distribution: {} as never, feeValue: 0n } as never;
    },
    writeContract: async (write) => {
      calls.push("write");
      assert.equal(write.address, EVALUATOR_ADDRESS);
      return dummyHash;
    },
    waitForFinalization: async (options) => {
      calls.push("finalize");
      assert.equal(options.fullTransaction, true);
      assert.equal(options.interval, 3_000);
      assert.equal(options.retries, 120);
      return response as never;
    },
  } as GenLayerGateway;
}

const evmConfig: EvmRegistryConfig = {
  rpcUrl: "http://127.0.0.1:8545",
  chainId: 31337,
  registryAddress: `0x${"55".repeat(20)}` as Address,
  poolAddress: request.pool,
  assetAddress: request.asset,
  relayerAddress: testRelayer.address,
};

function mockRegistryGateway(options: {
  role?: boolean;
  receiptStatus?: "success" | "reverted";
  expectedStatus?: 1 | 2 | 3;
  calls?: string[];
  hashes?: { prepared?: Hex };
} = {}): RegistryGateway {
  const calls = options.calls ?? [];
  const hashes = options.hashes ?? {};
  return {
    getChainId: async () => evmConfig.chainId,
    hasRelayerRole: async (registry, address) => {
      calls.push("role");
      assert.equal(registry, evmConfig.registryAddress);
      assert.equal(address, evmConfig.relayerAddress);
      return options.role ?? true;
    },
    prepareRecord: async (registry, record) => {
      calls.push("prepare");
      assert.equal(registry, evmConfig.registryAddress);
      assert.equal(record.status, options.expectedStatus ?? 1);
      const rawTransaction = await testRelayer.signTransaction({
        chainId: evmConfig.chainId,
        nonce: 0,
        to: registry,
        value: 0n,
        gas: 500_000n,
        gasPrice: 1_000_000_000n,
        data: encodeFunctionData({
          abi: writerTestRegistryAbi,
          functionName: "record",
          args: [record],
        }),
      });
      const transactionHash = keccak256(rawTransaction);
      hashes.prepared = transactionHash;
      return { rawTransaction, transactionHash };
    },
    broadcastTransaction: async (rawTransaction) => {
      calls.push("broadcast");
      return keccak256(rawTransaction);
    },
    waitForReceipt: async (hash) => {
      calls.push("receipt");
      assert.equal(hash, hashes.prepared);
      return { status: options.receiptStatus ?? "success", blockNumber: 23n };
    },
  };
}

test("finalized insufficient-evidence assessment is registered as non-borrowable", async () => {
  const calls: string[] = [];
  const review = makeDecision("REQUIRES_REVIEW");
  const bridge = new GenLayerRiskBridge({ endpoint: "https://studio.genlayer.com/api", client: mockGateway(finalized(review), calls), now: () => now });
  const registry: RegistryWriter = {
    register: async (decision) => {
      calls.push("registry");
      assert.equal(decision.status, "REQUIRES_REVIEW");
      return registryReceipt;
    },
  };
  const service = new GenLayerDecisionService(bridge, registry);
  const result = await service.evaluateAndRegister(request);
  assert.equal(result.decision.status, "REQUIRES_REVIEW");
  assert.equal(result.registryReceipt.transactionHash, dummyHash);
  assert.deepEqual(calls, ["chain", "schema", "estimate", "write", "finalize", "registry"]);
});

test("bridge refuses an evaluator schema without evaluate before any transaction", async () => {
  const calls: string[] = [];
  const client = mockGateway(finalized(makeDecision()), calls);
  client.getContractSchema = async () => { calls.push("schema"); return { methods: {} } as never; };
  const bridge = new GenLayerRiskBridge({ endpoint: "https://studio.genlayer.com/api", client, now: () => now });
  await assert.rejects(bridge.evaluate(request), /deployed Studionet evaluator evaluate schema/);
  assert.deepEqual(calls, ["chain", "schema"]);
});

test("flat immutable evaluator assessments are normalized for the browser", () => {
  const decision = makeDecision("REQUIRES_REVIEW");
  const flat = flatDecision(decision);
  assert.equal("assessment" in flat, false);
  assert.deepEqual(validateDecision(flat, request, now).assessment, decision.assessment);
  assert.deepEqual(validateDecision({ ...flat, assessment: decision.assessment }, request, now).assessment, decision.assessment);
  assert.throws(() => validateDecision({ ...flat, assessment: null }, request, now), /assessment is missing or malformed/);
});

test("Studio leader receipt returns the flat assessment when the top-level result is a consensus code", async () => {
  const decision = makeDecision("REQUIRES_REVIEW");
  for (const decoded of [true, false]) {
    const receipt = studioReceipt(flatDecision(decision), decoded);
    const bridge = new GenLayerRiskBridge({ endpoint: "https://studio.genlayer.com/api", client: mockGateway(receipt), now: () => now });
    assert.deepEqual((await bridge.evaluate(request)).decision.assessment, decision.assessment);
  }
});

test("Studio raw calldata is decoded when readable output is unavailable", async () => {
  const decision = makeDecision("REQUIRES_REVIEW");
  const receipt = studioReceipt(flatDecision(decision)) as unknown as { consensus_data: { leader_receipt: Array<{ result: { payload: { readable?: string } } }> } };
  delete receipt.consensus_data.leader_receipt[0].result.payload.readable;
  const bridge = new GenLayerRiskBridge({ endpoint: "https://studio.genlayer.com/api", client: mockGateway(receipt), now: () => now });
  assert.deepEqual((await bridge.evaluate(request)).decision.assessment, decision.assessment);
});

test("Studio snake-case status and execution fields are recognized", async () => {
  const decision = makeDecision("REQUIRES_REVIEW");
  const receipt = studioReceipt(decision);
  const { statusName, txExecutionResultName, status, txExecutionResult, ...rest } = receipt as Record<string, unknown>;
  const bridge = new GenLayerRiskBridge({ endpoint: "https://studio.genlayer.com/api", client: mockGateway({
    ...rest, status_name: statusName, tx_execution_result_name: txExecutionResultName,
  }), now: () => now });
  assert.deepEqual((await bridge.evaluate(request)).decision.assessment, decision.assessment);
});

test("a finalized Studio receipt can confirm execution from its latest successful leader", async () => {
  const decision = makeDecision("REQUIRES_REVIEW");
  const receipt = studioReceipt(flatDecision(decision));
  const { txExecutionResult, txExecutionResultName, ...rest } = receipt as Record<string, unknown>;
  const bridge = new GenLayerRiskBridge({ endpoint: "https://studio.genlayer.com/api", client: mockGateway(rest), now: () => now });
  assert.deepEqual((await bridge.evaluate(request)).decision.assessment, decision.assessment);
});

test("a missing assessment is rejected before registry registration", async () => {
  let registrations = 0;
  const decision = { ...makeDecision("REQUIRES_REVIEW"), assessment: undefined } as unknown as StructuredDecision;
  const service = new GenLayerDecisionService(
    { evaluate: async () => ({ decision, txId: "genlayer-tx" }) },
    { register: async () => { registrations += 1; return registryReceipt; } },
  );
  await assert.rejects(service.evaluateAndRegister(request), /missing decision\.assessment/);
  const incomplete = { ...makeDecision("REQUIRES_REVIEW"), assessment: {} } as unknown as StructuredDecision;
  const incompleteService = new GenLayerDecisionService(
    { evaluate: async () => ({ decision: incomplete, txId: "genlayer-tx" }) },
    { register: async () => { registrations += 1; return registryReceipt; } },
  );
  await assert.rejects(incompleteService.evaluateAndRegister(request), /incomplete decision\.assessment/);
  assert.equal(registrations, 0);
});

test("failed GenLayer execution is never sent to the EVM registry", async () => {
  const failed = { ...finalized(makeDecision()), txExecutionResultName: "REVERTED" };
  const bridge = new GenLayerRiskBridge({
    endpoint: "https://studio.genlayer.com/api",
    client: mockGateway(failed),
    now: () => now,
  });
  let registrations = 0;
  const service = new GenLayerDecisionService(bridge, {
    register: async () => { registrations += 1; return registryReceipt; },
  });
  await assert.rejects(service.evaluateAndRegister(request), /GenLayer execution failed/);
  assert.equal(registrations, 0);
});

test("rejection is registered with a non-approving status", async () => {
  const decision = makeDecision("REJECTED");
  let recordedStatus: StructuredDecision["status"] | undefined;
  const service = new GenLayerDecisionService(
    { evaluate: async () => ({ decision, txId: "genlayer-tx" }) },
    { register: async (result) => { recordedStatus = result.status; return registryReceipt; } },
  );
  const result = await service.evaluateAndRegister(request);
  assert.equal(result.decision.status, "REJECTED");
  assert.equal(recordedStatus, "REJECTED");
});

test("review-required decisions register with non-borrowable status", async () => {
  const decision = makeDecision("REQUIRES_REVIEW");
  const writer = new EvmDecisionRegistryWriter(evmConfig, mockRegistryGateway({ expectedStatus: 3 }));
  const receipt = await writer.register(decision, registrationContext);
  assert.notEqual(receipt.transactionHash, dummyHash);
});

test("invalid response fields, status, scope, and amount are rejected", () => {
  const valid = makeDecision("REQUIRES_REVIEW");
  assert.throws(() => validateDecision(null, request, now), /not a JSON object/);
  assert.throws(() => validateDecision({ ...valid, status: "UNKNOWN" }, request, now), /invalid decision status/);
  assert.throws(() => validateDecision({ ...valid, borrower: `0x${"77".repeat(20)}` }, request, now), /scope mismatch/);
  assert.throws(() => validateDecision({ ...valid, maxAmount: "1001" }, request, now), /decision amount exceeds request/);
  assert.throws(() => validateDecision({ ...valid, assessment: undefined }, request, now), /assessment is missing or malformed/);
  assert.throws(() => validateDecision({ ...valid, assessment: { ...valid.assessment, riskClassification: "BOGUS" } }, request, now), /invalid risk classification/);
  assert.throws(() => validateDecision({ ...valid, assessment: { ...valid.assessment, evidenceHash: dummyHash } }, request, now), /evidence hash mismatch/);
});

test("approval is blocked without verified market-price evidence", () => {
  const fabricated = makeDecision("APPROVED");
  assert.throws(() => validateDecision(fabricated, request, now), /approval is disabled/);
});

test("stale or non-independent evidence sources cannot support a decision", () => {
  const stale = makeDecision("REQUIRES_REVIEW");
  stale.assessment.evidenceBlockTimestamp = now - 1_801n;
  stale.assessment.evidenceHash = computeEvidenceHash(stale.assessment);
  assert.throws(() => validateDecision(stale, request, now), /evidence is stale/);

  const duplicateSource = makeDecision("REQUIRES_REVIEW");
  duplicateSource.assessment.evidenceSources = ["same-rpc.example", "same-rpc.example"];
  assert.throws(() => validateDecision(duplicateSource, request, now), /independent evidence sources/);
});

test("decision ID and payload hash mismatches are rejected", () => {
  const valid = makeDecision("REQUIRES_REVIEW");
  assert.throws(() => validateDecision({ ...valid, decisionId: dummyHash }, request, now), /decision ID derivation mismatch/);
  assert.throws(() => validateDecision({ ...valid, payloadHash: dummyHash }, request, now), /payload hash mismatch/);
});

test("expired decisions are rejected before EVM registration", async () => {
  const expired = makeDecision("REQUIRES_REVIEW", now - 1n);
  const bridge = new GenLayerRiskBridge({ endpoint: "https://studio.genlayer.com/api", client: mockGateway(finalized(expired)), now: () => now });
  await assert.rejects(bridge.evaluate(request), /expiry is invalid or expired/);
});

test("bridge refuses an RPC endpoint on a chain other than Studionet", async () => {
  const calls: string[] = [];
  const client = mockGateway(finalized(makeDecision()), calls);
  client.getChainId = async () => 31337;
  const bridge = new GenLayerRiskBridge({ endpoint: "https://studio.genlayer.com/api", client, now: () => now });
  await assert.rejects(bridge.evaluate(request), /RPC chain ID mismatch/);
  assert.deepEqual(calls, []);
});

test("duplicate requests are rejected after a completed registration", async () => {
  let evaluations = 0;
  const service = new GenLayerDecisionService(
    { evaluate: async () => { evaluations += 1; return { decision: makeDecision(), txId: "genlayer-tx" }; } },
    { register: async () => registryReceipt },
  );
  await service.evaluateAndRegister(request);
  await assert.rejects(service.evaluateAndRegister(request), /request already submitted/);
  assert.equal(evaluations, 1);
});

test("concurrent duplicate requests permit only one evaluation", async () => {
  let releaseEvaluation: ((value: { decision: StructuredDecision; txId: string }) => void) | undefined;
  let markStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  const gate = new Promise<{ decision: StructuredDecision; txId: string }>((resolve) => { releaseEvaluation = resolve; });
  let evaluations = 0;
  const service = new GenLayerDecisionService(
    { evaluate: async () => { evaluations += 1; markStarted?.(); return gate; } },
    { register: async () => registryReceipt },
  );
  const first = service.evaluateAndRegister(request);
  await started;
  await assert.rejects(service.evaluateAndRegister(request), /request already submitted/);
  releaseEvaluation?.({ decision: makeDecision(), txId: "genlayer-tx" });
  await first;
  assert.equal(evaluations, 1);
});

test("API accepts only requests and rejects frontend-supplied decisions", () => {
  const body = Object.fromEntries(Object.entries(request).map(([key, value]) => [
    key,
    typeof value === "bigint" ? value.toString() : value,
  ]));
  assert.deepEqual(parseLoanRequest(body), request);
  assert.throws(() => parseLoanRequest({ ...body, decision: makeDecision() }), /unsupported fields/);
});

test("API serialization preserves the finalized validated assessment", () => {
  const decision = makeDecision("REQUIRES_REVIEW");
  const response = serializeResponse({ decision, genlayerTxId: "genlayer-tx", registryReceipt });
  assert.equal(response.decision.decisionId, decision.decisionId);
  assert.equal(response.decision.assessment.assessmentRationale, decision.assessment.assessmentRationale);
  assert.equal(response.decision.assessment.verifiedLiquidity, decision.assessment.verifiedLiquidity.toString());
});

test("API serialization fails closed when assessment is missing", () => {
  const decision = { ...makeDecision("REQUIRES_REVIEW"), assessment: undefined } as unknown as StructuredDecision;
  assert.throws(() => serializeResponse({ decision, genlayerTxId: "genlayer-tx", registryReceipt }), /missing decision\.assessment/);
  const incomplete = { ...makeDecision("REQUIRES_REVIEW"), assessment: {} } as unknown as StructuredDecision;
  assert.throws(() => serializeResponse({ decision: incomplete, genlayerTxId: "genlayer-tx", registryReceipt }), /incomplete decision\.assessment/);
});

test("a failed evaluation releases the request ID for retry", async () => {
  let evaluations = 0;
  const service = new GenLayerDecisionService(
    { evaluate: async () => { evaluations += 1; if (evaluations === 1) throw new Error("temporary finalization failure"); return { decision: makeDecision(), txId: "genlayer-tx" }; } },
    { register: async () => registryReceipt },
  );
  await assert.rejects(service.evaluateAndRegister(request), /temporary finalization failure/);
  assert.equal((await service.evaluateAndRegister(request)).decision.status, "APPROVED");
  assert.equal(evaluations, 2);
});

test("failed EVM registration does not return approval and permits retry", async () => {
  let registrations = 0;
  const service = new GenLayerDecisionService(
    { evaluate: async () => ({ decision: makeDecision(), txId: "genlayer-tx" }) },
    { register: async () => { registrations += 1; if (registrations === 1) throw new Error("EVM receipt reverted"); return registryReceipt; } },
  );
  await assert.rejects(service.evaluateAndRegister(request), /EVM receipt reverted/);
  const result = await service.evaluateAndRegister(request);
  assert.equal(result.registryReceipt.transactionHash, dummyHash);
  assert.equal(registrations, 2);
});

test("unauthorized relayer cannot send a registry transaction", async () => {
  const calls: string[] = [];
  const writer = new EvmDecisionRegistryWriter(evmConfig, mockRegistryGateway({ role: false, calls }));
  await assert.rejects(writer.register(makeDecision(), registrationContext), /does not have registry RELAYER_ROLE/);
  assert.deepEqual(calls, ["role"]);
});

test("successful registry registration waits for a successful receipt", async () => {
  const calls: string[] = [];
  const hashes: { prepared?: Hex } = {};
  const writer = new EvmDecisionRegistryWriter(evmConfig, mockRegistryGateway({ calls, hashes }));
  const receipt = await writer.register(makeDecision(), registrationContext);
  assert.equal(receipt.transactionHash, hashes.prepared);
  assert.equal(receipt.blockNumber, registryReceipt.blockNumber);
  assert.deepEqual(calls, ["role", "prepare", "broadcast", "receipt"]);
});

test("receipt RPC failure retries the original transaction instead of resubmitting", async () => {
  const calls: string[] = [];
  const hashes: { prepared?: Hex } = {};
  const gateway = mockRegistryGateway({ calls, hashes });
  const waitForReceipt = gateway.waitForReceipt;
  let attempts = 0;
  gateway.waitForReceipt = async (hash) => {
    attempts += 1;
    if (attempts === 1) {
      calls.push("receipt");
      throw new Error("temporary receipt RPC failure");
    }
    return waitForReceipt(hash);
  };
  const writer = new EvmDecisionRegistryWriter(evmConfig, gateway);
  const decision = makeDecision();
  await assert.rejects(writer.register(decision, registrationContext), /temporary receipt RPC failure/);
  assert.equal((await writer.register(decision, registrationContext)).transactionHash, hashes.prepared);
  assert.equal(attempts, 2);
  assert.deepEqual(calls, ["role", "prepare", "broadcast", "receipt", "broadcast", "receipt"]);
});

test("reverted registry registration is surfaced", async () => {
  const writer = new EvmDecisionRegistryWriter(evmConfig, mockRegistryGateway({ receiptStatus: "reverted" }));
  await assert.rejects(writer.register(makeDecision(), registrationContext), /DecisionRegistry.record reverted/);
});

test("durable journal resumes the same signed EVM transaction after a server restart", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "nexusfi-relayer-"));
  t.after(async () => rm(directory, { recursive: true, force: true }));
  const journalPath = join(directory, "relayer-state.json");
  const calls: string[] = [];
  const hashes: { prepared?: Hex } = {};
  const gateway = mockRegistryGateway({ calls, hashes, expectedStatus: 3 });
  const originalBroadcast = gateway.broadcastTransaction;
  const originalWait = gateway.waitForReceipt;
  let broadcastAttempts = 0;
  let receiptAttempts = 0;
  gateway.broadcastTransaction = async (rawTransaction) => {
    broadcastAttempts += 1;
    if (broadcastAttempts === 1) {
      calls.push("broadcast-ambiguous");
      throw new Error("RPC timed out after transaction acceptance");
    }
    return originalBroadcast(rawTransaction);
  };
  gateway.waitForReceipt = async (hash) => {
    receiptAttempts += 1;
    if (receiptAttempts === 1) {
      calls.push("receipt");
      throw new Error("receipt unavailable");
    }
    return originalWait(hash);
  };

  let evaluations = 0;
  const firstWriter = new EvmDecisionRegistryWriter(
    evmConfig,
    gateway,
    new FileRegistryJournalStore(journalPath),
  );
  const firstService = new GenLayerDecisionService(
    { evaluate: async () => { evaluations += 1; return { decision: makeDecision("REQUIRES_REVIEW"), txId: "genlayer-tx" }; } },
    firstWriter,
    undefined,
    () => now,
  );
  await assert.rejects(firstService.evaluateAndRegister(request), /could not confirm registry transaction/);

  const restartedWriter = new EvmDecisionRegistryWriter(
    evmConfig,
    gateway,
    new FileRegistryJournalStore(journalPath),
  );
  const restartedService = new GenLayerDecisionService(
    { evaluate: async () => { evaluations += 1; throw new Error("must recover without reevaluation"); } },
    restartedWriter,
    undefined,
    () => now,
  );
  const recovered = await restartedService.evaluateAndRegister(request);
  assert.equal(recovered.decision.status, "REQUIRES_REVIEW");
  assert.equal(recovered.registryReceipt.transactionHash, hashes.prepared);
  assert.equal(evaluations, 1);
  assert.equal(broadcastAttempts, 2);
  assert.equal(receiptAttempts, 2);
  assert.deepEqual(calls, ["role", "prepare", "broadcast-ambiguous", "receipt", "broadcast", "receipt"]);

  const completedWriter = new EvmDecisionRegistryWriter(
    evmConfig,
    gateway,
    new FileRegistryJournalStore(journalPath),
  );
  const afterCompletion = await new GenLayerDecisionService(
    { evaluate: async () => { evaluations += 1; throw new Error("completed request must be recovered"); } },
    completedWriter,
    undefined,
    () => now,
  ).evaluateAndRegister(request);
  assert.equal(afterCompletion.registryReceipt.transactionHash, hashes.prepared);
  assert.equal(evaluations, 1);
});
