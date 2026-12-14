import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";

export type AuthorizationFields = {
  requestId: Hex; decisionId: Hex; borrower: Address; asset: Address; lendingPool: Address;
  policyVersion: bigint; maxAmount: bigint; maxLtvBps: bigint; expiresAt: bigint; status: number;
};

const derivationTypes = [
  { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "address" },
  { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" },
] as const;
const payloadTypes = [
  { type: "bytes32" }, { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "address" },
  { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" },
] as const;

export function deriveDecisionId(fields: Omit<AuthorizationFields, "decisionId">): Hex {
  return keccak256(encodeAbiParameters(derivationTypes, [fields.requestId, fields.borrower, fields.asset, fields.lendingPool, fields.policyVersion, fields.maxAmount, fields.maxLtvBps, fields.expiresAt, fields.status]));
}
export function computePayloadHash(fields: AuthorizationFields): Hex {
  return keccak256(encodeAbiParameters(payloadTypes, [fields.requestId, fields.decisionId, fields.borrower, fields.asset, fields.lendingPool, fields.policyVersion, fields.maxAmount, fields.maxLtvBps, fields.expiresAt, fields.status]));
}
