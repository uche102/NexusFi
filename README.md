# NexusFi

NexusFi is a testnet-only decentralized finance protocol prototype governed by GenLayer Intelligent Contracts. Deterministic Solidity contracts retain custody and accounting; GenLayer produces bounded, expiring decision records that the Solidity layer verifies before sensitive workflows proceed.

## Current status

Phase 1 foundation and the lending workflow are implemented and locally tested. The server-side bridge targets real Studionet evaluator `0x45BEcc09DE1985DD3b6A670d8F916f10867f00B9`. The assessment example defaults to real Studionet and Sepolia; live end-to-end verification still requires configured, funded testnet accounts. No production deployment or real funds are supported.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), and the [registered assessment browser example](docs/ASSESSMENT_DEMO.md).

## Sepolia deployment

Sepolia (chain ID `11155111`) is the default deployment target. Configure `DEPLOYER_PRIVATE_KEY`, `SEPOLIA_RPC_URL`, and `RELAYER_ADDRESS` in the root `.env`, then run `npm run deploy` after reviewing the deployment prerequisites in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). This alias runs the explicitly Sepolia-targeted deployment script. Do not copy contract addresses into Render or the frontend until deployment verification succeeds.

## Local demo

```bash
XDG_CACHE_HOME=/tmp/nexusfi-cache npm run compile
XDG_CACHE_HOME=/tmp/nexusfi-cache npm test
npx hardhat node
# in another terminal:
npm run deploy:local
```

For the local frontend, set `VITE_EVM_NETWORK=local` and `VITE_EVM_RPC_URL=http://127.0.0.1:8545` in `frontend/.env.local`, then copy the printed local token, registry, and pool addresses there. Copy only public `VITE_*` configuration values, never signing keys. Configure the non-`VITE_` server secrets in the repository-root `.env` and follow [the bridge setup](genlayer/bridge/README.md). Start the frontend with `cd frontend && npm run dev` and the bridge with `npm run server:genlayer`. Add the local Hardhat network (chain ID `31337`) to MetaMask and use disposable local accounts only. Local deployments remain available through `npm run deploy:local`; Solidity tests continue to use Hardhat's local in-memory network.

## Registered assessment browser example

Run `npm ci`, `npm --prefix frontend ci`, configure the server variables in `.env.example`, then run `npm run demo:assessment`. Open `http://localhost:5173` and click **Run live Studionet assessment**. It submits to real Studionet and registers on Sepolia, then displays the assessment and transaction hashes; missing credentials fail explicitly, without a fixture fallback. `npm run test:assessment:live` is an opt-in browser test that also checks the public transaction and registry record. For offline regression only, use `npm run demo:assessment:fixture` or `npm run test:assessment`: these explicitly simulate GenLayer and use local Hardhat. See [the example guide](docs/ASSESSMENT_DEMO.md) for configuration, fees and limitations.

## Workspace

- `frontend/` — Vite + React + TypeScript dashboard.
- `contracts/` — deterministic Solidity protocol contracts and tests.
- `genlayer/` — Python Intelligent Contracts and test configuration.
- `scripts/` — deployment/configuration scripts.
- `docs/` — architecture, security boundaries, and local development notes.
