import { EXPLORER_BASE_URL, getErrorCode, NETWORK_NAME, SEPOLIA_CHAIN_ID } from "../services/contract";

export const campaignStates = ["Active", "Funded", "Failed", "Halted", "Completed"];
export const milestoneStates = ["Pending", "Under Vote", "Rejected", "Released"];

export function shortAddress(value = "") {
  return value ? `${value.slice(0, 6)}...${value.slice(-4)}` : "";
}

export function dateText(seconds) {
  return new Date(Number(seconds) * 1000).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric"
  });
}

export function dateTimeText(seconds) {
  return new Date(Number(seconds) * 1000).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

export function formatCountdown(targetSeconds, nowMs = Date.now()) {
  const diffSec = Math.floor(Number(targetSeconds) - nowMs / 1000);
  if (diffSec <= 0) return "Ended";
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (days > 0) return `${days}d ${hours}h left`;
  if (hours > 0) return `${hours}h ${mins}m left`;
  if (mins > 0) return `${mins}m ${secs}s left`;
  return `${secs}s left`;
}

export function formatEthDisplay(value, maxDecimals = 4) {
  const num = Number(value);
  if (!Number.isFinite(num) || num === 0) return "0";
  if (num < 0.0001) return "<0.0001";
  return Number(num.toFixed(maxDecimals)).toString();
}

export function calcProgressPercent(raised = 0n, goal = 0n) {
  if (!goal || goal <= 0n) return 0;
  return Math.min(100, Number((raised * 10000n) / goal) / 100);
}

export function explorerAddressUrl(address) {
  return `${EXPLORER_BASE_URL}/address/${address}`;
}

export function explorerTxUrl(hash) {
  return `${EXPLORER_BASE_URL}/tx/${hash}`;
}

// Strict sanitization for on-chain proofURI values to prevent javascript:/data: phishing & XSS.
export function sanitizeProofUrl(raw = "") {
  const trimmed = String(raw).trim();
  if (!trimmed) return null;

  if (/^ipfs:\/\/[a-zA-Z0-9][a-zA-Z0-9._\-\/]*$/i.test(trimmed)) {
    const cidPath = trimmed.slice("ipfs://".length).replace(/^ipfs\//i, "");
    return `https://ipfs.io/ipfs/${cidPath}`;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function isValidProofInput(raw = "") {
  return Boolean(sanitizeProofUrl(raw));
}

const CARD_THEMES = [
  { bg: "linear-gradient(135deg, #d7f3e4 0%, #c8e5f7 100%)", accent: "#1e6f50", label: "Community" },
  { bg: "linear-gradient(135deg, #e0e7ff 0%, #d8f3ec 100%)", accent: "#3949ab", label: "Innovation" },
  { bg: "linear-gradient(135deg, #fef3c7 0%, #d9f2e6 100%)", accent: "#925c0e", label: "Impact" },
  { bg: "linear-gradient(135deg, #dbeafe 0%, #ede9fe 100%)", accent: "#4355b9", label: "Builder" },
  { bg: "linear-gradient(135deg, #d1fae5 0%, #cffafe 100%)", accent: "#0f766e", label: "Sustainability" },
  { bg: "linear-gradient(135deg, #fae8ff 0%, #dbeafe 100%)", accent: "#7e3af2", label: "Open Source" }
];

export function getCampaignBanner(campaign) {
  const seed = Number(campaign?.id || 0) + (campaign?.title?.length || 0);
  return CARD_THEMES[Math.abs(seed) % CARD_THEMES.length];
}

export function errorText(error) {
  const code = getErrorCode(error);
  if (code === 4001 || code === "ACTION_REJECTED") {
    return "Request rejected in MetaMask. Approve the prompt to continue.";
  }
  if (code === -32002) {
    return "A MetaMask request is already pending. Open the MetaMask extension to approve or reject it.";
  }
  const raw =
    error?.shortMessage ||
    error?.reason ||
    error?.info?.error?.message ||
    error?.message ||
    "Something went wrong.";
  if (/OutOfFunds|INSUFFICIENT_FUNDS|insufficient funds/i.test(raw)) {
    return "Insufficient test ETH in the connected MetaMask account to cover the transaction value and gas. Try a smaller ETH amount, switch to a funded account, or get test ETH from a Sepolia faucet.";
  }
  if (/network changed/i.test(raw)) {
    return `MetaMask network changed. Please stay on ${NETWORK_NAME} (Chain ID ${SEPOLIA_CHAIN_ID}) and try again.`;
  }
  return raw;
}

export async function copyToClipboard(text) {
  if (!text) return false;
  if (navigator?.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "absolute";
    el.style.left = "-9999px";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}
