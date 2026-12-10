# NexusFi architecture

## Trust boundaries

EVM contracts own balances, collateral, debt, liquidity, interest accounting, and execution. They never call an LLM and never trust a free-form answer. A decision registry accepts only a structured record containing request ID, decision ID, policy version, scope, limits, expiry, and digest. The lending pool independently checks health, liquidity, and limits.

GenLayer Intelligent Contracts interpret policy and evidence. Their outputs are advisory authorizations with a narrow scope; they cannot transfer assets or change protocol parameters. The bridge submits finalized GenLayer decisions to the deterministic registry through an authorized relayer.

## Initial workflow

1. User deposits an ERC-20 asset into `NexusLendingPool`.
2. User deposits collateral and submits a loan request.
3. The server-side `genlayer/bridge/genlayer_bridge.ts` sends the request to `LendingRiskEvaluator` using GenLayerJS and waits for finalization.
4. A finalized decision is recorded in `DecisionRegistry`.
5. `NexusLendingPool.borrow` verifies scope, expiry, remaining authorization, collateral, liquidity, and conservative LTV before transferring funds.

## Modules

The lending pool is the first implemented module. Treasury, insurance, governance, and the remaining Intelligent Contracts are isolated next-phase modules, sharing the decision-record format.

The bridge is a trusted relayer adapter, not cryptographic proof verification. Live GenLayer consensus is not tested in this workspace. Official references: [Python Intelligent Contracts](https://docs.genlayer.com/developers/intelligent-contracts/first-contract), [GenLayerJS](https://docs.genlayer.com/developers/decentralized-applications/genlayer-js), and [development setup](https://docs.genlayer.com/developers/intelligent-contracts/tooling-setup).
