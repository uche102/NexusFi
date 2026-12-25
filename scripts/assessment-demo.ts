import { createServer } from "node:net";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isAddress, type Address } from "viem";
import {
  EVALUATOR_ADDRESS,
  EVIDENCE_ASSET_ADDRESS,
  EVIDENCE_POOL_ADDRESS,
  EVIDENCE_REGISTRY_ADDRESS,
  type GenLayerDecisionService,
} from "../genlayer/bridge/genlayer_bridge.js";
import { createRiskApiServer, serviceFromEnvironment } from "../genlayer/bridge/server.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const frontend = resolve(root, "frontend");
const requireFrontend = createRequire(resolve(frontend, "package.json"));
const demoOrigin = "http://127.0.0.1";

export type AssessmentDemoMode = "live" | "fixture";
type ViteServer = { listen(): Promise<unknown>; close(): Promise<void> };
type DemoAddresses = { pool: Address; asset: Address; registry: Address };

export function resolveAssessmentDemoMode(value = process.env.ASSESSMENT_DEMO_MODE ?? "live"): AssessmentDemoMode {
  if (value === "live" || value === "fixture") return value;
  throw new Error("ASSESSMENT_DEMO_MODE must be live or fixture; live is the default");
}

function addressEnv(name: string, environment: NodeJS.ProcessEnv): Address {
  const value = environment[name];
  if (!value || !isAddress(value) || /^0x0{40}$/i.test(value)) throw new Error(`${name} must be a nonzero Ethereum address`);
  return value;
}

export function liveAssessmentEnvironment(environment: NodeJS.ProcessEnv = process.env) {
  const missing = [
    "GENLAYER_NETWORK", "GENLAYER_RPC_URL", "GENLAYER_ACCOUNT_PRIVATE_KEY", "EVM_CHAIN_ID", "EVM_RPC_URL",
    "RELAYER_PRIVATE_KEY", "RELAYER_ADDRESS", "DECISION_REGISTRY_ADDRESS", "NEXUS_LENDING_POOL_ADDRESS",
    "NEXUS_TOKEN_ADDRESS", "RELAYER_STATE_PATH",
  ].filter((name) => !environment[name]);
  if (missing.length) throw new Error(`Live Studionet demo is not configured. Missing server environment: ${missing.join(", ")}. Set them in your server environment; never put signing keys in the browser or chat.`);
  if (environment.GENLAYER_NETWORK !== "studionet") throw new Error("Live assessment demo requires GENLAYER_NETWORK=studionet");
  if (Number(environment.EVM_CHAIN_ID) !== 11155111) throw new Error("Live assessment demo requires EVM_CHAIN_ID=11155111 (Sepolia)");
  const addresses: DemoAddresses = {
    pool: addressEnv("NEXUS_LENDING_POOL_ADDRESS", environment),
    asset: addressEnv("NEXUS_TOKEN_ADDRESS", environment),
    registry: addressEnv("DECISION_REGISTRY_ADDRESS", environment),
  };
  if (addresses.pool.toLowerCase() !== EVIDENCE_POOL_ADDRESS.toLowerCase()) throw new Error(`Live demo pool must match the evaluator's pinned Sepolia pool ${EVIDENCE_POOL_ADDRESS}`);
  if (addresses.asset.toLowerCase() !== EVIDENCE_ASSET_ADDRESS.toLowerCase()) throw new Error(`Live demo token must match the evaluator's pinned Sepolia token ${EVIDENCE_ASSET_ADDRESS}`);
  if (addresses.registry.toLowerCase() !== EVIDENCE_REGISTRY_ADDRESS.toLowerCase()) throw new Error(`Live demo registry must match the evaluator's pinned Sepolia registry ${EVIDENCE_REGISTRY_ADDRESS}`);
  const relayer = addressEnv("RELAYER_ADDRESS", environment);
  const borrower = environment.ASSESSMENT_BORROWER ? addressEnv("ASSESSMENT_BORROWER", environment) : relayer;
  return { addresses, borrower };
}

async function availablePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((done, reject) => { probe.once("error", reject); probe.listen(0, "127.0.0.1", done); });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("could not select an available frontend port");
  await new Promise<void>((done, reject) => probe.close((error) => error ? reject(error) : done()));
  return address.port;
}

