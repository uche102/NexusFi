import { getCreateAddress, keccak256, type TransactionResponse } from "ethers";
import { artifacts, ethers } from "hardhat";

const SEPOLIA_CHAIN_ID = 11155111n;
const COLLATERAL_FACTOR_BPS = 7500n;
const TOKEN_ADDRESS = "0x1D39FD383419cd6Fa2713137945329b6E6e1F236";
const TOKEN_DEPLOYMENT_TX = "0x55d8ea822b897f4c831f8cb63d4628bfa13551cbd3f0f5e43c07f75371775877";
const RELAYER_ADDRESS = "0xE057a4719044D1838e659ca05d7C83071b3Dc489";

class DeploymentStepError extends Error {}

function log(step: string, message: string): void {
  console.log(`[${step}] ${message}`);
}

async function assertRuntimeMatchesArtifact(address: string, name: string): Promise<void> {
  const code = await ethers.provider.getCode(address);
  if (code === "0x") throw new DeploymentStepError(`${name} has no bytecode at ${address}`);
  const artifact = await artifacts.readArtifact(name);
  if (keccak256(code) !== keccak256(artifact.deployedBytecode)) {
    throw new DeploymentStepError(`${name} runtime bytecode does not match the compiled artifact`);
  }
}

async function assertHasBytecode(address: string, name: string): Promise<void> {
  if (await ethers.provider.getCode(address) === "0x") {
    throw new DeploymentStepError(`${name} has no bytecode at ${address}`);
  }
}

async function assertNextNonce(expectedNonce: number, step: string): Promise<void> {
  const [admin] = await ethers.getSigners();
  if (!admin) throw new DeploymentStepError("No deployer signer is configured");
  const adminAddress = await admin.getAddress();
  const latestNonce = await ethers.provider.getTransactionCount(adminAddress, "latest");
  const pendingNonce = await ethers.provider.getTransactionCount(adminAddress, "pending");
  if (latestNonce !== expectedNonce || pendingNonce !== expectedNonce) {
    throw new DeploymentStepError(
      `${step} is not safe to submit: expected latest and pending deployer nonce ${expectedNonce}, received ${latestNonce} and ${pendingNonce}`,
    );
  }
}

async function findMinedTransactionHash(
  from: string,
  nonce: number,
  startBlock: number,
): Promise<TransactionResponse | undefined> {
  const latestBlock = await ethers.provider.getBlockNumber();
  if (await ethers.provider.getTransactionCount(from, latestBlock) <= nonce) return undefined;
  let low = startBlock;
  let high = latestBlock;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (await ethers.provider.getTransactionCount(from, middle) > nonce) high = middle;
    else low = middle + 1;
  }
  const block = await ethers.provider.getBlock(low, true);
  const transaction = block?.prefetchedTransactions.find(
    (candidate) => candidate.from.toLowerCase() === from.toLowerCase() && candidate.nonce === nonce,
  );
  return transaction;
}

async function deployAtExpectedAddress(
  name: "DecisionRegistry" | "NexusLendingPool",
  adminAddress: string,
  expectedAddress: string,
  nonce: number,
  startBlock: number,
  constructorArgs: readonly unknown[],
): Promise<{ address: string; transactionHash: string }> {
  const step = `${name} deployment`;
  const existingCode = await ethers.provider.getCode(expectedAddress);
  if (existingCode !== "0x") {
    log(step, `Existing code found at ${expectedAddress}; verifying and reusing it`);
    if (name === "DecisionRegistry") await assertRuntimeMatchesArtifact(expectedAddress, name);
    else await assertHasBytecode(expectedAddress, name);
    const transaction = await findMinedTransactionHash(adminAddress, nonce, startBlock);
    const receipt = transaction
      ? await ethers.provider.getTransactionReceipt(transaction.hash)
      : null;
    if (!transaction || transaction.to !== null || !receipt || receipt.status !== 1 ||
        receipt.contractAddress?.toLowerCase() !== expectedAddress.toLowerCase()) {
      throw new DeploymentStepError(`${step} exists but its deployment transaction hash could not be recovered`);
    }
    return { address: expectedAddress, transactionHash: transaction.hash };
  }

  await assertNextNonce(nonce, step);
  log(step, `Submitting deployment for ${expectedAddress} with nonce ${nonce}`);
  const factory = await ethers.getContractFactory(name);
  const request = await factory.getDeployTransaction(...constructorArgs);
  const [admin] = await ethers.getSigners();
  if (!admin) throw new DeploymentStepError("No deployer signer is configured");
  const transaction = await admin.sendTransaction({ ...request, nonce });
  log(step, `Transaction submitted: ${transaction.hash}`);
  const receipt = await transaction.wait();
  if (!receipt || receipt.status !== 1) {
    throw new DeploymentStepError(`${step} transaction did not succeed: ${transaction.hash}`);
  }
  if (receipt.contractAddress?.toLowerCase() !== expectedAddress.toLowerCase()) {
    throw new DeploymentStepError(`${step} deployed at an unexpected address`);
  }
  log(step, `Confirmed at ${expectedAddress} in block ${receipt.blockNumber}`);
  if (name === "DecisionRegistry") await assertRuntimeMatchesArtifact(expectedAddress, name);
  else await assertHasBytecode(expectedAddress, name);
  return { address: expectedAddress, transactionHash: transaction.hash };
}

