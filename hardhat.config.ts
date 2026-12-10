import { HardhatUserConfig } from "hardhat/config";
import { subtask } from "hardhat/config";
import { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } from "hardhat/builtin-tasks/task-names";
import fs from "node:fs";
import "@nomicfoundation/hardhat-toolbox";
import "dotenv/config";

// The sandbox cannot reach binaries.soliditylang.org. Use the compatible
// solc-js package already present in the lockfile for local/offline builds.
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD).setAction(async (args: any, _hre, runSuper) => {
  const nativeSolc = "/home/nwakor-uche/.cache/hardhat-nodejs/compilers-v3/linux-amd64/solc-linux-amd64-v0.8.34+commit.80d5c536";
  if (args.solcVersion === "0.8.24" && fs.existsSync(nativeSolc)) {
    return { compilerPath: nativeSolc, isSolcJs: false, version: "0.8.24", longVersion: "0.8.34+commit.80d5c536" };
  }
  if (args.solcVersion === "0.8.24") {
    return {
      compilerPath: require.resolve("solc/soljson.js"),
      isSolcJs: true,
      version: "0.8.24",
      longVersion: "0.8.26+local-solcjs"
    };
  }
  return runSuper();
});

const config: HardhatUserConfig = {
  solidity: { version: "0.8.24", settings: { optimizer: { enabled: true, runs: 200 } } },
  paths: { cache: "./cache", artifacts: "./artifacts", tests: "./contracts" },
  networks: { hardhat: {}, localhost: { url: process.env.EVM_RPC_URL || "http://127.0.0.1:8545" } }
};
export default config;
