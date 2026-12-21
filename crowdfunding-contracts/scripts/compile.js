import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import solc from "solc";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const contractPath = path.join(rootDir, "contracts", "MilestoneCrowdfunding.sol");
const artifactsDir = path.join(rootDir, "artifacts");

const source = fs.readFileSync(contractPath, "utf8");

const input = {
  language: "Solidity",
  sources: {
    "MilestoneCrowdfunding.sol": { content: source }
  },
  settings: {
    evmVersion: "paris",
    optimizer: { enabled: true, runs: 200 },
    outputSelection: {
      "*": {
        "*": ["abi", "evm.bytecode.object"]
      }
    }
  }
};

const output = JSON.parse(solc.compile(JSON.stringify(input)));

if (output.errors) {
  const errors = output.errors.filter((e) => e.severity === "error");
  for (const err of output.errors) {
    console.error(err.formattedMessage);
  }
  if (errors.length > 0) {
    process.exit(1);
  }
}

const contract = output.contracts["MilestoneCrowdfunding.sol"]["MilestoneCrowdfunding"];
if (!contract || !contract.evm?.bytecode?.object) {
  throw new Error("Compilation did not produce bytecode for MilestoneCrowdfunding.");
}

fs.mkdirSync(artifactsDir, { recursive: true });
const artifact = {
  contractName: "MilestoneCrowdfunding",
  compiler: solc.version(),
  abi: contract.abi,
  bytecode: `0x${contract.evm.bytecode.object}`
};

const outPath = path.join(artifactsDir, "MilestoneCrowdfunding.json");
fs.writeFileSync(outPath, JSON.stringify(artifact, null, 2));
console.log(`Compiled MilestoneCrowdfunding -> ${outPath}`);
