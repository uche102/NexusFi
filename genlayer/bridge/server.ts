import "dotenv/config";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isAddress, type Address, type Hex } from "viem";
import {
  EVALUATOR_ADDRESS,
  GENLAYER_CHAIN_ID,
  GenLayerDecisionService,
  GenLayerRiskBridge,
  validateLoanRequest,
  type LoanRequest,
} from "./genlayer_bridge.js";
import { createEvmRegistryWriter } from "./evm_registry_writer.js";
import { studionet } from "genlayer-js/chains";

const requestFields = new Set([
  "request_id", "borrower", "asset", "pool", "collateral_value", "requested_amount",
  "liquidity", "policy_version", "max_ltv_bps", "expires_at",
]);

class ClientRequestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required server environment variable ${name}`);
  return value;
}

function requiredAddress(name: string): Address {
  const value = requiredEnv(name);
  if (!isAddress(value)) throw new Error(`${name} must be a valid Ethereum address`);
  return value;
}

function requiredPrivateKey(name: string): Hex {
  const configured = process.env[name];
  const trimmed = configured?.trim() ?? "";
  const hasPrefix = /^0x/i.test(trimmed);
  const keyBody = hasPrefix ? trimmed.slice(2) : trimmed;
  const hexValid = /^[0-9a-fA-F]{64}$/.test(keyBody);
  console.info(
    `[config] ${name}: exists=${configured !== undefined} lengthAfterTrim=${trimmed.length} has0xPrefix=${hasPrefix} hexValid=${hexValid}`,
  );
  if (configured === undefined) {
    throw new Error(`Missing required server environment variable ${name}`);
  }
  if (!hexValid) {
    throw new Error(`${name} must be 64 hexadecimal characters, optionally prefixed with 0x`);
  }
  return `0x${keyBody}` as Hex;
}

function parseUnsigned(value: unknown, field: string): bigint {
  if (typeof value !== "string" || value.length > 78 || !/^\d+$/.test(value)) {
    throw new ClientRequestError(`${field} must be a uint256 decimal string`);
  }
  return BigInt(value);
}

export function parseLoanRequest(value: unknown): LoanRequest {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new ClientRequestError("request body must be an object");
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((field) => !requestFields.has(field))) throw new ClientRequestError("request body contains unsupported fields");
  for (const field of requestFields) if (body[field] === undefined) throw new ClientRequestError(`missing request field: ${field}`);
  if (typeof body.request_id !== "string") throw new ClientRequestError("request_id must be a string");
  if (typeof body.borrower !== "string" || !isAddress(body.borrower)) throw new ClientRequestError("borrower must be a valid Ethereum address");
  if (typeof body.asset !== "string" || !isAddress(body.asset)) throw new ClientRequestError("asset must be a valid Ethereum address");
  if (typeof body.pool !== "string" || !isAddress(body.pool)) throw new ClientRequestError("pool must be a valid Ethereum address");
  const request: LoanRequest = {
    request_id: body.request_id,
    borrower: body.borrower,
    asset: body.asset,
    pool: body.pool,
    collateral_value: parseUnsigned(body.collateral_value, "collateral_value"),
    requested_amount: parseUnsigned(body.requested_amount, "requested_amount"),
    liquidity: parseUnsigned(body.liquidity, "liquidity"),
    policy_version: parseUnsigned(body.policy_version, "policy_version"),
    max_ltv_bps: parseUnsigned(body.max_ltv_bps, "max_ltv_bps"),
    expires_at: parseUnsigned(body.expires_at, "expires_at"),
  };
  try {
    validateLoanRequest(request);
  } catch (error) {
    throw new ClientRequestError(error instanceof Error ? error.message : "request validation failed");
  }
  return request;
}

export function serializeResponse(result: Awaited<ReturnType<GenLayerDecisionService["evaluateAndRegister"]>>) {
  const decision = result.decision;
  if (!decision.assessment || typeof decision.assessment !== "object") {
    throw new Error("validated GenLayer decision is missing decision.assessment");
  }
  const assessment = Object.fromEntries(Object.entries(decision.assessment).map(([field, value]) => [
    field,
    typeof value === "bigint" ? value.toString() : value,
  ]));
  return {
    decision: {
      ...decision,
      policyVersion: decision.policyVersion.toString(),
      maxAmount: decision.maxAmount.toString(),
      maxLtvBps: decision.maxLtvBps.toString(),
      expiresAt: decision.expiresAt.toString(),
      assessment,
    },
    genlayerTxId: result.genlayerTxId,
    registryTransactionHash: result.registryReceipt.transactionHash,
    registryBlockNumber: result.registryReceipt.blockNumber.toString(),
  };
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += data.length;
    if (size > 32_768) throw new ClientRequestError("request body exceeds 32 KB", 413);
    chunks.push(data);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new ClientRequestError("request body is not valid JSON");
  }
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

export function createRiskApiServer(service: GenLayerDecisionService, allowedOrigin: string): Server {
  return createServer(async (request, response) => {
    const origin = request.headers.origin;
    if (origin && origin !== allowedOrigin) {
      send(response, 403, { error: "origin is not allowed" });
      return;
    }
    if (origin) response.setHeader("access-control-allow-origin", allowedOrigin);
    response.setHeader("vary", "Origin");
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "access-control-allow-origin": allowedOrigin,
        "access-control-allow-methods": "POST, OPTIONS",
        "access-control-allow-headers": "content-type",
        "vary": "Origin",
      });
      response.end();
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/evaluate") {
      send(response, 404, { error: "not found" });
      return;
    }
    if (!request.headers["content-type"]?.includes("application/json")) {
      send(response, 415, { error: "content-type must be application/json" });
      return;
    }
    try {
      const loanRequest = parseLoanRequest(await readJson(request));
      const result = await service.evaluateAndRegister(loanRequest);
      send(response, 200, serializeResponse(result));
    } catch (error) {
      if (error instanceof ClientRequestError) {
        send(response, error.status, { error: error.message });
      } else if (error instanceof Error && error.message === "request already submitted") {
        send(response, 409, { error: error.message });
      } else if (error instanceof Error && error.message === "request does not match the configured lending pool and asset") {
        send(response, 400, { error: error.message });
      } else if (error instanceof Error && error.message.includes("does not have registry RELAYER_ROLE")) {
        send(response, 502, { error: error.message });
      } else {
        send(response, 502, { error: "GenLayer evaluation or EVM registration failed" });
      }
    }
  });
}

function serviceFromEnvironment(): GenLayerDecisionService {
  const network = requiredEnv("GENLAYER_NETWORK");
  if (network !== "studionet" || studionet.id !== GENLAYER_CHAIN_ID) {
    throw new Error(`GenLayer network must be Studionet with chain ID ${GENLAYER_CHAIN_ID}`);
  }
  const endpoint = requiredEnv("GENLAYER_RPC_URL");
  const genlayerPrivateKey = requiredPrivateKey("GENLAYER_ACCOUNT_PRIVATE_KEY");
  const relayerPrivateKey = requiredPrivateKey("RELAYER_PRIVATE_KEY");
  const chainId = Number(requiredEnv("EVM_CHAIN_ID"));
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error("EVM_CHAIN_ID must be a positive integer");
  const rpcUrl = requiredEnv("EVM_RPC_URL");
  const registryAddress = requiredAddress("DECISION_REGISTRY_ADDRESS");
  const poolAddress = requiredAddress("NEXUS_LENDING_POOL_ADDRESS");
  const assetAddress = requiredAddress("NEXUS_TOKEN_ADDRESS");
  const journalPath = requiredEnv("RELAYER_STATE_PATH");
  const bridge = new GenLayerRiskBridge({ endpoint, accountPrivateKey: genlayerPrivateKey });
  const registry = createEvmRegistryWriter({
    rpcUrl,
    chainId,
    registryAddress,
    poolAddress,
    assetAddress,
    relayerAddress: requiredAddress("RELAYER_ADDRESS"),
  }, relayerPrivateKey, journalPath);
  return new GenLayerDecisionService(bridge, registry, { pool: poolAddress, asset: assetAddress });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const service = serviceFromEnvironment();
  const port = Number(process.env.PORT ?? process.env.RISK_API_PORT ?? "8787");
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("PORT or RISK_API_PORT must be a valid TCP port");
  const allowedOrigin = requiredEnv("RISK_API_ORIGIN");
  const host = "0.0.0.0";
  createRiskApiServer(service, allowedOrigin).listen(port, host, () => {
    console.log(`NexusFi risk API listening on http://${host}:${port}; GenLayer Studionet (${GENLAYER_CHAIN_ID}), evaluator ${EVALUATOR_ADDRESS}`);
  });
}
