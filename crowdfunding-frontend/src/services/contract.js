import { BrowserProvider, Contract, JsonRpcProvider, parseEther, formatEther } from "ethers";

// ABI follows the Campaign and Milestone structures and function signatures
// described in the project report. For deployment, the safest option is to
// replace this with the ABI from your compiled MilestoneCrowdfunding artifact.
export const abi = [
  "function campaignCount() view returns (uint256)",
  "function createCampaign(string title,string description,uint256 goal,uint256 durationDays,string[] msTitles,uint8[] msPercents) returns (uint256)",
  "function contribute(uint256 id) payable",
  "function finalizeCampaign(uint256 id)",
  "function cancelCampaign(uint256 id)",
  "function submitMilestone(uint256 id,string proofURI)",
  "function vote(uint256 id,bool approve)",
  "function resolveMilestone(uint256 id)",
  "function refund(uint256 id)",
  "function contributions(uint256 id,address backer) view returns (uint256)",
  "function getCampaign(uint256 id) view returns (tuple(address creator,string title,string description,uint256 goal,uint64 deadline,uint256 raised,uint256 released,uint8 status,uint8 currentMilestone,uint8 milestoneCount))",
  "function getMilestones(uint256 id) view returns (tuple(string title,uint8 percent,uint8 status,string proofURI,uint64 voteEnd,uint256 yesWeight,uint256 noWeight,uint8 attempts)[])"
];

const address = import.meta.env.VITE_CONTRACT_ADDRESS;

export const SEPOLIA_CHAIN_ID = Number(import.meta.env.VITE_CHAIN_ID || 11155111);
export const SEPOLIA_CHAIN_ID_HEX = `0x${SEPOLIA_CHAIN_ID.toString(16)}`;
export const NETWORK_NAME = import.meta.env.VITE_NETWORK_NAME || "Sepolia";

const SEPOLIA_PARAMS = {
  chainId: SEPOLIA_CHAIN_ID_HEX,
  chainName: "Sepolia Test Network",
  nativeCurrency: { name: "Sepolia ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: ["https://ethereum-sepolia-rpc.publicnode.com"],
  blockExplorerUrls: ["https://sepolia.etherscan.io"]
};

export async function ensureSepoliaNetwork() {
  if (!window.ethereum) throw new Error("MetaMask is not installed. Please install the MetaMask extension.");
  const currentChainId = await window.ethereum.request({ method: "eth_chainId" });
  if (currentChainId?.toLowerCase() === SEPOLIA_CHAIN_ID_HEX.toLowerCase()) return;

  try {
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: SEPOLIA_CHAIN_ID_HEX }]
    });
  } catch (err) {
    // 4902 = chain has not been added to MetaMask yet
    if (err?.code === 4902) {
      await window.ethereum.request({
        method: "wallet_addEthereumChain",
        params: [SEPOLIA_PARAMS]
      });
    } else {
      throw new Error(`Please switch MetaMask to ${NETWORK_NAME} (Chain ID ${SEPOLIA_CHAIN_ID}).`);
    }
  }
}

export async function connectWallet() {
  if (!window.ethereum) throw new Error("MetaMask is not installed. Please install the MetaMask extension.");
  if (!address || !/^0x[a-fA-F0-9]{40}$/.test(address)) {
    throw new Error(
      `Deploy MilestoneCrowdfunding to ${NETWORK_NAME} and set VITE_CONTRACT_ADDRESS in crowdfunding-frontend/.env.`
    );
  }
  await ensureSepoliaNetwork();
  const provider = new BrowserProvider(window.ethereum);
  await provider.send("eth_requestAccounts", []);
  const signer = await provider.getSigner();
  const contract = new Contract(address, abi, signer);
  return { provider, signer, contract, account: await signer.getAddress() };
}

const readProvider = new JsonRpcProvider(SEPOLIA_PARAMS.rpcUrls[0]);

export function readContract() {
  if (!address || !/^0x[a-fA-F0-9]{40}$/.test(address)) {
    throw new Error(`Set VITE_CONTRACT_ADDRESS for ${NETWORK_NAME} in crowdfunding-frontend/.env first.`);
  }
  return new Contract(address, abi, readProvider);
}

export const eth = (value) => formatEther(value ?? 0n);
export const toWei = (value) => parseEther(String(value));
