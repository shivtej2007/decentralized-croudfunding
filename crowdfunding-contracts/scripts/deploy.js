import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ContractFactory, JsonRpcProvider, Wallet, formatEther } from "ethers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const envPath = path.join(rootDir, ".env");
const artifactPath = path.join(rootDir, "artifacts", "MilestoneCrowdfunding.json");
const deploymentPath = path.join(rootDir, "artifacts", "deployment.json");
const SEPOLIA_CHAIN_ID = 11155111n;

// Minimal .env loader (no extra dependency needed; never overrides existing env vars)
if (fs.existsSync(envPath)) {
  for (const rawLine of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!(key in process.env)) process.env[key] = val;
  }
}

const rpcUrl = process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";
const privateKey = process.env.DEPLOYER_PRIVATE_KEY;

if (!privateKey || !/^0x[a-fA-F0-9]{64}$/.test(privateKey)) {
  throw new Error(
    "Set DEPLOYER_PRIVATE_KEY (0x + 64 hex chars) in crowdfunding-contracts/.env before deploying to Sepolia. Never put this key in crowdfunding-frontend/.env."
  );
}

if (!fs.existsSync(artifactPath)) {
  throw new Error("Compiled artifact missing. Run `npm run compile` first.");
}

const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
const provider = new JsonRpcProvider(rpcUrl);
const network = await provider.getNetwork();

if (network.chainId !== SEPOLIA_CHAIN_ID) {
  throw new Error(
    `Connected RPC is on chain ID ${network.chainId}, expected Sepolia (${SEPOLIA_CHAIN_ID}). Check SEPOLIA_RPC_URL in crowdfunding-contracts/.env.`
  );
}

const wallet = new Wallet(privateKey, provider);
const balance = await provider.getBalance(wallet.address);

if (balance === 0n) {
  throw new Error(
    `Deployer ${wallet.address} has 0 Sepolia ETH. Fund it from a Sepolia faucet (e.g. Google Cloud Web3 or Alchemy Sepolia faucet) and retry.`
  );
}

console.log(`Deploying MilestoneCrowdfunding to Sepolia from ${wallet.address} (balance: ${formatEther(balance)} ETH)...`);
const factory = new ContractFactory(artifact.abi, artifact.bytecode, wallet);
const contract = await factory.deploy();
await contract.waitForDeployment();

const address = await contract.getAddress();
const count = await contract.campaignCount();

const deployment = {
  contractName: "MilestoneCrowdfunding",
  network: "sepolia",
  chainId: Number(network.chainId),
  address,
  deployer: wallet.address,
  explorerUrl: `https://sepolia.etherscan.io/address/${address}`,
  initialCampaignCount: Number(count),
  deployedAt: new Date().toISOString()
};

fs.writeFileSync(deploymentPath, JSON.stringify(deployment, null, 2));

console.log("Deployed MilestoneCrowdfunding to Sepolia!");
console.log(`  Address:   ${address}`);
console.log(`  Explorer:  ${deployment.explorerUrl}`);
console.log(`  Chain ID:  ${network.chainId}`);
console.log(`  Campaigns: ${count}`);
console.log("\nNext step: set this in crowdfunding-frontend/.env:");
console.log(`  VITE_CONTRACT_ADDRESS=${address}`);
