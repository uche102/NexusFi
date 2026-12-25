import assert from "node:assert/strict";
import test from "node:test";
import { liveAssessmentEnvironment, resolveAssessmentDemoMode } from "../../scripts/assessment-demo.js";
import { EVIDENCE_ASSET_ADDRESS, EVIDENCE_POOL_ADDRESS, EVIDENCE_REGISTRY_ADDRESS } from "./genlayer_bridge.js";

const relayer = "0x1111111111111111111111111111111111111111";
const borrower = "0x2222222222222222222222222222222222222222";
const environment = {
  GENLAYER_NETWORK: "studionet",
  GENLAYER_RPC_URL: "https://studio.genlayer.com/api",
  GENLAYER_ACCOUNT_PRIVATE_KEY: "configured",
  EVM_CHAIN_ID: "11155111",
  EVM_RPC_URL: "https://ethereum-sepolia-rpc.publicnode.com",
  RELAYER_PRIVATE_KEY: "configured",
  RELAYER_ADDRESS: relayer,
  DECISION_REGISTRY_ADDRESS: EVIDENCE_REGISTRY_ADDRESS,
  NEXUS_LENDING_POOL_ADDRESS: EVIDENCE_POOL_ADDRESS,
  NEXUS_TOKEN_ADDRESS: EVIDENCE_ASSET_ADDRESS,
  RELAYER_STATE_PATH: ".data/relayer-state.json",
};

test("assessment demo defaults to live and only accepts explicit fixture mode", () => {
  const previous = process.env.ASSESSMENT_DEMO_MODE;
  try {
    delete process.env.ASSESSMENT_DEMO_MODE;
    assert.equal(resolveAssessmentDemoMode(), "live");
    process.env.ASSESSMENT_DEMO_MODE = "fixture";
    assert.equal(resolveAssessmentDemoMode(), "fixture");
    assert.equal(resolveAssessmentDemoMode("live"), "live");
    assert.equal(resolveAssessmentDemoMode("fixture"), "fixture");
    assert.throws(() => resolveAssessmentDemoMode("simulation"), /must be live or fixture/);
  } finally {
    if (previous === undefined) delete process.env.ASSESSMENT_DEMO_MODE;
    else process.env.ASSESSMENT_DEMO_MODE = previous;
  }
});

test("live assessment refuses missing server configuration without a fixture fallback", () => {
  assert.throws(() => liveAssessmentEnvironment({}), /Live Studionet demo is not configured.*GENLAYER_ACCOUNT_PRIVATE_KEY.*RELAYER_PRIVATE_KEY/);
  assert.throws(() => liveAssessmentEnvironment({ ...environment, GENLAYER_NETWORK: "localnet" }), /GENLAYER_NETWORK=studionet/);
  assert.throws(() => liveAssessmentEnvironment({ ...environment, EVM_CHAIN_ID: "31337" }), /EVM_CHAIN_ID=11155111/);
});

test("live assessment requires the evaluator's pinned Sepolia addresses", () => {
  assert.throws(() => liveAssessmentEnvironment({ ...environment, NEXUS_LENDING_POOL_ADDRESS: borrower }), /pinned Sepolia pool/);
  assert.throws(() => liveAssessmentEnvironment({ ...environment, NEXUS_TOKEN_ADDRESS: borrower }), /pinned Sepolia token/);
  assert.throws(() => liveAssessmentEnvironment({ ...environment, DECISION_REGISTRY_ADDRESS: borrower }), /pinned Sepolia registry/);
  assert.throws(() => liveAssessmentEnvironment({ ...environment, RELAYER_ADDRESS: "0x0000000000000000000000000000000000000000" }), /RELAYER_ADDRESS must be a nonzero/);
});

test("live assessment defaults to the relayer borrower and supports an explicit borrower", () => {
  assert.deepEqual(liveAssessmentEnvironment(environment), {
    addresses: { pool: EVIDENCE_POOL_ADDRESS, asset: EVIDENCE_ASSET_ADDRESS, registry: EVIDENCE_REGISTRY_ADDRESS },
    borrower: relayer,
  });
  assert.equal(liveAssessmentEnvironment({ ...environment, ASSESSMENT_BORROWER: borrower }).borrower, borrower);
  assert.throws(() => liveAssessmentEnvironment({ ...environment, ASSESSMENT_BORROWER: "invalid" }), /ASSESSMENT_BORROWER must be a nonzero/);
});
