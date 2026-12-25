import importlib.util
import json
import sys
import types
import unittest
from datetime import datetime, timezone
from pathlib import Path


class UserError(Exception):
    pass


class Return:
    def __init__(self, calldata):
        self.calldata = calldata


class Contract:
    pass


def decorator(function):
    return function


gl = types.SimpleNamespace(
    Contract=Contract,
    public=types.SimpleNamespace(write=decorator),
    vm=types.SimpleNamespace(UserError=UserError, Return=Return, run_nondet_unsafe=lambda leader, validator: leader()),
    nondet=types.SimpleNamespace(exec_prompt=lambda prompt: json.dumps({
        "risk_classification": "LOW", "rationale": "Fixture assessment.",
        "liquidity_findings": "Fixture liquidity is sufficient.",
    })),
)
module = types.ModuleType("genlayer")
module.gl = gl
module.__all__ = ["gl"]
previous_module = sys.modules.get("genlayer")
sys.modules["genlayer"] = module
path = Path(__file__).resolve().parents[2] / "contracts" / "lending_risk_evaluator.py"
spec = importlib.util.spec_from_file_location("nexusfi_risk_evaluator", path)
evaluator_module = importlib.util.module_from_spec(spec)
try:
    spec.loader.exec_module(evaluator_module)
finally:
    if previous_module is None:
        del sys.modules["genlayer"]
    else:
        sys.modules["genlayer"] = previous_module


class AssessmentOutputTests(unittest.TestCase):
    def setUp(self):
        self.evaluator = evaluator_module.LendingRiskEvaluator()
        self.request = {
            "request_id": "0x" + "11" * 32,
            "borrower": "0x" + "22" * 20,
            "asset": evaluator_module._ASSET,
            "pool": evaluator_module._POOL,
            "collateral_value": 1000,
            "requested_amount": 100,
            "liquidity": 500,
            "policy_version": 2,
            "max_ltv_bps": 7500,
            "expires_at": int(datetime.now(timezone.utc).timestamp()) + 3600,
        }

    def assertNestedMatchesLegacy(self, output):
        self.assertIsInstance(output["assessment"], dict)
        for key, value in output["assessment"].items():
            self.assertEqual(output[key], value)
        self.assertNotIn("status", output["assessment"])
        self.assertNotIn("maxAmount", output["assessment"])
        self.assertEqual(output["status"], "REQUIRES_REVIEW")
        self.assertEqual(output["maxAmount"], 0)
        self.assertEqual(output["reason"], output["assessment"]["assessmentRationale"])

    def test_missing_evidence_still_includes_nested_and_legacy_assessment(self):
        def unavailable(request, now):
            raise ValueError("fixture evidence unavailable")

        self.evaluator._read_independent_evidence = unavailable
        output = json.loads(self.evaluator.evaluate(self.request))
        self.assertNestedMatchesLegacy(output)
        self.assertEqual(output["assessment"]["riskClassification"], "INSUFFICIENT_EVIDENCE")
        self.assertFalse(output["assessment"]["evidenceFresh"])

    def test_verified_fixture_evidence_preserves_all_assessment_fields(self):
        def evidence(request, now):
            return {
                "chainId": 11155111, "blockNumber": 23, "blockTimestamp": now - 20,
                "blockHash": "0x" + "ab" * 32, "poolCodeHash": "0x" + "cd" * 32,
                "tokenCodeHash": "0x" + "ef" * 32, "asset": evaluator_module._ASSET,
                "registry": evaluator_module._REGISTRY, "collateralFactorBps": 7500,
                "paused": False, "totalSupplied": 500, "totalBorrowed": 0,
                "borrowerCollateral": 1000, "tokenSupply": 1000, "verifiedLiquidity": 500,
                "sources": ["fixture:publicnode", "fixture:1rpc"],
                "marketEvidenceStatus": "UNAVAILABLE", "marketEvidenceReason": "Fixture market evidence unavailable.",
                "fresh": True,
            }

        self.evaluator._read_independent_evidence = evidence
        output = json.loads(self.evaluator.evaluate(self.request))
        self.assertNestedMatchesLegacy(output)
        self.assertEqual(output["assessment"]["riskClassification"], "LOW")
        self.assertEqual(output["assessment"]["verifiedLiquidity"], 500)
        self.assertEqual(output["assessment"]["evidenceSources"], ["fixture:publicnode", "fixture:1rpc"])
        self.assertNotEqual(output["assessment"]["evidenceHash"], "0x" + "00" * 32)


if __name__ == "__main__":
    unittest.main()