export async function startAssessmentDemo(options: { mode?: AssessmentDemoMode; frontendPort?: number; apiPort?: number; host?: string } = {}) {
  const mode = options.mode ?? resolveAssessmentDemoMode();
  let service: GenLayerDecisionService;
  let addresses: DemoAddresses;
  let borrower: Address;
  let registry: Awaited<ReturnType<typeof import("../genlayer/bridge/assessment_fixture.js").createAssessmentFixture>>["registry"] | undefined;
  if (mode === "fixture") {
    const { createAssessmentFixture } = await import("../genlayer/bridge/assessment_fixture.js");
    const fixture = await createAssessmentFixture();
    service = fixture.service;
    addresses = { pool: fixture.addresses.pool, asset: fixture.addresses.token, registry: fixture.addresses.registry };
    borrower = "0x2222222222222222222222222222222222222222";
    registry = fixture.registry;
  } else {
    const live = liveAssessmentEnvironment();
    service = serviceFromEnvironment();
    addresses = live.addresses;
    borrower = live.borrower;
  }
  const api = createRiskApiServer(service, demoOrigin);
  let vite: ViteServer | undefined;
  let apiPort = options.apiPort ?? 8787;
  try {
    await new Promise<void>((done, reject) => {
      api.once("error", reject);
      api.listen(apiPort, "0.0.0.0", done);
    });
    const address = api.address();
    if (!address || typeof address === "string") throw new Error("assessment API did not expose a TCP port");
    apiPort = address.port;
    const apiOrigin = `http://127.0.0.1:${apiPort}`;
    const frontendPort = options.frontendPort ?? 5173;
    const port = frontendPort === 0 ? await availablePort() : frontendPort;
    const { createServer: createViteServer } = await import(pathToFileURL(requireFrontend.resolve("vite")).href) as {
      createServer(options: Record<string, unknown>): Promise<ViteServer>;
    };
    vite = await createViteServer({
      root: frontend,
      configFile: resolve(frontend, "vite.config.ts"),
      logLevel: "warn",
      define: {
        "import.meta.env.VITE_ASSESSMENT_DEMO": JSON.stringify("true"),
        "import.meta.env.VITE_ASSESSMENT_DEMO_MODE": JSON.stringify(mode),
        "import.meta.env.VITE_DEMO_BORROWER": JSON.stringify(borrower),
        "import.meta.env.VITE_EVM_NETWORK": JSON.stringify(mode === "live" ? "sepolia" : "local"),
        "import.meta.env.VITE_GENLAYER_MODE": JSON.stringify(mode === "live" ? "live" : "local"),
        "import.meta.env.VITE_GENLAYER_RISK_CONTRACT": JSON.stringify(mode === "live" ? EVALUATOR_ADDRESS : ""),
        "import.meta.env.VITE_RISK_API_URL": JSON.stringify("/api/evaluate"),
        "import.meta.env.VITE_LENDING_POOL_ADDRESS": JSON.stringify(addresses.pool),
        "import.meta.env.VITE_DECISION_REGISTRY_ADDRESS": JSON.stringify(addresses.registry),
        "import.meta.env.VITE_TOKEN_ADDRESS": JSON.stringify(addresses.asset),
        "import.meta.env.VITE_ENABLE_LOCAL_FAUCET": JSON.stringify("false"),
      },
      server: {
        host: options.host ?? "0.0.0.0", port, strictPort: true,
        proxy: {
          "/api": {
            target: apiOrigin, changeOrigin: true, timeout: 900_000, proxyTimeout: 900_000,
            configure(proxy: { on(event: "proxyReq", listener: (request: { setHeader(name: string, value: string): void }) => void): void }) {
              proxy.on("proxyReq", (request) => request.setHeader("origin", demoOrigin));
            },
          },
        },
      },
    });
    await vite.listen();
    return {
      mode, addresses, borrower, registry, service,
      apiPort,
      frontendPort: port,
      url: `http://127.0.0.1:${port}`,
      close: async () => {
        await vite?.close();
        await new Promise<void>((done, reject) => api.close((error) => error ? reject(error) : done()));
      },
    };
  } catch (error) {
    await vite?.close();
    if (api.listening) await new Promise<void>((done) => api.close(() => done()));
    throw error;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const port = Number(process.env.ASSESSMENT_DEMO_PORT ?? "5173");
  const apiPort = Number(process.env.ASSESSMENT_API_PORT ?? "8787");
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535) {
    throw new Error("ASSESSMENT_DEMO_PORT and ASSESSMENT_API_PORT must be valid TCP ports");
  }
  if (process.argv.includes("--live") && process.argv.includes("--fixture")) throw new Error("choose either --live or --fixture");
  const mode = process.argv.includes("--fixture") ? "fixture" : process.argv.includes("--live") ? "live" : resolveAssessmentDemoMode();
  startAssessmentDemo({ mode, frontendPort: port, apiPort }).then((demo) => {
    console.log(`NexusFi ${demo.mode === "live" ? "live Studionet" : "offline fixture"} assessment demo: ${demo.url}`);
    console.log(demo.mode === "live"
      ? "Clicking the example submits real Studionet and Sepolia testnet transactions; testnet fees apply."
      : "GenLayer is simulated only in this explicit fixture mode; the registry is local Hardhat.");
    const stop = () => { void demo.close().then(() => process.exit(0)); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  }).catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
