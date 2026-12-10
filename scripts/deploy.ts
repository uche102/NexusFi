import { ethers } from "hardhat";

async function main() {
  const [admin] = await ethers.getSigners();
  const token = await (await ethers.getContractFactory("MockERC20")).deploy();
  const registry = await (await ethers.getContractFactory("DecisionRegistry")).deploy(admin.address);
  const pool = await (await ethers.getContractFactory("NexusLendingPool")).deploy(token.target, registry.target, 7500, admin.address);
  const relayer = await registry.RELAYER_ROLE();
  await registry.grantRole(relayer, admin.address);
  await token.mint(admin.address, ethers.parseEther("1000000"));
  console.log(JSON.stringify({ deployer: admin.address, token: token.target, registry: registry.target, pool: pool.target }, null, 2));
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
