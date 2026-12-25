import { createServer } from "node:net";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createAssessmentFixture } from "../genlayer/bridge/assessment_fixture.js";
import { createRiskApiServer } from "../genlayer/bridge/server.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const frontend = resolve(root, "frontend");
const requireFrontend = createRequire(resolve(frontend, "package.json"));
const demoOrigin = "http://127.0.0.1";

type ViteServer = { listen(): Promise<unknown>; close(): Promise<void> };

async function availablePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((done, reject) => { probe.once("error", reject); probe.listen(0, "127.0.0.1", done); });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("could not select an available frontend port");
  await new Promise<void>((done, reject) => probe.close((error) => error ? reject(error) : done()));
  return address.port;
}

export async function startAssessmentDemo(options: { frontendPort?: number; apiPort?: number; host?: string } = {}) {
  const fixture = await createAssessmentFixture();
  const api = createRiskApiServer(fixture.service, demoOrigin);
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
    // The API is reached through Vite; rewrite Origin only for this opt-in demo.
    // Production still requires its configured exact RISK_API_ORIGIN.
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
        "import.meta.env.VITE_EVM_NETWORK": JSON.stringify("local"),
        "import.meta.env.VITE_GENLAYER_MODE": JSON.stringify("live"),
        "import.meta.env.VITE_GENLAYER_RISK_CONTRACT": JSON.stringify(""),
        "import.meta.env.VITE_RISK_API_URL": JSON.stringify("/api/evaluate"),
        "import.meta.env.VITE_LENDING_POOL_ADDRESS": JSON.stringify(fixture.addresses.pool),
        "import.meta.env.VITE_DECISION_REGISTRY_ADDRESS": JSON.stringify(fixture.addresses.registry),
        "import.meta.env.VITE_TOKEN_ADDRESS": JSON.stringify(fixture.addresses.token),
        "import.meta.env.VITE_ENABLE_LOCAL_FAUCET": JSON.stringify("false"),
      },
      server: {
        host: options.host ?? "0.0.0.0", port, strictPort: true,
        proxy: {
          "/api": {
            target: apiOrigin, changeOrigin: true,
            configure(proxy: { on(event: "proxyReq", listener: (request: { setHeader(name: string, value: string): void }) => void): void }) {
              proxy.on("proxyReq", (request) => request.setHeader("origin", demoOrigin));
            },
          },
        },
      },
    });
    await vite.listen();
    return {
      ...fixture,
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
  startAssessmentDemo({ frontendPort: port, apiPort }).then((demo) => {
    console.log(`NexusFi registered assessment demo: ${demo.url}`);
    console.log("GenLayer is simulated; the DecisionRegistry is deployed on local Hardhat. No wallet or keys are required.");
    const stop = () => { void demo.close().then(() => process.exit(0)); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  }).catch((error) => { console.error(error); process.exitCode = 1; });
}
