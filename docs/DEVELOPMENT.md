# Local development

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

The bridge unit tests use mocked network clients and do not send public transactions. End-to-end live consensus and EVM registration still require an explicitly configured server, funded accounts, and an authorized relayer.

Never put a real private key in frontend variables. Use test accounts and test networks only.
