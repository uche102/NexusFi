import assert from "node:assert/strict";
import test from "node:test";
import puppeteer, { type Browser } from "puppeteer-core";
import { createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import type { TransactionHash } from "genlayer-js/types";
import { createPublicClient, http, parseAbi, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { startAssessmentDemo } from "../../scripts/assessment-demo.js";
import { EVALUATOR_ADDRESS } from "./genlayer_bridge.js";
import { browserOptions, text } from "./browser_helpers.js";

const registryAbi = parseAbi([
  "function decisions(bytes32) view returns (address borrower,address asset,address lendingPool,bytes32 requestId,bytes32 decisionId,uint256 policyVersion,uint256 maxAmount,uint256 maxLtvBps,uint256 expiresAt,bytes32 payloadHash,uint8 status)",
  "function decisionIdUsed(bytes32) view returns (bool)",
]);

test("real Studionet assessment reaches the browser and is recorded on Sepolia", { timeout: 900_000 }, async (t) => {
  const demo = await startAssessmentDemo({ mode: "live", frontendPort: 0, apiPort: 0 });
  let browser: Browser | undefined;
  t.after(async () => { await browser?.close(); await demo.close(); });
  browser = await puppeteer.launch({ ...await browserOptions(), headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(750_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(demo.url, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="assessment-demo"] button');
  assert.equal(await text(page, '[data-testid="assessment-demo"] .pill'), "Real Studionet");
  const responsePromise = page.waitForResponse((response) => response.url().endsWith("/api/evaluate") && response.request().method() === "POST", { timeout: 750_000 });
  await page.click('[data-testid="assessment-demo"] button');
  const response = await responsePromise;
  const body = await response.json() as {
    error?: string;
    decision: { requestId: Hex; decisionId: Hex; status: string; maxAmount: string; borrower: string; assessment: {
      riskClassification: string; assessmentRationale: string; marketRiskFindings: string; liquidityRiskFindings: string;
      verifiedCollateralAmount: string; verifiedLiquidity: string; evidenceSources: string[]; evidenceChainId: string;
      evidenceAsset: string; evidencePool: string; evidenceRegistry: string;
    } };
    genlayerTxId: TransactionHash; registryTransactionHash: Hex; registryBlockNumber: string;
  };
  assert.equal(response.status(), 200, body.error ?? `unexpected HTTP status ${response.status()}`);
  assert.match(body.genlayerTxId, /^0x[0-9a-f]{64}$/i);
  assert.match(body.registryTransactionHash, /^0x[0-9a-f]{64}$/i);
  assert.ok(["REJECTED", "REQUIRES_REVIEW"].includes(body.decision.status), "the mock collateral must not authorize borrowing");
  assert.equal(body.decision.maxAmount, "0");
  assert.equal(body.decision.borrower.toLowerCase(), demo.borrower.toLowerCase());
  const assessment = body.decision.assessment;
  assert.equal(assessment.evidenceChainId, "11155111");
  assert.equal(assessment.evidenceAsset.toLowerCase(), demo.addresses.asset.toLowerCase());
  assert.equal(assessment.evidencePool.toLowerCase(), demo.addresses.pool.toLowerCase());
  assert.equal(assessment.evidenceRegistry.toLowerCase(), demo.addresses.registry.toLowerCase());
  assert.ok(assessment.evidenceSources.length >= 2 && new Set(assessment.evidenceSources).size >= 2);
  assert.ok(assessment.evidenceSources.every((source) => !source.toLowerCase().startsWith("fixture:")));
  await page.waitForSelector('[data-testid="assessment-demo-result"]');
  assert.equal(await text(page, '[data-testid="demo-status"]'), body.decision.status);
  assert.equal(await text(page, '[data-testid="demo-genlayer-tx"]'), body.genlayerTxId);
  assert.equal(await text(page, '[data-testid="demo-registry-tx"]'), body.registryTransactionHash);
  assert.equal(await text(page, '[data-testid="demo-registry-block"]'), body.registryBlockNumber);
  assert.equal(await text(page, '[data-testid="assessment-risk"]'), assessment.riskClassification);
  assert.equal(await text(page, '[data-testid="assessment-rationale"]'), assessment.assessmentRationale);
  assert.equal(await text(page, '[data-testid="assessment-market-findings"]'), assessment.marketRiskFindings);
  assert.equal(await text(page, '[data-testid="assessment-liquidity-findings"]'), assessment.liquidityRiskFindings);
  assert.equal(await text(page, '[data-testid="assessment-collateral"]'), assessment.verifiedCollateralAmount);
  assert.equal(await text(page, '[data-testid="assessment-liquidity"]'), assessment.verifiedLiquidity);
  assert.equal(await text(page, '[data-testid="assessment-sources"]'), assessment.evidenceSources.join(", "));
  assert.deepEqual(errors, []);

  const genlayer = createClient({ chain: studionet, endpoint: process.env.GENLAYER_RPC_URL! });
  const transaction = await genlayer.getTransaction({ hash: body.genlayerTxId });
  assert.ok(transaction.statusName === "FINALIZED" || String(transaction.status) === "7" || transaction.status === "FINALIZED");
  if (transaction.to_address) assert.equal(transaction.to_address.toLowerCase(), EVALUATOR_ADDRESS.toLowerCase());
  if (transaction.recipient) assert.equal(transaction.recipient.toLowerCase(), EVALUATOR_ADDRESS.toLowerCase());

  const evm = createPublicClient({ chain: sepolia, transport: http(process.env.EVM_RPC_URL!) });
  assert.equal(await evm.getChainId(), 11155111);
  const receipt = await evm.getTransactionReceipt({ hash: body.registryTransactionHash });
  assert.equal(receipt.status, "success");
  assert.equal(receipt.blockNumber.toString(), body.registryBlockNumber);
  const stored = await evm.readContract({ address: demo.addresses.registry, abi: registryAbi, functionName: "decisions", args: [body.decision.requestId] });
  const [, , , , decisionId, , maxAmount, , , , status] = stored;
  assert.equal(decisionId.toLowerCase(), body.decision.decisionId.toLowerCase());
  assert.equal(status, body.decision.status === "REJECTED" ? 2 : 3);
  assert.equal(maxAmount, 0n);
  assert.equal(await evm.readContract({ address: demo.addresses.registry, abi: registryAbi, functionName: "decisionIdUsed", args: [body.decision.decisionId] }), true);
  t.diagnostic(`Studionet transaction: ${body.genlayerTxId}`);
  t.diagnostic(`Sepolia registry transaction: ${body.registryTransactionHash} (block ${body.registryBlockNumber})`);
});