async function main(): Promise<void> {
  let step = "deployment preflight";
  try {
    log(step, "Checking Sepolia network and deployment configuration");
    const network = await ethers.provider.getNetwork();
    if (network.chainId !== SEPOLIA_CHAIN_ID) {
      throw new DeploymentStepError(`Expected Sepolia chain ID ${SEPOLIA_CHAIN_ID}, received ${network.chainId}`);
    }
    const [admin] = await ethers.getSigners();
    if (!admin) throw new DeploymentStepError("No deployer signer is configured");
    const adminAddress = await admin.getAddress();
    const configuredRelayer = process.env.RELAYER_ADDRESS;
    if (configuredRelayer && ethers.getAddress(configuredRelayer) !== RELAYER_ADDRESS) {
      throw new DeploymentStepError("Configured RELAYER_ADDRESS does not match the required relayer");
    }
    const relayerAddress = RELAYER_ADDRESS;
    const balance = await ethers.provider.getBalance(adminAddress);
    if (balance === 0n) throw new DeploymentStepError("Deployer has no Sepolia ETH");

    step = "existing MockERC20 verification";
    log(step, `Checking confirmed token at ${TOKEN_ADDRESS}`);
    const tokenTransaction = await ethers.provider.getTransaction(TOKEN_DEPLOYMENT_TX);
    const tokenReceipt = await ethers.provider.getTransactionReceipt(TOKEN_DEPLOYMENT_TX);
    if (!tokenTransaction || !tokenReceipt || tokenReceipt.status !== 1 ||
        tokenTransaction.from.toLowerCase() !== adminAddress.toLowerCase() ||
        tokenTransaction.to !== null ||
        tokenReceipt.contractAddress?.toLowerCase() !== TOKEN_ADDRESS.toLowerCase()) {
      throw new DeploymentStepError("Confirmed token transaction does not match the configured deployer and token address");
    }
    await assertRuntimeMatchesArtifact(TOKEN_ADDRESS, "MockERC20");
    const token = await ethers.getContractAt("MockERC20", TOKEN_ADDRESS, admin);
    if ((await token.name()) !== "Nexus Dollar" || (await token.symbol()) !== "nUSD" ||
        (await token.decimals()) !== 18n) {
      throw new DeploymentStepError("Existing MockERC20 metadata verification failed");
    }
    log(step, `Verified artifact-matching token; original transaction ${TOKEN_DEPLOYMENT_TX}`);

    const registryNonce = tokenTransaction.nonce + 1;
    const poolNonce = tokenTransaction.nonce + 2;
    const relayerGrantNonce = tokenTransaction.nonce + 3;
    const registryAddress = getCreateAddress({ from: adminAddress, nonce: registryNonce });
    const poolAddress = getCreateAddress({ from: adminAddress, nonce: poolNonce });
    const registryCode = await ethers.provider.getCode(registryAddress);
    const poolCode = await ethers.provider.getCode(poolAddress);
    if (poolCode !== "0x" && registryCode === "0x") {
      throw new DeploymentStepError("Pool code exists at the expected address but registry code is missing; refusing to continue");
    }

    step = "DecisionRegistry deployment";
    const registryDeployment = await deployAtExpectedAddress(
      "DecisionRegistry",
      adminAddress,
      registryAddress,
      registryNonce,
      tokenReceipt.blockNumber,
      [adminAddress],
    );
    const registry = await ethers.getContractAt("DecisionRegistry", registryAddress, admin);
    const registryAdminRole = await registry.DEFAULT_ADMIN_ROLE();
    if (!await registry.hasRole(registryAdminRole, adminAddress)) {
      throw new DeploymentStepError("Configured deployer does not have DEFAULT_ADMIN_ROLE on DecisionRegistry");
    }

    step = "NexusLendingPool deployment";
    const poolDeployment = await deployAtExpectedAddress(
      "NexusLendingPool",
      adminAddress,
      poolAddress,
      poolNonce,
      tokenReceipt.blockNumber,
      [TOKEN_ADDRESS, registryAddress, COLLATERAL_FACTOR_BPS, adminAddress],
    );
    const pool = await ethers.getContractAt("NexusLendingPool", poolAddress, admin);
    if ((await pool.asset()).toLowerCase() !== TOKEN_ADDRESS.toLowerCase() ||
        (await pool.registry()).toLowerCase() !== registryAddress.toLowerCase() ||
        (await pool.collateralFactorBps()) !== COLLATERAL_FACTOR_BPS) {
      throw new DeploymentStepError("NexusLendingPool configuration verification failed");
    }
    const poolAdminRole = await pool.DEFAULT_ADMIN_ROLE();
    const pauserRole = await pool.PAUSER_ROLE();
    if (!await pool.hasRole(poolAdminRole, adminAddress) ||
        !await pool.hasRole(pauserRole, adminAddress)) {
      throw new DeploymentStepError("Configured deployer is missing NexusLendingPool admin or pauser role");
    }

    step = "RELAYER_ROLE grant";
    const relayerRole = await registry.RELAYER_ROLE();
    let relayerGrantTransactionHash: string | null = null;
    if (await registry.hasRole(relayerRole, relayerAddress)) {
      log(step, `Required role already present for ${relayerAddress}; no transaction needed`);
      const historicalGrant = await findMinedTransactionHash(adminAddress, relayerGrantNonce, tokenReceipt.blockNumber);
      if (historicalGrant) {
        const grantReceipt = await ethers.provider.getTransactionReceipt(historicalGrant.hash);
        const expectedGrantData = registry.interface.encodeFunctionData("grantRole", [relayerRole, relayerAddress]);
        if (historicalGrant.to?.toLowerCase() === registryAddress.toLowerCase() &&
            historicalGrant.data.toLowerCase() === expectedGrantData.toLowerCase() &&
            grantReceipt?.status === 1) {
          relayerGrantTransactionHash = historicalGrant.hash;
        }
      }
    } else {
      await assertNextNonce(relayerGrantNonce, step);
      log(step, `Granting RELAYER_ROLE to ${relayerAddress} with nonce ${relayerGrantNonce}`);
      const grant = await registry.grantRole(relayerRole, relayerAddress, { nonce: relayerGrantNonce });
      relayerGrantTransactionHash = grant.hash;
      log(step, `Transaction submitted: ${grant.hash}`);
      const grantReceipt = await grant.wait();
      if (!grantReceipt || grantReceipt.status !== 1) {
        throw new DeploymentStepError(`RELAYER_ROLE grant transaction did not succeed: ${grant.hash}`);
      }
      log(step, `Confirmed in block ${grantReceipt.blockNumber}`);
    }

    step = "deployment verification";
    log(step, "Checking bytecode, token/pool/registry relationships, and access-control roles");
    await assertRuntimeMatchesArtifact(TOKEN_ADDRESS, "MockERC20");
    await assertRuntimeMatchesArtifact(registryAddress, "DecisionRegistry");
    await assertHasBytecode(poolAddress, "NexusLendingPool");
    if ((await pool.asset()).toLowerCase() !== TOKEN_ADDRESS.toLowerCase() ||
        (await pool.registry()).toLowerCase() !== registryAddress.toLowerCase() ||
        (await pool.collateralFactorBps()) !== COLLATERAL_FACTOR_BPS) {
      throw new DeploymentStepError("NexusLendingPool configuration verification failed");
    }
    const adminRole = await registry.DEFAULT_ADMIN_ROLE();
    if (!await registry.hasRole(adminRole, adminAddress) ||
        !await pool.hasRole(poolAdminRole, adminAddress) ||
        !await pool.hasRole(pauserRole, adminAddress) ||
        !await registry.hasRole(relayerRole, relayerAddress)) {
      throw new DeploymentStepError("Admin, pauser, or relayer role verification failed");
    }
    log(step, "All on-chain verification checks passed");

    console.log(JSON.stringify({
      chainId: Number(network.chainId),
      deployerAdmin: adminAddress,
      relayer: relayerAddress,
      token: TOKEN_ADDRESS,
      tokenTransactionHash: TOKEN_DEPLOYMENT_TX,
      registry: registryAddress,
      registryTransactionHash: registryDeployment.transactionHash,
      pool: poolAddress,
      poolTransactionHash: poolDeployment.transactionHash,
      relayerRoleGrantTransactionHash: relayerGrantTransactionHash,
      collateralFactorBps: COLLATERAL_FACTOR_BPS.toString(),
      verification: "passed",
    }, null, 2));
  } catch (error: unknown) {
    const errorName = error instanceof Error ? error.name : "UnknownError";
    const safeMessage = error instanceof DeploymentStepError ? error.message : `operation failed (${errorName})`;
    console.error(`[${step}] FAILED: ${safeMessage}`);
    process.exitCode = 1;
  }
}

void main();
