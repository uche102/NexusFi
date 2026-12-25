# GenLayer risk bridge and server relayer

The bridge is server-only and pins GenLayerJS to Studionet (chain ID `61999`) and the deployed evaluator `0x45BEcc09DE1985DD3b6A670d8F916f10867f00B9`. The evaluator independently reads finalized Sepolia pool/token state from two RPC providers and asks the GenLayer model to assess protocol and liquidity risk; the validator independently repeats those reads and assessment and compares the risk classification, outcome, and evidence digest. Borrower-supplied collateral and liquidity are not used to authorize borrowing.

The previous evaluator `0x1452D79AbcFf1FDc65722e66f412c5D46991b40b` was immutable and used the old request-field arithmetic. The bridge now targets the replacement evaluator above. Live contract behavior and finalized consensus still require explicit end-to-end verification.

The bridge validates assessment provenance and evidence hashes and waits for successful GenLayer finalization before writing `DecisionRegistry.record()`. It reads the contract return from the Studio leader receipt (the top-level `result` can be a numeric consensus code), accepts the immutable evaluator's flat assessment fields, and normalizes them to `decision.assessment`. The current Python source emits that nested field as well as the legacy flat fields. The service rejects a missing assessment before registry registration, and the API serializes the full assessment only after a successful EVM receipt. Rejected and review-required records are non-borrowable in Solidity.

No verified market-price source is available for the Sepolia `MockERC20` (which is unrestricted-mint test collateral). Therefore, the candidate deliberately never approves a loan: it reports unavailable market evidence and returns review/rejection with zero authorization. On-chain snapshots older than 30 minutes fail closed; this accommodates finalized-block lag but still bounds staleness. A real, independently verifiable valuation source and a policy suitable for it are prerequisites to enabling any approval.

The current deployed `DecisionRegistry` trusts `RELAYER_ROLE` and does not verify GenLayer consensus proofs or evidence hashes. The bridge's key and hash checks do not make that trustless: a compromised authorized relayer can still submit a fabricated approved record directly. Closing this gap requires a migrated registry and lending pool with an independently verifiable proof/attestation mechanism. The existing deployed pool holds an immutable registry address. No Solidity checks or deployed addresses were changed here.

The browser sends only a loan request to `/api/evaluate`. It never signs GenLayer or EVM transactions, receives signing credentials, or supplies a decision. All credentials are server environment variables without the `VITE_` prefix. Do not put keys in frontend `.env` files. Set the Render server's evaluator indirectly through the checked-in bridge target; set Vercel's public `VITE_GENLAYER_RISK_CONTRACT` to `0x45BEcc09DE1985DD3b6A670d8F916f10867f00B9` if the frontend environment overrides the example value.

## Local setup

1. Configure the root `.env` using `.env.example`. `GENLAYER_NETWORK` must be `studionet`; provide `GENLAYER_ACCOUNT_PRIVATE_KEY`, `RELAYER_PRIVATE_KEY`, matching `RELAYER_ADDRESS`, EVM RPC/chain, deployed registry/pool/token addresses, and `RELAYER_STATE_PATH`. `GENLAYER_RPC_URL` must be the Studionet endpoint.
2. Ensure the relayer address has `RELAYER_ROLE` on the configured registry. The API checks this before each write and fails explicitly if it is missing. For the local deployment script, set `RELAYER_ADDRESS` before running `npm run deploy:local`; for an existing registry, have its admin grant the role separately. The bridge never grants roles or deploys contracts.
3. Configure the frontend's public `VITE_LENDING_POOL_ADDRESS`, `VITE_DECISION_REGISTRY_ADDRESS`, `VITE_TOKEN_ADDRESS`, `VITE_GENLAYER_RISK_CONTRACT`, and `VITE_RISK_API_URL=/api/evaluate` in `frontend/.env.local`. Vite proxies `/api` to the local bridge; for Vercel or another separately hosted frontend, set this value to the deployed risk API URL.
4. Start the server with `npm run server:genlayer` and the existing Vite app with `cd frontend && npm run dev`.

The server binds to `0.0.0.0` for Render routing and uses Render's injected `PORT`; `RISK_API_PORT` is the local-development fallback. Set Render's `RISK_API_ORIGIN` to the exact deployed frontend origin, not a wildcard. The web service is a fee-paying relayer endpoint: restrict access with authentication, rate limiting, and operational monitoring before making it publicly reachable. CORS is not authentication. No deployment or public testnet transactions have been run as part of this change.

The EVM relayer journals each finalized decision and signed registry transaction before broadcasting it. The journal uses an inter-process lock and atomic, owner-only file writes so a restarted server can rebroadcast the exact same signed transaction and reconcile its receipt rather than signing a duplicate. Keep `RELAYER_STATE_PATH` on persistent local storage outside the frontend directory; do not commit or serve the journal. If the file is lost, the on-chain request-ID uniqueness check still prevents duplicate registration, but recovery may require operator reconciliation.

The installed APIs were verified against `genlayer-js` `2.2.0` and `viem` `2.58.10`: GenLayerJS exposes `createAccount`, `createClient`, fee estimation, `writeContract`, `waitForFinalization`, and `isSuccessful`; its installed `studionet` chain definition has ID `61999` and RPC `https://studio.genlayer.com/api`.

This relayer is trusted infrastructure, not cryptographic verification of GenLayer consensus proofs. The evaluator replacement is now referenced by the bridge, but live GenLayer validator execution, live EVM registration, and production Render/Vercel configuration remain operational verification steps.

## Reproducible browser example

See [the registered assessment browser example](../../docs/ASSESSMENT_DEMO.md). It runs the real API, bridge validation, and Solidity registry on local Hardhat with a simulated GenLayer receipt, then checks that the same assessment reaches the browser. Run `npm run demo:assessment` to inspect it manually or `npm run test:assessment` to run the automated Chromium test.
