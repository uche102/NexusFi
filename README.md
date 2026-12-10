# NexusFi

NexusFi is a testnet-only decentralized finance protocol prototype governed by GenLayer Intelligent Contracts. Deterministic Solidity contracts retain custody and accounting; GenLayer produces bounded, expiring decision records that the Solidity layer verifies before sensitive workflows proceed.

## Current status

Phase 1 foundation and the first lending workflow are implemented and locally compiled/tested. No production deployment or real funds are supported. The frontend dashboard remains a presentation scaffold pending its separate dependency installation and wallet client integration.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Local demo

```bash
XDG_CACHE_HOME=/tmp/nexusfi-cache npm run compile
XDG_CACHE_HOME=/tmp/nexusfi-cache npm test
npx hardhat node
# in another terminal:
npm run deploy:local
```

Copy the printed token, registry, and pool addresses into `frontend/.env.local` using `.env.example`, then install and start the frontend with `cd frontend && npm install && npm run dev`. Add the local Hardhat network (chain ID `31337`) to MetaMask and import a disposable Hardhat test account only for local development.

## Workspace

- `frontend/` — Vite + React + TypeScript dashboard.
- `contracts/` — deterministic Solidity protocol contracts and tests.
- `genlayer/` — Python Intelligent Contracts and test configuration.
- `scripts/` — deployment/configuration scripts.
- `docs/` — architecture, security boundaries, and local development notes.
