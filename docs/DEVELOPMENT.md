# NexusFi development and deployment

## Prerequisites

- Node.js 22.12+ (the current Vite toolchain requires Node.js 20.19+ or 22.12+)
- Python 3.12+
- A local EVM node for Solidity tests/deployment
- Optional: Docker and the GenLayer CLI for Studio

Install root and frontend dependencies with `npm install` and `cd frontend && npm install`. Install GenLayer tooling with `python -m pip install -r genlayer/requirements.txt`.

Run the frontend with `npm run dev` from `frontend`. Run Python direct tests with `pytest genlayer/tests/direct -q` when `genlayer-test` is installed. Solidity tests use Hardhat once dependencies are installed at the repository root.

For this restricted environment, Hardhat uses the cached native Solidity compiler through `hardhat.config.ts`; on a normal machine it falls back to the installed solc-js package or downloads the configured compiler. The local MVP commands are:

```bash
npm install
npm run compile
npm test
npm run deploy:local
```

For the GenLayer-to-EVM bridge, configure server-only keys and addresses in the root `.env` and public `VITE_*` values in `frontend/.env.local`. Never put private keys in the frontend environment. See [the bridge README](../genlayer/bridge/README.md) for role provisioning and the local API command.

The bridge unit tests use mocked network clients and do not send public transactions. `npm run test:assessment` runs a headless Chromium example against the real local Hardhat registry and a simulated GenLayer receipt. `npm run demo:assessment` defaults to real Studionet and Sepolia; `npm run test:assessment:live` is the opt-in live browser verification and submits public testnet transactions. See [the example guide](ASSESSMENT_DEMO.md). End-to-end live consensus and EVM registration still require an explicitly configured server, funded accounts, and an authorized relayer.

Never put a real private key in frontend variables. Use test accounts and test networks only.

## Sepolia deployment

Sepolia (chain ID `11155111`) is the default deployment target. The root package alias `npm run deploy` explicitly invokes `npm run deploy:sepolia`; `npm run deploy:local` remains available for a running local Hardhat node. Hardhat's in-memory network remains the default for development and tests; do not change it to Sepolia.

The Sepolia script reuses the already confirmed `MockERC20` deployment at `0x1D39FD383419cd6Fa2713137945329b6E6e1F236` (transaction `0x55d8ea822b897f4c831f8cb63d4628bfa13551cbd3f0f5e43c07f75371775877`), verifies its bytecode against the compiled artifact, then deploys `DecisionRegistry(deployerAdmin)` and `NexusLendingPool(token, registry, 7500, deployerAdmin)`. It grants `RELAYER_ROLE` to the configured Render relayer. It verifies Sepolia chain ID, deployment receipts and bytecode, token metadata, pool token/registry/collateral-factor configuration, registry and pool admin roles, pool pauser role, and relayer role before reporting success. Unexpected or pending deployer nonces cause the script to stop rather than create duplicate contracts.

The deployer must have Sepolia ETH. Keep `DEPLOYER_PRIVATE_KEY` and any RPC credentials in the root `.env`, not in source control or frontend `VITE_*` variables. `SEPOLIA_RPC_URL` defaults to `https://ethereum-sepolia-rpc.publicnode.com`; set `RELAYER_ADDRESS` to the public Render relayer address. Do not update Render or frontend contract addresses until bytecode, configuration, and roles have been verified.

```bash
npm run compile
npm run deploy
```

Once deployment verification passes, update Render's backend values using the printed addresses:

```text
EVM_CHAIN_ID=11155111
EVM_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
DECISION_REGISTRY_ADDRESS=<verified registry address>
NEXUS_LENDING_POOL_ADDRESS=<verified pool address>
NEXUS_TOKEN_ADDRESS=<verified token address>
RELAYER_ADDRESS=<address granted RELAYER_ROLE>
```

The frontend defaults to Sepolia, but its EVM contract-address values remain intentionally blank until verified addresses are available. The live assessment example instead explicitly requires the evaluator's pinned Sepolia addresses listed in [the example guide](ASSESSMENT_DEMO.md). For the local frontend, set `VITE_EVM_NETWORK=local` and `VITE_EVM_RPC_URL=http://127.0.0.1:8545` in `frontend/.env.local`, and use your local contract addresses. The backend example defaults to Sepolia; for local EVM registration, override `EVM_CHAIN_ID=31337`, `EVM_RPC_URL=http://127.0.0.1:8545` and the backend EVM addresses. The GenLayer bridge still targets Studionet unless explicitly replaced by the offline fixture.

**Test-token warning:** `MockERC20.mint` is intentionally unrestricted. The token is for Sepolia demonstration only and must not represent or back real assets. The pool is also an equal-unit demonstration with no production price oracle or interest model.
