import { BrowserProvider, Contract, JsonRpcProvider, parseEther, formatEther } from "ethers";

// Core ABI matches both the deployed v1 MilestoneCrowdfunding contract on Sepolia
// and the upgraded v2 contract. Optional v2 helpers are kept in v2Abi so the frontend
// gracefully supports both without breaking reads against v1 deployments.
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

export const v2Abi = [
  ...abi,
  "function hasVoted(uint256 id,uint8 milestoneIndex,uint8 attempt,address voter) view returns (bool)",
  "function pendingWithdrawals(address creator) view returns (uint256)",
  "function withdraw()"
];

const address = import.meta.env.VITE_CONTRACT_ADDRESS;

export const SEPOLIA_CHAIN_ID = Number(import.meta.env.VITE_CHAIN_ID || 11155111);
export const SEPOLIA_CHAIN_ID_HEX = `0x${SEPOLIA_CHAIN_ID.toString(16)}`;
export const NETWORK_NAME = import.meta.env.VITE_NETWORK_NAME || "Sepolia";
export const EXPLORER_BASE_URL = "https://sepolia.etherscan.io";

const SEPOLIA_PARAMS = {
  chainId: SEPOLIA_CHAIN_ID_HEX,
  chainName: "Sepolia Test Network",
  nativeCurrency: { name: "Sepolia ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: ["https://ethereum-sepolia-rpc.publicnode.com"],
  blockExplorerUrls: [EXPLORER_BASE_URL]
};

// Track EIP-6963 announced providers so MetaMask is selected even when other
// wallets (e.g. Nightly) overwrite window.ethereum.
const announcedProviders = new Map();
let activeMetaMaskProvider = null;

function recordAnnouncement(event) {
  const detail = event?.detail;
  if (!detail?.info?.uuid || !detail?.provider) return;
  announcedProviders.set(detail.info.uuid, detail);
}

if (typeof window !== "undefined") {
  window.addEventListener("eip6963:announceProvider", recordAnnouncement);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
}

function isExactMetaMaskInfo(info) {
  return info?.rdns?.toLowerCase() === "io.metamask";
}

function isMetaMaskLikeInfo(info) {
  const rdns = info?.rdns?.toLowerCase() || "";
  const name = info?.name?.toLowerCase() || "";
  return rdns.startsWith("io.metamask.") || name === "metamask" || name.includes("metamask");
}

function isNonMetaMaskExtension(provider) {
  return Boolean(
    provider?.isNightly ||
    provider?.isPhantom ||
    provider?.isCoinbaseWallet ||
    provider?.isBraveWallet ||
    provider?.isRabby ||
    provider?.isOkxWallet ||
    provider?.isTrust ||
    provider?.isTrustWallet
  );
}

function pickMetaMaskFromState() {
  const entries = [...announcedProviders.values()];
  const exact = entries.find((e) => isExactMetaMaskInfo(e.info));
  if (exact) return exact.provider;

  const metaMaskLike = entries.find((e) => isMetaMaskLikeInfo(e.info));
  if (metaMaskLike) return metaMaskLike.provider;

  // Fallback only if EIP-6963 did not announce MetaMask (never pick Nightly).
  if (typeof window === "undefined" || !window.ethereum) return null;

  if (Array.isArray(window.ethereum.providers)) {
    const found = window.ethereum.providers.find(
      (p) => p?.isMetaMask && !isNonMetaMaskExtension(p)
    );
    if (found) return found;
  }

  if (window.ethereum.isMetaMask && !isNonMetaMaskExtension(window.ethereum)) {
    return window.ethereum;
  }

  return null;
}

export async function findMetaMaskProvider(waitMs = 300) {
  if (typeof window === "undefined") return null;

  window.dispatchEvent(new Event("eip6963:requestProvider"));
  let found = pickMetaMaskFromState();
  if (found) {
    activeMetaMaskProvider = found;
    return found;
  }

  await new Promise((resolve) => setTimeout(resolve, waitMs));
  found = pickMetaMaskFromState();
  if (found) {
    activeMetaMaskProvider = found;
  }
  return found;
}

export function getActiveMetaMaskProvider() {
  return activeMetaMaskProvider;
}

export function getErrorCode(error) {
  return (
    error?.code ??
    error?.info?.error?.code ??
    error?.error?.code ??
    error?.cause?.code ??
    error?.data?.originalError?.code
  );
}

function normalizeProviderError(error, fallbackMessage) {
  const code = getErrorCode(error);
  if (code === 4001 || code === "ACTION_REJECTED") {
    return new Error("Request rejected in MetaMask. Approve the prompt to continue.");
  }
  if (code === -32002) {
    return new Error("A MetaMask request is already pending. Open the MetaMask extension to approve or reject it.");
  }
  return error instanceof Error ? error : new Error(fallbackMessage);
}

export function hasContractAddress() {
  return Boolean(address && /^0x[a-fA-F0-9]{40}$/.test(address));
}

export function getContractAddress() {
  return address || "";
}

export function assertContractAddress() {
  if (!hasContractAddress()) {
    throw new Error(
      `Deploy MilestoneCrowdfunding to ${NETWORK_NAME} and set VITE_CONTRACT_ADDRESS in crowdfunding-frontend/.env.`
    );
  }
}

export async function ensureSepoliaNetwork(walletProvider = activeMetaMaskProvider) {
  if (!walletProvider) {
    throw new Error("MetaMask is not installed or was not detected. Please install or enable the MetaMask extension.");
  }

  let currentChainId;
  try {
    currentChainId = await walletProvider.request({ method: "eth_chainId" });
  } catch (err) {
    throw normalizeProviderError(err, "Unable to read the active network from MetaMask.");
  }

  if (currentChainId?.toLowerCase() === SEPOLIA_CHAIN_ID_HEX.toLowerCase()) return;

  try {
    await walletProvider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: SEPOLIA_CHAIN_ID_HEX }]
    });
  } catch (err) {
    const code = getErrorCode(err);
    if (code === 4902) {
      try {
        await walletProvider.request({
          method: "wallet_addEthereumChain",
          params: [SEPOLIA_PARAMS]
        });
      } catch (addErr) {
        const addCode = getErrorCode(addErr);
        if (addCode === 4001 || addCode === -32002) {
          throw normalizeProviderError(addErr, `Could not add ${NETWORK_NAME} to MetaMask.`);
        }
        throw new Error(
          `Could not add ${NETWORK_NAME} (Chain ID ${SEPOLIA_CHAIN_ID}) to MetaMask. Please add it manually and try again.`
        );
      }
    } else if (code === 4001 || code === -32002) {
      throw normalizeProviderError(err, `Please switch MetaMask to ${NETWORK_NAME} (Chain ID ${SEPOLIA_CHAIN_ID}).`);
    } else {
      throw new Error(`Please switch MetaMask to ${NETWORK_NAME} (Chain ID ${SEPOLIA_CHAIN_ID}).`);
    }
  }

  const verifiedChainId = await walletProvider.request({ method: "eth_chainId" });
  if (verifiedChainId?.toLowerCase() !== SEPOLIA_CHAIN_ID_HEX.toLowerCase()) {
    throw new Error(`Please switch MetaMask to ${NETWORK_NAME} (Chain ID ${SEPOLIA_CHAIN_ID}).`);
  }
}

