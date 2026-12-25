import { abi, decodeLocalnetTransaction } from "genlayer-js";
import { keccak256, stringToHex, type Address, type Hex } from "viem";
import hre from "hardhat";
import "@nomicfoundation/hardhat-ethers";
import {
  EVALUATOR_ADDRESS,
  EVIDENCE_REGISTRY_ADDRESS,
  GENLAYER_CHAIN_ID,
  GenLayerDecisionService,
  GenLayerRiskBridge,
  computeEvidenceHash,
  type GenLayerGateway,
  type LoanRequest,
  type RiskAssessment,
} from "./genlayer_bridge.js";
import { EvmDecisionRegistryWriter, type RegistryGateway } from "./evm_registry_writer.js";

const zeroHash = `0x${"00".repeat(32)}` as Hex;
const fixtureHash = `0x${"ab".repeat(32)}` as Hex;

export const fixtureFindings = {
  rationale: "Example: the Sepolia MockERC20 has no verified market price; borrowing is not authorized.",
  market: "No verified market price is configured for this testnet token.",
  liquidity: "The fixture reports independently simulated pool liquidity; no live RPC was contacted.",
  sources: ["fixture:publicnode", "fixture:1rpc"],
};

export async function createAssessmentFixture() {
  await hre.run("compile");
  const [admin, relayer] = await hre.ethers.getSigners();
  const accounts = hre.network.config.accounts;
  let privateKey: string | undefined;
  if (Array.isArray(accounts)) {
    const account = accounts[1];
    if (typeof account === "string") privateKey = account;
    else if (account && "privateKey" in account) privateKey = account.privateKey;
  } else if (typeof accounts === "object" && "mnemonic" in accounts) {
    privateKey = hre.ethers.HDNodeWallet.fromPhrase(accounts.mnemonic, accounts.passphrase,
      `${accounts.path}/${accounts.initialIndex + 1}`).privateKey;
  }
  if (!privateKey) throw new Error("the assessment fixture requires Hardhat's local disposable accounts");
  const signingWallet = new hre.ethers.Wallet(privateKey, hre.ethers.provider);
  const token = await (await hre.ethers.getContractFactory("MockERC20")).deploy();
  const registry = await (await hre.ethers.getContractFactory("DecisionRegistry")).deploy(admin.address);
  const pool = await (await hre.ethers.getContractFactory("NexusLendingPool")).deploy(token.target, registry.target, 7_500, admin.address);
  await registry.grantRole(await registry.RELAYER_ROLE(), relayer.address);
  const addresses = {
    token: await token.getAddress() as Address,
    registry: await registry.getAddress() as Address,
    pool: await pool.getAddress() as Address,
    relayer: relayer.address as Address,
  };

  let currentRequest: LoanRequest | undefined;
  let currentTx: Hex | undefined;
  const gateway: GenLayerGateway = {
    getChainId: async () => GENLAYER_CHAIN_ID,
    getContractSchema: async (address) => {
      if (address !== EVALUATOR_ADDRESS) throw new Error("unexpected fixture evaluator");
      return { methods: { evaluate: {} } } as never;
    },
    estimateTransactionFeesForWrite: async () => ({ distribution: {} as never, feeValue: 0n }) as never,
    writeContract: async (write) => {
      if (write.address !== EVALUATOR_ADDRESS || write.functionName !== "evaluate") throw new Error("unexpected fixture write");
      currentRequest = write.args?.[0] as unknown as LoanRequest;
      currentTx = keccak256(stringToHex(`assessment-fixture:${currentRequest.request_id}`));
      return currentTx;
    },
    waitForFinalization: async ({ hash, fullTransaction }) => {
      if (!currentRequest || hash !== currentTx || !fullTransaction) throw new Error("unexpected fixture finalization");
      const request = currentRequest;
      const now = BigInt(Math.floor(Date.now() / 1_000));
      const assessment: RiskAssessment = {
        riskClassification: "INSUFFICIENT_EVIDENCE",
        assessmentRationale: fixtureFindings.rationale,
        marketRiskFindings: fixtureFindings.market,
        liquidityRiskFindings: fixtureFindings.liquidity,
        marketEvidenceStatus: "UNAVAILABLE",
        assessedCollateralValue: 0n,
        verifiedCollateralAmount: request.collateral_value,
        borrowerClaimedCollateralValue: request.collateral_value,
        borrowerClaimedLiquidity: request.liquidity,
        verifiedLiquidity: request.liquidity,
        evidenceHash: zeroHash,
        evidenceBlockHash: fixtureHash,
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
        evidencePoolCodeHash: fixtureHash,
        evidenceTokenCodeHash: fixtureHash,
        evidenceSources: fixtureFindings.sources,
        evidenceFresh: true,
      };
      assessment.evidenceHash = computeEvidenceHash(assessment);
      const fields = {
        borrower: request.borrower,
        asset: request.asset,
        lendingPool: request.pool,
        requestId: request.request_id as Hex,
        decisionId: zeroHash,
        policyVersion: request.policy_version,
        maxAmount: 0n,
        maxLtvBps: 5_000n,
        expiresAt: request.expires_at,
        payloadHash: zeroHash,
        status: 3,
      };
      const decisionId = await registry.deriveDecisionId(fields) as Hex;
      const payloadHash = await registry.computePayloadHash({ ...fields, decisionId }) as Hex;
      // The deployed evaluator returns a flat JSON string; Studio wraps that string in GenVM calldata.
      const flat = {
        ...assessment, decisionId, requestId: request.request_id, status: "REQUIRES_REVIEW",
        reason: assessment.assessmentRationale, borrower: request.borrower, asset: request.asset,
        pool: request.pool, policyVersion: request.policy_version, maxAmount: 0n,
        maxLtvBps: 5_000n, expiresAt: request.expires_at, payloadHash,
      };
      const json = JSON.stringify(flat, (_key, value) => typeof value === "bigint" ? value.toString() : value);
      const encoded = Buffer.concat([Buffer.from([0]), Buffer.from(abi.calldata.encode(json))]).toString("base64");
      return decodeLocalnetTransaction({
        status: 7,
        statusName: "FINALIZED",
        result: 1,
        txExecutionResult: 1,
        txExecutionResultName: "FINISHED_WITH_RETURN",
        data: {},
        consensus_data: { final: true, leader_receipt: [{ execution_result: "SUCCESS", result: encoded }] },
      } as never);
    },
  };

  const evmGateway: RegistryGateway = {
    getChainId: async () => Number(await hre.ethers.provider.send("eth_chainId", [])),
    hasRelayerRole: async (_address, account) => registry.hasRole(await registry.RELAYER_ROLE(), account),
    prepareRecord: async (_address, record) => {
      const data = registry.interface.encodeFunctionData("record", [record]);
      const nonce = await hre.ethers.provider.getTransactionCount(relayer.address, "pending");
      const rawTransaction = await signingWallet.signTransaction({
        to: addresses.registry, data, value: 0n, type: 0, chainId: 31337,
        nonce, gasLimit: 500_000n, gasPrice: 1_000_000_000n,
      }) as Hex;
      return { rawTransaction, transactionHash: keccak256(rawTransaction) };
    },
    broadcastTransaction: async (rawTransaction) => hre.ethers.provider.send("eth_sendRawTransaction", [rawTransaction]) as Promise<Hex>,
    waitForReceipt: async (hash) => {
      const receipt = await hre.ethers.provider.getTransactionReceipt(hash);
      if (!receipt) throw new Error("local registry receipt is missing");
      return { status: receipt.status === 1 ? "success" : "reverted", blockNumber: BigInt(receipt.blockNumber) };
    },
  };
  const writer = new EvmDecisionRegistryWriter({
    rpcUrl: "http://127.0.0.1:8545", chainId: 31337,
    registryAddress: addresses.registry, poolAddress: addresses.pool, assetAddress: addresses.token, relayerAddress: addresses.relayer,
  }, evmGateway);
  const bridge = new GenLayerRiskBridge({ endpoint: "https://studio.genlayer.com/api", client: gateway });
  const service = new GenLayerDecisionService(bridge, writer, { pool: addresses.pool, asset: addresses.token });
  return { addresses, registry, service };
}
