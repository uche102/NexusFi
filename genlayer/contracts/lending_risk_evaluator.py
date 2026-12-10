import json
from dataclasses import dataclass
from genlayer import *

@dataclass
class RiskRequest:
    request_id: str
    borrower: str
    asset: str
    pool: str
    collateral_value: int
    requested_amount: int
    liquidity: int
    policy_version: int
    max_ltv_bps: int
    expires_at: int

class LendingRiskEvaluator(gl.Contract):
    """GenLayer returns a structured, bounded authorization; it never moves EVM funds."""
    @gl.public.write
    def evaluate(self, request: RiskRequest) -> str:
        status = "APPROVED"
        reason = "policy_checks_passed"
        if request.requested_amount <= 0 or request.collateral_value <= 0:
            status, reason = "REJECTED", "invalid_amount_or_collateral"
        elif request.requested_amount > request.liquidity:
            status, reason = "REJECTED", "insufficient_liquidity"
        elif request.requested_amount * 10000 > request.collateral_value * request.max_ltv_bps:
            status, reason = "REJECTED", "ltv_exceeded"
        elif request.expires_at <= 0 or request.policy_version <= 0:
            status, reason = "REJECTED", "invalid_policy_metadata"
        return json.dumps({"decisionId": request.request_id + ":decision", "requestId": request.request_id, "status": status, "reason": reason, "borrower": request.borrower, "asset": request.asset, "pool": request.pool, "policyVersion": request.policy_version, "maxAmount": request.requested_amount if status == "APPROVED" else 0, "maxLtvBps": request.max_ltv_bps, "expiresAt": request.expires_at, "payloadHash": ""})
