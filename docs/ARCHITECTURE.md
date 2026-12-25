# NexusFi architecture

## Trust boundaries

EVM contracts own balances, collateral, debt, liquidity, interest accounting, and execution. They never call an LLM and never trust a free-form answer. A decision registry accepts only a structured record containing request ID, decision ID, policy version, scope, limits, expiry, and digest. The lending pool independently checks health, liquidity, and limits.

The deployed GenLayer evaluator at `0x45BEcc09DE1985DD3b6A670d8F916f10867f00B9` fetches finalized Sepolia pool/token state independently from two RPC providers and uses a nondeterministic risk assessment that validators rerun against their own reads. It distinguishes these on-chain facts from borrower claims and does not treat the Sepolia MockERC20 as having a verified market value. Because no reliable price source is configured, this evaluator fails closed with zero authorized amount. The previous immutable evaluator at `0x1452D79AbcFf1FDc65722e66f412c5D46991b40b` is no longer the configured target.

## Initial workflow

1. User deposits an ERC-20 asset into `NexusLendingPool`.
2. User deposits collateral and submits a loan request.
3. The server-side bridge submits to the deployed Studionet evaluator (chain ID `61999`) using GenLayerJS and waits for successful finalization.
4. The bridge validates the request scope, assessment evidence, expiry, status, and Solidity ABI hashes, then checks the EVM relayer's `RELAYER_ROLE`, records the decision, and waits for a successful registry receipt before responding to the frontend.
5. `NexusLendingPool.borrow` verifies scope, expiry, remaining authorization, collateral, liquidity, and conservative LTV before transferring funds.

## Modules

The lending pool is the first implemented module. Treasury, insurance, governance, and the remaining Intelligent Contracts are isolated next-phase modules, sharing the decision-record format.

The existing registry trusts its relayer role and does not verify GenLayer proofs or evidence hashes. The bridge is therefore not a cryptographic proof verifier; closing this trust gap requires a registry/pool migration. The bridge accepts the immutable evaluator's flat assessment and also the nested assessment emitted by the current Python source; it reads Studio leader receipts and returns `decision.assessment` to the browser after registry confirmation. The [browser example](ASSESSMENT_DEMO.md) defaults to real Studionet and Sepolia and provides a separate, explicitly labeled offline fixture for regression. Live GenLayer validator execution and Sepolia registration require configured, funded testnet accounts and an authorized relayer; no public transactions were performed as part of this change.

Official references: [Python Intelligent Contracts](https://docs.genlayer.com/developers/intelligent-contracts/first-contract), [GenLayerJS](https://docs.genlayer.com/developers/decentralized-applications/genlayer-js), and [development setup](https://docs.genlayer.com/developers/intelligent-contracts/tooling-setup).
