import { ethers } from "hardhat";

async function main() {
  const network = await ethers.provider.getNetwork();
  if (network.chainId !== 31337n) throw new Error("Local deployment script requires Hardhat chain ID 31337");
  const [admin] = await ethers.getSigners();
  const token = await (await ethers.getContractFactory("MockERC20")).deploy();
  const registry = await (await ethers.getContractFactory("DecisionRegistry")).deploy(admin.address);
  const pool = await (await ethers.getContractFactory("NexusLendingPool")).deploy(token.target, registry.target, 7500, admin.address);
  const relayerAddress = process.env.RELAYER_ADDRESS ?? admin.address;
  if (!ethers.isAddress(relayerAddress) || relayerAddress === ethers.ZeroAddress) throw new Error("RELAYER_ADDRESS must be a nonzero Ethereum address");
  const relayer = await registry.RELAYER_ROLE();
  const grant = await registry.grantRole(relayer, relayerAddress);
  await grant.wait();
  if (!await registry.hasRole(relayer, relayerAddress)) throw new Error("RELAYER_ROLE grant was not confirmed");
  await token.mint(admin.address, ethers.parseEther("1000000"));
  console.log(JSON.stringify({ deployer: admin.address, relayer: relayerAddress, token: token.target, registry: registry.target, pool: pool.target }, null, 2));
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
