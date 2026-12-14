#{ "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }

import json
import re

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
    """GenLayer returns a structured, bounded authorization; it never moves EVM funds."""

    def __init__(self):
        pass

    @gl.public.write
    def evaluate(self, request: dict) -> str:

        # Normalize malformed input into a dictionary.
        if not isinstance(request, dict):
            request = {}

        def text_field(name):
            value = request.get(name)
            return value if isinstance(value, str) else ""

        # Accept both Python integers and decimal strings from Studio.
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

        # Extract request fields.
        request_id = text_field("request_id")
        borrower = text_field("borrower")
        asset = text_field("asset")
        pool = text_field("pool")

        collateral_value = integer_field("collateral_value")
        requested_amount = integer_field("requested_amount")
        liquidity = integer_field("liquidity")
        policy_version = integer_field("policy_version")
        max_ltv_bps = integer_field("max_ltv_bps")
        expires_at = integer_field("expires_at")

        # Default policy outcome.
        status = "APPROVED"
        reason = "policy_checks_passed"

        # Validate request structure and identifiers.
        if (
            not _bytes32(request_id)
            or not _address(borrower)
            or not _address(asset)
            or not _address(pool)
            or any(
                value is None
                for value in (
                    collateral_value,
                    requested_amount,
                    liquidity,
                    policy_version,
                    max_ltv_bps,
                    expires_at,
                )
            )
        ):
            status = "REJECTED"
            reason = "malformed_request"

        elif requested_amount <= 0 or collateral_value <= 0:
            status = "REJECTED"
            reason = "invalid_amount_or_collateral"

        elif requested_amount > liquidity:
            status = "REJECTED"
            reason = "insufficient_liquidity"

        elif (
            max_ltv_bps <= 0
            or max_ltv_bps > 10000
            or requested_amount * 10000
            > collateral_value * max_ltv_bps
        ):
            status = "REJECTED"
            reason = "ltv_exceeded"

        elif expires_at <= 0 or policy_version <= 0:
            status = "REJECTED"
            reason = "invalid_policy_metadata"

        # Only approved requests receive a nonzero amount.
        approved_amount = (
            requested_amount if status == "APPROVED" else 0
        )

        policy = policy_version if policy_version is not None else 0
        ltv = max_ltv_bps if max_ltv_bps is not None else 0
        expiry = expires_at if expires_at is not None else 0

        # Numeric status must match the Solidity registry convention.
        numeric_status = (
            1 if status == "APPROVED"
            else 2 if status == "REJECTED"
            else 3
        )

        # Generate deterministic decision ID.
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

        # Generate authorization payload hash.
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

        # Return structured decision.
        return json.dumps(
            {
                "decisionId": decision_id,
                "requestId": request_id,
                "status": status,
                "reason": reason,
                "borrower": borrower,
                "asset": asset,
                "pool": pool,
                "policyVersion": policy,
                "maxAmount": approved_amount,
                "maxLtvBps": ltv,
                "expiresAt": expiry,
                "payloadHash": payload_hash,
            },
            sort_keys=True,
            separators=(",", ":"),
        )