export async function createSignedSession(walletProvider = activeMetaMaskProvider) {
  assertContractAddress();
  if (!walletProvider) {
    throw new Error("MetaMask is not installed or was not detected. Please install or enable the MetaMask extension.");
  }
  const provider = new BrowserProvider(walletProvider);
  const signer = await provider.getSigner();
  const contract = new Contract(address, v2Abi, signer);
  const account = await signer.getAddress();
  return { provider, signer, contract, account, walletProvider };
}

// Silent auto-reconnect using eth_accounts (never triggers a MetaMask popup).
export async function getAuthorizedSession() {
  if (!hasContractAddress()) return null;
  const walletProvider = await findMetaMaskProvider(250);
  if (!walletProvider) return null;

  let accounts;
  try {
    accounts = await walletProvider.request({ method: "eth_accounts" });
  } catch {
    return null;
  }

  if (!Array.isArray(accounts) || !accounts.length) return null;

  let chainId;
  try {
    chainId = await walletProvider.request({ method: "eth_chainId" });
  } catch {
    return null;
  }

  const onSepolia = chainId?.toLowerCase() === SEPOLIA_CHAIN_ID_HEX.toLowerCase();
  if (!onSepolia) {
    return {
      walletProvider,
      account: accounts[0],
      contract: null,
      wrongNetwork: true
    };
  }

  const session = await createSignedSession(walletProvider);
  return { ...session, wrongNetwork: false };
}

export async function connectWallet() {
  assertContractAddress();

  const walletProvider = await findMetaMaskProvider();
  if (!walletProvider) {
    throw new Error(
      "MetaMask is not installed or was not detected. Please install or enable the MetaMask extension (Nightly is ignored) and refresh the page."
    );
  }

  let accounts;
  try {
    accounts = await walletProvider.request({ method: "eth_requestAccounts" });
  } catch (err) {
    throw normalizeProviderError(err, "MetaMask connection request failed.");
  }

  if (!Array.isArray(accounts) || !accounts.length) {
    throw new Error("No MetaMask account was selected. Please unlock MetaMask and select an account.");
  }

  await ensureSepoliaNetwork(walletProvider);
  activeMetaMaskProvider = walletProvider;

  return createSignedSession(walletProvider);
}

const readProvider = new JsonRpcProvider(SEPOLIA_PARAMS.rpcUrls[0]);

export function readContract() {
  assertContractAddress();
  return new Contract(address, v2Abi, readProvider);
}

export async function getAccountBalance(account, walletProvider = null) {
  if (!account) return "0";
  try {
    if (walletProvider) {
      const provider = new BrowserProvider(walletProvider);
      return formatEther(await provider.getBalance(account));
    }
    return formatEther(await readProvider.getBalance(account));
  } catch {
    return null;
  }
}

// Graceful optional v2 read: returns boolean when contract supports hasVoted, or null on v1 deployments.
export async function checkHasVoted(id, milestoneIndex, attempt, voter, activeContract = null) {
  if (!voter || attempt <= 0) return null;
  try {
    const target = activeContract || readContract();
    return Boolean(await target.hasVoted(id, milestoneIndex, attempt, voter));
  } catch {
    return null;
  }
}

// Graceful optional v2 read: returns pending withdrawal bigint, or null when v1 contract lacks it.
export async function getPendingWithdrawal(account, activeContract = null) {
  if (!account) return null;
  try {
    const target = activeContract || readContract();
    return await target.pendingWithdrawals(account);
  } catch {
    return null;
  }
}

export const eth = (value) => formatEther(value ?? 0n);
export const toWei = (value) => parseEther(String(value));
