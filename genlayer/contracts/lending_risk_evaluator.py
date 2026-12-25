#{ "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }

import json
import re
from datetime import datetime, timezone

from genlayer import *


_MASK = (1 << 64) - 1

_ROT = (
    (0, 36, 3, 41, 18),
    (1, 44, 10, 45, 2),
    (62, 6, 43, 15, 61),
    (28, 55, 25, 21, 56),
    (27, 20, 39, 8, 14),
)

_RC = (
    1,
    0x8082,
    0x800000000000808A,
    0x8000000080008000,
    0x808B,
    0x80000001,
    0x8000000080008081,
    0x8000000000008009,
    0x8A,
    0x88,
    0x80008009,
    0x8000000A,
    0x8000808B,
    0x800000000000008B,
    0x8000000000008089,
    0x8000000000008003,
    0x8000000000008002,
    0x8000000000000080,
    0x800A,
    0x800000008000000A,
    0x8000000080008081,
    0x8000000000008080,
    0x80000001,
    0x8000000080008008,
)

_SEPOLIA_CHAIN_ID = 11155111
_POOL = "0x6b60a2639ff260ebcefb0b708685c73589e89456"
_REGISTRY = "0x6a6c95c558ad0f79ef2d4b7832a2d90a4dc739da"
_ASSET = "0x1d39fd383419cd6fa2713137945329b6e6e1f236"
_RPCS = (
    ("ethereum-sepolia-rpc.publicnode.com", "https://ethereum-sepolia-rpc.publicnode.com"),
    ("1rpc.io", "https://1rpc.io/sepolia"),
)
_EXPECTED_POOL_CODE_HASH = "0x943fe214976109d46cd265e3d68fc2c8657cbdc4fe11823bfce32ea753ad5fec"
_EXPECTED_TOKEN_CODE_HASH = "0x0821852b289e380f83c2b88336c6bcf695f01875cb27269bda9ff85efd27fc42"
_MAX_EVIDENCE_AGE = 1800
_POLICY_VERSION = 2
_MAX_POLICY_LTV_BPS = 5000


def _rol(value, shift):
    if shift == 0:
        return value
    return ((value << shift) | (value >> (64 - shift))) & _MASK


def _keccak_f(state):
    for rc in _RC:
        c = [
            state[x]
            ^ state[x + 5]
            ^ state[x + 10]
            ^ state[x + 15]
            ^ state[x + 20]
            for x in range(5)
        ]

        d = [
            c[(x - 1) % 5] ^ _rol(c[(x + 1) % 5], 1)
            for x in range(5)
        ]

        for x in range(5):
            for y in range(5):
                state[x + 5 * y] ^= d[x]

        b = [0] * 25

        for x in range(5):
            for y in range(5):
                b[y + 5 * ((2 * x + 3 * y) % 5)] = _rol(
                    state[x + 5 * y],
                    _ROT[x][y],
                )

        for x in range(5):
            for y in range(5):
                state[x + 5 * y] = (
                    b[x + 5 * y]
                    ^ (
                        (~b[(x + 1) % 5 + 5 * y])
                        & b[(x + 2) % 5 + 5 * y]
                    )
                )

        state[0] ^= rc


