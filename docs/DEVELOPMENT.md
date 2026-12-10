# Local development

## Prerequisites

- Node.js 18+
- Python 3.12+
- A local EVM node for Solidity tests/deployment
- Optional: Docker and the GenLayer CLI for Studio

Install frontend dependencies with `cd frontend && npm install`. Install GenLayer tooling with `python -m pip install -r genlayer/requirements.txt`.

Run the frontend with `npm run dev` from `frontend`. Run Python direct tests with `pytest genlayer/tests/direct -q` when `genlayer-test` is installed. Solidity tests use Hardhat once dependencies are installed at the repository root.

For this restricted environment, Hardhat uses the cached native Solidity compiler through `hardhat.config.ts`; on a normal machine it falls back to the installed solc-js package or downloads the configured compiler. The local MVP commands are:

```bash
npm install
npm run compile
npm test
npm run deploy:local
```

The frontend currently remains a dashboard scaffold. Its controls are not wired to wallet transactions until the frontend package dependencies can be installed and the contract ABI/client layer is added.

## Verification status in this workspace

Node.js `v22.23.3` and npm `10.9.9` are present. The repository currently has no lockfile because the initial install never completed. A retry with npm's network retries disabled failed with `EAI_AGAIN` resolving `registry.npmjs.org`; npm also reported that `/home/nwakor-uche/.npm/logs` is read-only. No global `hardhat` or `solc` executable is available, so compilation and tests must be rerun in an environment with npm registry access (or with a populated npm cache). The source configuration targets Solidity `0.8.24` and OpenZeppelin Contracts `5.0.2+`.

Never put a real private key in frontend variables. Use test accounts and test networks only.
