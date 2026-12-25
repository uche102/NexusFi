# Registered assessment browser example

This example reproduces the rejection feedback: a successful registry registration must not appear as a browser failure because `decision.assessment` is missing. It exercises the real risk API, bridge validation, EVM registry writer, Solidity `DecisionRegistry`, and React browser UI. GenLayer finalization and Sepolia evidence are **simulated**; the registry transaction is real on an in-process local Hardhat network. No wallet, user-supplied signing keys, public RPC, or public transactions are required.

## Run manually

From the repository root, with Node.js 22.12+:

```bash
npm ci
npm --prefix frontend ci
npm run demo:assessment
```

Open `http://localhost:5173` and click **Run assessment example**. The demo panel shows:

- `REQUIRES_REVIEW` and a non-borrowable authorization (`maxAmount = 0`);
- a simulated GenLayer transaction ID and the real local registry transaction hash and block;
- the risk classification, rationale, market/liquidity findings, verified collateral/liquidity, and fixture evidence sources rendered in the browser.

The local registry is deployed when the demo starts. It is not the Sepolia registry, and the fixture evidence sources are not contacted. The dashboard's demo panel is opt-in and is not shown in normal deployments. The command also accepts `ASSESSMENT_DEMO_PORT` and `ASSESSMENT_API_PORT` for port conflicts; Vite proxies `/api` to the fixture API on the same browser origin.

## Automated browser verification

```bash
npm run test:assessment
```

The test starts its own API and Vite on available ports, launches headless Chromium, clicks the same button, and verifies:

1. The HTTP response is `200` and includes `decision.assessment`, the GenLayer fixture ID, and the local EVM receipt.
2. The dashboard renders the same rationale, findings, risk classification, evidence sources, collateral, and liquidity without a browser error.
3. The local Solidity registry contains the matching decision ID and `REQUIRES_REVIEW` status.

The Linux test uses the Chromium binary bundled by the npm dev dependency. Set `CHROME_BIN` to a local Chrome/Chromium executable to override it (required outside Linux). No separate browser download is necessary on Linux.

Additional regression tests:

```bash
npm run test:bridge
python -m unittest discover -s genlayer/tests/direct -p 'test_*.py' -v
```

## What changed

- The immutable Studionet evaluator returns assessment fields at the top level. The bridge now normalizes those fields to `decision.assessment`; it also accepts nested assessments from the current Python source.
- GenLayerJS can put the contract return in `consensus_data.leader_receipt` while the top-level `result` is a numeric consensus code. The bridge decodes the Studio receipt and preserves the assessment.
- The service rejects a missing assessment **before** writing to the EVM registry, so a successful registration cannot be followed by a serialization failure caused by a missing field.
- The API serializes the complete assessment and the browser validates and displays it. The demo and automated test prove that path using a real local registry; they do not claim live Studionet consensus or Sepolia registration.
