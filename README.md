# NexusFi

NexusFi is a testnet-only decentralized finance protocol prototype governed by GenLayer Intelligent Contracts. Deterministic Solidity contracts retain custody and accounting; GenLayer produces bounded, expiring decision records that the Solidity layer verifies before sensitive workflows proceed.

## Current status

Phase 1 foundation and the lending workflow are implemented and locally tested. The server-side Studionet-to-EVM bridge is wired, but has not been tested end to end against live GenLayer and EVM networks. No production deployment or real funds are supported.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Local demo

```bash
XDG_CACHE_HOME=/tmp/nexusfi-cache npm run compile
XDG_CACHE_HOME=/tmp/nexusfi-cache npm test
npx hardhat node
# in another terminal:
npm run deploy:local
```

Copy the printed token, registry, and pool addresses into `frontend/.env.local`; copy only public `VITE_*` configuration values, never signing keys. Configure the non-`VITE_` server secrets in the repository-root `.env` and follow [the bridge setup](genlayer/bridge/README.md). Start the frontend with `cd frontend && npm run dev` and the bridge with `npm run server:genlayer`. Add the local Hardhat network (chain ID `31337`) to MetaMask and use disposable local accounts only.

## Workspace

- `frontend/` — Vite + React + TypeScript dashboard.
- `contracts/` — deterministic Solidity protocol contracts and tests.
- `genlayer/` — Python Intelligent Contracts and test configuration.
- `scripts/` — deployment/configuration scripts.
- `docs/` — architecture, security boundaries, and local development notes.
