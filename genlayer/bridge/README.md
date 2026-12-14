# GenLayer risk bridge and server relayer

The bridge is server-only and pins GenLayerJS to Studionet (chain ID `61999`) and evaluator `0x1452D79AbcFf1FDc65722e66f412c5D46991b40b`. It submits `evaluate`, waits for successful finalization, validates the entire returned scope/limits/status and recomputes both Solidity ABI hashes, then writes `DecisionRegistry.record()` through the configured EVM relayer. The HTTP API responds only after the registry receipt succeeds. Rejected and review-required records are persisted with their non-approving status; Solidity remains responsible for blocking their use by `borrow`.

The browser sends only a loan request to `/api/evaluate`. It never signs GenLayer or EVM transactions, receives signing credentials, or supplies a decision. All credentials are server environment variables without the `VITE_` prefix. Do not put keys in frontend `.env` files.

## Local setup

1. Configure the root `.env` using `.env.example`. `GENLAYER_NETWORK` must be `studionet`; provide `GENLAYER_ACCOUNT_PRIVATE_KEY`, `RELAYER_PRIVATE_KEY`, matching `RELAYER_ADDRESS`, EVM RPC/chain, deployed registry/pool/token addresses, and `RELAYER_STATE_PATH`. `GENLAYER_RPC_URL` must be the Studionet endpoint.
2. Ensure the relayer address has `RELAYER_ROLE` on the configured registry. The API checks this before each write and fails explicitly if it is missing. For the local deployment script, set `RELAYER_ADDRESS` before running `npm run deploy:local`; for an existing registry, have its admin grant the role separately. The bridge never grants roles or deploys contracts.
3. Configure the frontend's public `VITE_LENDING_POOL_ADDRESS`, `VITE_DECISION_REGISTRY_ADDRESS`, `VITE_TOKEN_ADDRESS`, `VITE_GENLAYER_RISK_CONTRACT`, and `VITE_RISK_API_URL=http://127.0.0.1:8787/api/evaluate` in `frontend/.env.local`.
4. Start the server with `npm run server:genlayer` and the existing Vite app with `cd frontend && npm run dev`.

The server binds to `0.0.0.0` for Render routing and uses Render's injected `PORT`; `RISK_API_PORT` is the local-development fallback. Set Render's `RISK_API_ORIGIN` to the exact deployed frontend origin, not a wildcard. The web service is a fee-paying relayer endpoint: restrict access with authentication, rate limiting, and operational monitoring before making it publicly reachable. CORS is not authentication. No deployment or public testnet transactions have been run as part of this change.

The EVM relayer journals each finalized decision and signed registry transaction before broadcasting it. The journal uses an inter-process lock and atomic, owner-only file writes so a restarted server can rebroadcast the exact same signed transaction and reconcile its receipt rather than signing a duplicate. Keep `RELAYER_STATE_PATH` on persistent local storage outside the frontend directory; do not commit or serve the journal. If the file is lost, the on-chain request-ID uniqueness check still prevents duplicate registration, but recovery may require operator reconciliation.

The installed APIs were verified against `genlayer-js` `2.2.0` and `viem` `2.58.10`: GenLayerJS exposes `createAccount`, `createClient`, fee estimation, `writeContract`, `waitForFinalization`, and `isSuccessful`; its installed `studionet` chain definition has ID `61999` and RPC `https://studio.genlayer.com/api`.

This relayer is trusted infrastructure, not cryptographic verification of GenLayer consensus proofs. Local tests mock network clients and do not claim end-to-end live GenLayer/EVM operation.
