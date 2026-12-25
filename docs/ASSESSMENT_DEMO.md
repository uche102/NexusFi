# Registered assessment browser example

The example reproduces the rejection feedback: a successful registry registration must not appear as a browser failure because `decision.assessment` is missing. The default uses **real GenLayer Studionet** (chain ID `61999`) and the **Sepolia DecisionRegistry** (chain ID `11155111`). An explicitly named offline fixture is available only for regression testing; it never silently replaces live mode.

## Live Studionet and Sepolia

From the repository root, with Node.js 22.12+:

```bash
npm ci
npm --prefix frontend ci
cp .env.example .env  # only if you do not already have a root .env
npm run demo:assessment
```

Configure the following in the root `.env` or your server environment. Never put signing keys in frontend `VITE_*` variables or chat:

```dotenv
GENLAYER_NETWORK=studionet
GENLAYER_RPC_URL=https://studio.genlayer.com/api
GENLAYER_ACCOUNT_PRIVATE_KEY=<testnet-only GenLayer signing key>
EVM_CHAIN_ID=11155111
EVM_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
RELAYER_PRIVATE_KEY=<testnet-only Sepolia relayer signing key>
RELAYER_ADDRESS=<address derived from RELAYER_PRIVATE_KEY and granted RELAYER_ROLE>
DECISION_REGISTRY_ADDRESS=0x6a6c95C558Ad0f79eF2D4b7832A2D90A4dC739da
NEXUS_LENDING_POOL_ADDRESS=0x6b60a2639ff260ebcefb0b708685c73589e89456
NEXUS_TOKEN_ADDRESS=0x1d39fd383419cd6fa2713137945329b6e6e1f236
RELAYER_STATE_PATH=.data/relayer-state.json
# Optional; if unset the example uses RELAYER_ADDRESS as the borrower.
ASSESSMENT_BORROWER=
```

The GenLayer account must be able to pay Studionet fees, and the Sepolia relayer must have Sepolia ETH and `RELAYER_ROLE` on the pinned registry. The example checks that the configured pool, token and registry match the evaluator's pinned Sepolia addresses. The configured borrower is a public address, not a signing key; connecting a wallet in the browser overrides the default borrower for the example. The configured server accounts sign all transactions. The journal path must be writable and persistent outside the frontend; do not commit it. The example itself does not deploy or migrate any contract and does not grant roles.

Open `http://localhost:5173` and click **Run live Studionet assessment**. The browser sends only a loan request to `/api/evaluate`. The real SDK submits to the deployed evaluator `0x45BEcc09DE1985DD3b6A670d8F916f10867f00B9`, waits for successful finalization, registers the decision on Sepolia and returns the assessment only after a successful EVM receipt. The panel displays:

- The GenLayer transaction hash and Sepolia registry transaction hash/block (with a Sepolia Etherscan link).
- The decision status and risk assessment: rationale, market/liquidity findings, independently verified collateral/liquidity and evidence sources.
- A non-borrowable result (`maxAmount = 0`) for the current mock collateral: no reliable market price is configured. A completed evaluation is not an approval to borrow.

Studionet and Sepolia testnet fees apply. Do not run the live command if you do not intend to submit public testnet transactions. The manual command and explicit live test both fail at startup if server configuration is missing; they do not fall back to a fixture. `npm run demo:assessment -- --live` forces live mode if `ASSESSMENT_DEMO_MODE` was changed. `ASSESSMENT_DEMO_PORT` and `ASSESSMENT_API_PORT` are optional overrides for port conflicts. Vite proxies `/api` to the same-origin local server.

## Explicit offline fixture

```bash
npm run demo:assessment:fixture
# equivalent: npm run demo:assessment -- --fixture
npm run test:assessment
```

The fixture uses simulated GenLayer finalization and Sepolia evidence, but a real Solidity `DecisionRegistry` on in-process Hardhat. It does not require a wallet, private keys or public RPC and is clearly labeled **Offline fixture**. It is not proof of live Studionet execution. The automated Chromium test checks that HTTP `200` includes the assessment, that the browser renders its rationale/findings/sources/collateral/liquidity, and that the local registry contains the matching decision ID and status. On Linux it uses bundled Chromium; set `CHROME_BIN` to a local Chrome/Chromium executable to override it (required outside Linux).

## Opt-in live browser verification

```bash
npm run test:assessment:live
```

This explicitly submits public testnet transactions. It uses the live API and Vite, launches headless Chromium, clicks the live button, verifies that the assessment reaches the browser, reads the finalized GenLayer transaction from Studionet, and independently checks the Sepolia receipt and registry record. It prints both transaction hashes for evidence. It requires the same configuration as the manual live mode. The command is not part of `npm test`, `npm run test:bridge` or `npm run test:assessment` and was not run in this workspace without credentials.

Additional offline regressions:

```bash
npm run test:bridge
python -m unittest discover -s genlayer/tests/direct -p 'test_*.py' -v
```

## Does the evaluator need redeployment?

The already-deployed immutable evaluator `0x45BEcc09DE1985DD3b6A670d8F916f10867f00B9` returns flat assessment fields. The bridge accepts those and also the nested `assessment` emitted by the current Python source. The compatibility fix therefore does **not** require redeployment if that evaluator is deployed and functioning. Redeploy only if you want to change the evaluator's on-chain logic or output; if a new address is deployed, update the bridge target and public evaluator setting, and verify it separately. No GenLayer deployment has been performed by this example.