def _keccak256(data):
    rate = 136
    padded = bytearray(data)

    padded.append(1)
    padded.extend(
        b"\0" * ((rate - len(padded) % rate - 1) % rate)
    )
    padded.append(128)

    state = [0] * 25

    for offset in range(0, len(padded), rate):
        block = padded[offset:offset + rate]

        for i in range(rate // 8):
            state[i] ^= int.from_bytes(
                block[i * 8:i * 8 + 8],
                "little",
            )

        _keccak_f(state)

    return b"".join(
        value.to_bytes(8, "little")
        for value in state
    )[:32]


def _bytes32(value):
    if (
        isinstance(value, str)
        and re.fullmatch(r"0x[0-9a-fA-F]{64}", value)
    ):
        return bytes.fromhex(value[2:])

    return None


def _address(value):
    if (
        isinstance(value, str)
        and re.fullmatch(r"0x[0-9a-fA-F]{40}", value)
    ):
        return b"\0" * 12 + bytes.fromhex(value[2:])

    return None


def _uint(value):
    if (
        isinstance(value, int)
        and not isinstance(value, bool)
        and 0 <= value < (1 << 256)
    ):
        return value.to_bytes(32, "big")

    return None


def _request_uint(request, name):
    value = request.get(name) if isinstance(request, dict) else None
    if isinstance(value, bool):
        return 0
    if isinstance(value, int):
        return value if 0 <= value < (1 << 256) else 0
    if isinstance(value, str) and value.isdecimal():
        parsed = int(value)
        return parsed if parsed < (1 << 256) else 0
    return 0


def _authorization_hash(
    request_id,
    decision_id,
    borrower,
    asset,
    pool,
    policy_version,
    amount,
    max_ltv_bps,
    expires_at,
    status,
    include_decision,
):
    values = [_bytes32(request_id)]

    if include_decision:
        values.append(_bytes32(decision_id))

    values.extend([
        _address(borrower),
        _address(asset),
        _address(pool),
        _uint(policy_version),
        _uint(amount),
        _uint(max_ltv_bps),
        _uint(expires_at),
        _uint(status),
    ])

    if all(value is not None for value in values):
        return "0x" + _keccak256(b"".join(values)).hex()

    return None


class LendingRiskEvaluator(gl.Contract):
    """Assess independently fetched Sepolia evidence; unsupported claims fail closed."""

    def __init__(self):
        pass

    @gl.public.write
    def evaluate(self, request: dict) -> str:
        if not isinstance(request, dict):
            request = {}

        def text_field(name):
            value = request.get(name)
            return value if isinstance(value, str) else ""

        def integer_field(name):
            value = request.get(name)
            if isinstance(value, bool):
                return None
            if isinstance(value, int):
                return value if 0 <= value < (1 << 256) else None
            if isinstance(value, str) and value.isdecimal():
                value = int(value)
                return value if value < (1 << 256) else None
            return None

        request_id = text_field("request_id")
        borrower = text_field("borrower")
        asset = text_field("asset")
        pool = text_field("pool")
        requested_amount = integer_field("requested_amount")
        policy_version = integer_field("policy_version")
        expires_at = integer_field("expires_at")
        now = int(datetime.now(timezone.utc).timestamp())
        valid_request = (
            _bytes32(request_id)
            and _address(borrower)
            and _address(asset)
            and _address(pool)
            and requested_amount is not None
            and requested_amount > 0
            and policy_version is not None
            and policy_version == _POLICY_VERSION
            and expires_at is not None
            and expires_at > now
            and asset.lower() == _ASSET
            and pool.lower() == _POOL
        )

        def leader_fn():
            return self._assess(request, valid_request, now)

        def validator_fn(leader_result):
            if not isinstance(leader_result, gl.vm.Return):
                return False
            independent = self._assess(request, valid_request, now)
            leader = leader_result.calldata
            return (
                isinstance(leader, dict)
                and leader.get("status") == independent.get("status")
                and leader.get("riskClassification") == independent.get("riskClassification")
                and leader.get("maxAmount") == independent.get("maxAmount")
                and leader.get("evidenceHash") == independent.get("evidenceHash")
                and leader.get("evidenceBlockHash") == independent.get("evidenceBlockHash")
            )

        assessment = gl.vm.run_nondet_unsafe(leader_fn, validator_fn)
        status = assessment["status"]
        approved_amount = assessment["maxAmount"]
        # Keep the legacy flat fields for existing consumers, and expose the same
        # assessment under the nested key used by the bridge and browser.
        assessment["assessment"] = {
            key: value for key, value in assessment.items()
            if key not in ("status", "maxAmount")
        }
        policy = policy_version if policy_version is not None else 0
        ltv = _MAX_POLICY_LTV_BPS
        expiry = expires_at if expires_at is not None else 0
        numeric_status = 1 if status == "APPROVED" else 2 if status == "REJECTED" else 3
        decision_id = (
            _authorization_hash(
                request_id,
                None,
                borrower,
                asset,
                pool,
                policy,
                approved_amount,
                ltv,
                expiry,
                numeric_status,
                False,
            )
            or "0x" + "00" * 32
        )
        payload_hash = (
            _authorization_hash(
                request_id,
                decision_id,
                borrower,
                asset,
                pool,
                policy,
                approved_amount,
                ltv,
                expiry,
                numeric_status,
                True,
            )
            or "0x" + "00" * 32
        )
        assessment["decisionId"] = decision_id
        assessment["requestId"] = request_id
        assessment["status"] = status
        assessment["reason"] = assessment["assessmentRationale"]
        assessment["borrower"] = borrower
        assessment["asset"] = asset
        assessment["pool"] = pool
        assessment["policyVersion"] = policy
        assessment["maxAmount"] = approved_amount
        assessment["maxLtvBps"] = ltv
        assessment["expiresAt"] = expiry
        assessment["payloadHash"] = payload_hash
        return json.dumps(
            assessment,
            sort_keys=True,
            separators=(",", ":"),
        )

    def _rpc_batch(self, endpoint, calls):
        response = gl.nondet.web.request(
            endpoint,
            method="POST",
            body=json.dumps(calls, separators=(",", ":")),
        )
        if response.status_code != 200:
            raise ValueError("RPC provider returned a non-success status")
        body = response.body
        if isinstance(body, bytes):
            body = body.decode("utf-8")
        parsed = json.loads(body) if isinstance(body, str) else body
        if not isinstance(parsed, list):
            raise ValueError("RPC batch response is malformed")
        results = {}
        for item in parsed:
            if not isinstance(item, dict) or "error" in item:
                raise ValueError("RPC batch contains an error")
            results[item.get("id")] = item.get("result")
        if len(results) != len(calls):
            raise ValueError("RPC batch is incomplete")
        return results

    def _read_independent_evidence(self, request, now):
        borrower = request.get("borrower", "")
        borrower_data = "0xa5fdc5de" + "0" * 24 + borrower[2:].lower() if _address(borrower) else ""
        heads = []
        for name, endpoint in _RPCS:
            results = self._rpc_batch(endpoint, [
                {"jsonrpc": "2.0", "id": 1, "method": "eth_chainId", "params": []},
                {"jsonrpc": "2.0", "id": 2, "method": "eth_getBlockByNumber", "params": ["finalized", False]},
            ])
            block = results.get(2)
            if results.get(1) != hex(_SEPOLIA_CHAIN_ID) or not isinstance(block, dict):
                raise ValueError("RPC provider returned the wrong chain or invalid finalized block")
            heads.append((name, endpoint, block))

        block_number = min(int(item[2]["number"], 16) for item in heads)
        block_tag = hex(block_number)
        calls = [
            ("block", "eth_getBlockByNumber", [block_tag, False], None),
            ("poolCode", "eth_getCode", [_POOL, block_tag], None),
            ("tokenCode", "eth_getCode", [_ASSET, block_tag], None),
            ("asset", "eth_call", [{"to": _POOL, "data": "0x38d52e0f"}, block_tag], None),
            ("registry", "eth_call", [{"to": _POOL, "data": "0x7b103999"}, block_tag], None),
            ("factor", "eth_call", [{"to": _POOL, "data": "0x7f5007ed"}, block_tag], None),
            ("paused", "eth_call", [{"to": _POOL, "data": "0x5c975abb"}, block_tag], None),
            ("totalSupplied", "eth_call", [{"to": _POOL, "data": "0x630fd0ac"}, block_tag], None),
            ("totalBorrowed", "eth_call", [{"to": _POOL, "data": "0x4c19386c"}, block_tag], None),
            ("collateral", "eth_call", [{"to": _POOL, "data": borrower_data}, block_tag], None),
            ("tokenSupply", "eth_call", [{"to": _ASSET, "data": "0x18160ddd"}, block_tag], None),
            ("poolBalance", "eth_call", [{"to": _ASSET, "data": "0x70a08231" + "0" * 24 + _POOL[2:]}, block_tag], None),
        ]
        snapshots = []
        for name, endpoint, _ in heads:
            batch = [
                {"jsonrpc": "2.0", "id": index + 1, "method": method, "params": params}
                for index, (_, method, params, _) in enumerate(calls)
            ]
            results = self._rpc_batch(endpoint, batch)
            snapshot = {key: results[index + 1] for index, (key, _, _, _) in enumerate(calls)}
            snapshots.append(snapshot)

        first = snapshots[0]
        if any(snapshot != first for snapshot in snapshots[1:]):
            raise ValueError("Independent RPC sources returned contradictory finalized evidence")
        block = first["block"]
        if not isinstance(block, dict):
            raise ValueError("Finalized block evidence is malformed")
        timestamp = int(block["timestamp"], 16)
        age = now - timestamp
        pool_code_hash = "0x" + _keccak256(bytes.fromhex(first["poolCode"][2:])).hex()
        token_code_hash = "0x" + _keccak256(bytes.fromhex(first["tokenCode"][2:])).hex()
        values = {
            "chainId": _SEPOLIA_CHAIN_ID,
            "blockNumber": block_number,
            "blockTimestamp": timestamp,
            "blockHash": block["hash"].lower(),
            "poolCodeHash": pool_code_hash,
            "tokenCodeHash": token_code_hash,
            "asset": "0x" + first["asset"][-40:].lower(),
            "registry": "0x" + first["registry"][-40:].lower(),
            "collateralFactorBps": int(first["factor"], 16),
            "paused": int(first["paused"], 16) != 0,
            "totalSupplied": int(first["totalSupplied"], 16),
            "totalBorrowed": int(first["totalBorrowed"], 16),
            "borrowerCollateral": int(first["collateral"], 16),
            "tokenSupply": int(first["tokenSupply"], 16),
            "poolBalance": int(first["poolBalance"], 16),
            "sources": [item[0] for item in heads],
            "marketEvidenceStatus": "UNAVAILABLE",
            "marketEvidenceReason": "No verified market-price source is configured for the Sepolia MockERC20.",
            "fresh": 0 <= age <= _MAX_EVIDENCE_AGE,
        }
        pool_liquidity = max(values["totalSupplied"] - values["totalBorrowed"], 0)
        values["verifiedLiquidity"] = min(pool_liquidity, values["poolBalance"])
        if (
            values["asset"] != _ASSET
            or values["registry"] != _REGISTRY
            or values["collateralFactorBps"] != 7500
            or pool_code_hash != _EXPECTED_POOL_CODE_HASH
            or token_code_hash != _EXPECTED_TOKEN_CODE_HASH
        ):
            raise ValueError("On-chain contract wiring or runtime code does not match the pinned deployment")
        return values

    def _assess(self, request, valid_request, now):
        try:
            evidence = self._read_independent_evidence(request, now)
        except (
            gl.vm.UserError,
            AttributeError,
            KeyError,
            TypeError,
            UnicodeDecodeError,
            ValueError,
        ):
            return {
                "status": "REQUIRES_REVIEW",
                "riskClassification": "INSUFFICIENT_EVIDENCE",
                "maxAmount": 0,
                "evidenceHash": "0x" + "00" * 32,
                "evidenceBlockHash": "0x" + "00" * 32,
                "evidenceChainId": 0,
                "evidenceAsset": _ASSET,
                "evidencePool": _POOL,
                "evidenceRegistry": _REGISTRY,
                "evidenceBlockNumber": 0,
                "evidenceBlockTimestamp": 0,
                "evidenceObservedAt": now,
                "evidenceSources": [item[0] for item in _RPCS],
                "evidenceFresh": False,
                "evidenceTotalSupplied": 0,
                "evidenceTotalBorrowed": 0,
                "evidenceTokenSupply": 0,
                "evidenceCollateralFactorBps": 0,
                "evidencePoolPaused": False,
                "evidencePoolCodeHash": "0x" + "00" * 32,
                "evidenceTokenCodeHash": "0x" + "00" * 32,
                "borrowerClaimedCollateralValue": _request_uint(request, "collateral_value"),
                "borrowerClaimedLiquidity": _request_uint(request, "liquidity"),
                "marketEvidenceStatus": "UNAVAILABLE",
                "assessedCollateralValue": 0,
                "verifiedCollateralAmount": 0,
                "verifiedLiquidity": 0,
                "marketRiskFindings": "No verified market price is configured for this Sepolia MockERC20.",
                "liquidityRiskFindings": "Independent on-chain evidence could not be verified.",
                "assessmentRationale": "Insufficient or contradictory independent evidence; authorization denied.",
            }

        observed = {
            "asset": evidence["asset"],
            "pool": _POOL,
            "registry": evidence["registry"],
            "blockNumber": evidence["blockNumber"],
            "blockTimestamp": evidence["blockTimestamp"],
            "borrowerCollateral": evidence["borrowerCollateral"],
            "totalSupplied": evidence["totalSupplied"],
            "totalBorrowed": evidence["totalBorrowed"],
            "verifiedLiquidity": evidence["verifiedLiquidity"],
            "tokenSupply": evidence["tokenSupply"],
            "collateralFactorBps": evidence["collateralFactorBps"],
            "paused": evidence["paused"],
            "poolCodeHash": evidence["poolCodeHash"],
            "tokenCodeHash": evidence["tokenCodeHash"],
            "fresh": evidence["fresh"],
        }
        prompt = (
            "Independently assess lending risk using only this verified Sepolia on-chain evidence. "
            "Do not infer a market price or credit history. The token is a testnet MockERC20 and no "
            "verified market-price source is configured. Classify overall protocol/liquidity risk as "
            "LOW, MEDIUM, HIGH, or INSUFFICIENT_EVIDENCE. Treat stale evidence, a paused pool, "
            "high utilization, absent collateral, or inadequate liquidity as material risk. "
            "Return JSON only with risk_classification, market_findings, liquidity_findings, rationale. "
            "Keep each finding and rationale under 240 characters. Evidence: "
            + json.dumps(observed, sort_keys=True, separators=(",", ":"))
        )
        raw_assessment = gl.nondet.exec_prompt(prompt)
        if not isinstance(raw_assessment, str):
            raise ValueError("Risk assessment response is not text")
        risk = json.loads(raw_assessment)
        if not isinstance(risk, dict):
            raise ValueError("Risk assessment response is not an object")
        classification = risk.get("risk_classification")
        if classification not in ("LOW", "MEDIUM", "HIGH", "INSUFFICIENT_EVIDENCE"):
            classification = "INSUFFICIENT_EVIDENCE"
        rationale = risk.get("rationale")
        if not isinstance(rationale, str) or not rationale.strip():
            rationale = "Independent assessment did not provide a usable rationale."
        requested_amount = request.get("requested_amount")
        if isinstance(requested_amount, str) and requested_amount.isdecimal():
            requested_amount = int(requested_amount)
        if not isinstance(requested_amount, int) or isinstance(requested_amount, bool):
            requested_amount = 0
        status = "REQUIRES_REVIEW"
        if not valid_request or not evidence["fresh"]:
            status = "REQUIRES_REVIEW" if valid_request else "REJECTED"
        elif (
            evidence["paused"]
            or evidence["borrowerCollateral"] == 0
            or evidence["verifiedLiquidity"] < requested_amount
            or requested_amount * 10000
            > evidence["borrowerCollateral"] * _MAX_POLICY_LTV_BPS
            or classification == "HIGH"
        ):
            status = "REJECTED"
        max_amount = 0
        hash_values = [
            _uint(evidence["chainId"]),
            _uint(evidence["blockNumber"]),
            _uint(evidence["blockTimestamp"]),
            _address(evidence["asset"]),
            _address(_POOL),
            _address(evidence["registry"]),
            _uint(evidence["borrowerCollateral"]),
            _uint(evidence["totalSupplied"]),
            _uint(evidence["totalBorrowed"]),
            _uint(evidence["verifiedLiquidity"]),
            _uint(evidence["tokenSupply"]),
            _uint(evidence["collateralFactorBps"]),
            _uint(1 if evidence["paused"] else 0),
            _bytes32(evidence["blockHash"]),
            _bytes32(evidence["poolCodeHash"]),
            _bytes32(evidence["tokenCodeHash"]),
        ]
        evidence_hash = (
            "0x" + _keccak256(b"".join(hash_values)).hex()
            if all(value is not None for value in hash_values)
            else "0x" + "00" * 32
        )
        return {
            "status": status,
            "riskClassification": classification,
            "maxAmount": max_amount,
            "evidenceHash": evidence_hash,
            "evidenceBlockHash": evidence["blockHash"],
            "evidenceChainId": evidence["chainId"],
            "evidenceAsset": evidence["asset"],
            "evidencePool": _POOL,
            "evidenceRegistry": evidence["registry"],
            "evidenceBlockNumber": evidence["blockNumber"],
            "evidenceBlockTimestamp": evidence["blockTimestamp"],
            "evidenceObservedAt": now,
            "evidenceSources": evidence["sources"],
            "evidenceFresh": evidence["fresh"],
            "evidenceTotalSupplied": evidence["totalSupplied"],
            "evidenceTotalBorrowed": evidence["totalBorrowed"],
            "evidenceTokenSupply": evidence["tokenSupply"],
            "evidenceCollateralFactorBps": evidence["collateralFactorBps"],
            "evidencePoolPaused": evidence["paused"],
            "evidencePoolCodeHash": evidence["poolCodeHash"],
            "evidenceTokenCodeHash": evidence["tokenCodeHash"],
            "borrowerClaimedCollateralValue": _request_uint(request, "collateral_value"),
            "borrowerClaimedLiquidity": _request_uint(request, "liquidity"),
            "marketEvidenceStatus": evidence["marketEvidenceStatus"],
            "assessedCollateralValue": 0,
            "verifiedCollateralAmount": evidence["borrowerCollateral"],
            "verifiedLiquidity": evidence["verifiedLiquidity"],
            "marketRiskFindings": evidence["marketEvidenceReason"],
            "liquidityRiskFindings": (
                risk.get("liquidity_findings", "No liquidity assessment was returned.")
                if isinstance(risk.get("liquidity_findings"), str)
                else "No liquidity assessment was returned."
            )[:240],
            "assessmentRationale": (
                rationale[:240]
                + " Market price is unverified; this decision cannot authorize borrowing."
            )[:480],
        }
