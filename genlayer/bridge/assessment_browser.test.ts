import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { brotliDecompressSync } from "node:zlib";
import chromium from "@sparticuz/chromium";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startAssessmentDemo } from "../../scripts/assessment-demo.js";
import { fixtureFindings } from "./assessment_fixture.js";

const requirePackage = createRequire(import.meta.url);

async function browserOptions() {
  if (process.env.CHROME_BIN) return { executablePath: process.env.CHROME_BIN, args: ["--no-sandbox", "--disable-dev-shm-usage"], env: process.env };
  if (process.platform !== "linux") throw new Error("Set CHROME_BIN to a local Chrome/Chromium executable outside Linux");
  const executablePath = await chromium.executablePath();
  const linked = spawnSync("ldd", [executablePath], { encoding: "utf8" });
  const lib = join(tmpdir(), "nexusfi-chromium-libs");
  const needsLibraries = linked.error || linked.stdout?.includes("not found");
  if (needsLibraries && !existsSync(join(lib, "lib", "libnss3.so"))) {
    mkdirSync(lib, { recursive: true });
    const bundle = join(dirname(requirePackage.resolve("@sparticuz/chromium/package.json")), "bin", "al2023.tar.br");
    const extracted = spawnSync("tar", ["-xf", "-", "-C", lib], { input: brotliDecompressSync(readFileSync(bundle)) });
    if (extracted.status !== 0) throw new Error(`could not extract bundled Chromium libraries: ${extracted.stderr?.toString()}`);
  }
  return {
    executablePath,
    args: chromium.args.filter((arg) => arg !== "--disable-web-security" && arg !== "--allow-running-insecure-content"),
    env: needsLibraries ? { ...process.env, LD_LIBRARY_PATH: [join(lib, "lib"), process.env.LD_LIBRARY_PATH].filter(Boolean).join(":") } : process.env,
  };
}

const text = async (page: Page, selector: string) => page.$eval(selector, (element) => element.textContent?.trim() ?? "");

test("a finalized assessment is registered on Hardhat and reaches the browser", { timeout: 120_000 }, async (t) => {
  const demo = await startAssessmentDemo({ frontendPort: 0, apiPort: 0 });
  let browser: Browser | undefined;
  t.after(async () => { await browser?.close(); await demo.close(); });
  browser = await puppeteer.launch({ ...await browserOptions(), headless: true });
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(demo.url, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="assessment-demo"] button');
  const responsePromise = page.waitForResponse((response) => response.url().endsWith("/api/evaluate") && response.request().method() === "POST");
  await page.click('[data-testid="assessment-demo"] button');
  const response = await responsePromise;
  assert.equal(response.status(), 200);
  const body = await response.json() as {
    decision: { requestId: string; decisionId: string; status: string; assessment: Record<string, unknown> };
    genlayerTxId: string; registryTransactionHash: string; registryBlockNumber: string;
  };
  assert.equal(body.decision.status, "REQUIRES_REVIEW");
  assert.equal(body.decision.assessment.riskClassification, "INSUFFICIENT_EVIDENCE");
  assert.equal(body.decision.assessment.assessmentRationale, fixtureFindings.rationale);
  assert.match(body.registryTransactionHash, /^0x[0-9a-f]{64}$/i);
  assert.match(body.genlayerTxId, /^0x[0-9a-f]{64}$/i);
  await page.waitForSelector('[data-testid="assessment-demo-result"]');
  assert.equal(await text(page, '[data-testid="demo-status"]'), "REQUIRES_REVIEW");
  assert.equal(await text(page, '[data-testid="demo-genlayer-tx"]'), body.genlayerTxId);
  assert.equal(await text(page, '[data-testid="demo-registry-tx"]'), body.registryTransactionHash);
  assert.equal(await text(page, '[data-testid="demo-registry-block"]'), body.registryBlockNumber);
  assert.equal(await text(page, '[data-testid="assessment-risk"]'), "INSUFFICIENT_EVIDENCE");
  assert.equal(await text(page, '[data-testid="assessment-market-status"]'), "unavailable");
  assert.equal(await text(page, '[data-testid="assessment-rationale"]'), fixtureFindings.rationale);
  assert.equal(await text(page, '[data-testid="assessment-market-findings"]'), fixtureFindings.market);
  assert.equal(await text(page, '[data-testid="assessment-liquidity-findings"]'), fixtureFindings.liquidity);
  assert.equal(await text(page, '[data-testid="assessment-collateral"]'), "1000");
  assert.equal(await text(page, '[data-testid="assessment-liquidity"]'), "500");
  assert.equal(await text(page, '[data-testid="assessment-sources"]'), fixtureFindings.sources.join(", "));
  const stored = await demo.registry.decisions(body.decision.requestId);
  assert.equal(stored.decisionId, body.decision.decisionId);
  assert.equal(stored.status, 3n);
  assert.equal(stored.maxAmount, 0n);
  assert.equal(await demo.registry.decisionIdUsed(body.decision.decisionId), true);
  assert.deepEqual(errors, []);
});
