import { createAccount, createClient } from "genlayer-js";
import { localnet } from "genlayer-js/chains";
export type DecisionStatus = "APPROVED" | "REJECTED" | "REQUIRES_REVIEW";
export type LoanRequest = { requestId: string; borrower: string; asset: string; pool: string; collateralValue: bigint; requestedAmount: bigint; liquidity: bigint; policyVersion: bigint; maxLtvBps: bigint; expiresAt: bigint };
export type StructuredDecision = LoanRequest & { decisionId: string; status: DecisionStatus; maxAmount: bigint; payloadHash: string };
/** Server-side adapter for the documented GenLayerJS write/finalization flow. */
export class GenLayerRiskBridge {
  private client: any; private seen = new Set<string>();
  constructor(private readonly evaluatorAddress: string, account = createAccount()) { this.client = createClient({ chain: localnet, account }); }
  async evaluate(request: LoanRequest): Promise<StructuredDecision> {
    if (this.seen.has(request.requestId)) throw new Error("request already submitted by this bridge");
    this.seen.add(request.requestId);
    const write = { address: this.evaluatorAddress, functionName: "evaluate", args: [request] };
    const estimate = await this.client.estimateTransactionFeesForWrite(write);
    const txId = await this.client.writeContract({ ...write, fees: { distribution: estimate.distribution, feeValue: estimate.feeValue } });
    const finalized = await this.client.waitForFinalization({ hash: txId });
    const result = JSON.parse(String(finalized?.result ?? finalized)); this.validate(result, request); return result;
  }
  async record(decision: StructuredDecision, evmWriter: (d: StructuredDecision) => Promise<unknown>) { this.validate(decision, decision); return evmWriter(decision); }
  private validate(d: any, request: LoanRequest) {
    for (const field of ["decisionId", "requestId", "borrower", "asset", "pool", "policyVersion", "maxAmount", "maxLtvBps", "expiresAt", "payloadHash", "status"]) if (d[field] === undefined) throw new Error(`missing decision field: ${field}`);
    if (d.requestId !== request.requestId || d.borrower.toLowerCase() !== request.borrower.toLowerCase() || d.asset.toLowerCase() !== request.asset.toLowerCase() || d.pool.toLowerCase() !== request.pool.toLowerCase()) throw new Error("decision scope mismatch");
  }
}
