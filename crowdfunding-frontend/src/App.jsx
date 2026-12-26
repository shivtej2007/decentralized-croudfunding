import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CampaignCategoryIcon,
  CheckIcon,
  ClockIcon,
  CloseIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileCheckIcon,
  LayersIcon,
  LogOutIcon,
  MoonIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  ShieldCheckIcon,
  SunIcon,
  VoteIcon,
  WalletIcon
} from "./components/Icons";
import {
  checkHasVoted,
  connectWallet,
  createSignedSession,
  ensureSepoliaNetwork,
  eth,
  getAccountBalance,
  getAuthorizedSession,
  getContractAddress,
  getPendingWithdrawal,
  NETWORK_NAME,
  readContract,
  runWithReadFallback,
  SEPOLIA_CHAIN_ID,
  SEPOLIA_CHAIN_ID_HEX,
  toWei
} from "./services/contract";
import {
  calcProgressPercent,
  campaignStates,
  copyToClipboard,
  dateText,
  dateTimeText,
  errorText,
  explorerAddressUrl,
  explorerTxUrl,
  formatCountdown,
  formatEthDisplay,
  getCampaignBanner,
  isValidProofInput,
  milestoneStates,
  sanitizeProofUrl,
  shortAddress
} from "./utils/format";

const FILTER_OPTIONS = [
  { key: "all", label: "All" },
  { key: "0", label: "Active" },
  { key: "1", label: "Funded" },
  { key: "3", label: "Halted" },
  { key: "4", label: "Completed" },
  { key: "2", label: "Failed" }
];

function parseCampaignIdFromHash() {
  if (typeof window === "undefined") return null;
  const match = window.location.hash.match(/^#\/campaign\/(\d+)$/);
  return match ? Number(match[1]) : null;
}

function getInitialTheme() {
  if (typeof window === "undefined") return "light";
  const saved = window.localStorage.getItem("mf-theme");
  if (saved === "dark" || saved === "light") return saved;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function AddressChip({ address, label }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    const ok = await copyToClipboard(address);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  }

  return (
    <span className="address-chip">
      <span>{label || shortAddress(address)}</span>
      <button
        type="button"
        className="icon-btn-inline"
        onClick={handleCopy}
        aria-label={copied ? "Address copied" : `Copy address ${address}`}
        title={copied ? "Copied!" : "Copy address"}
      >
        {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
      </button>
      <a
        href={explorerAddressUrl(address)}
        target="_blank"
        rel="noopener noreferrer"
        className="icon-btn-inline"
        aria-label={`View ${address} on Etherscan`}
        title="View on Sepolia Etherscan"
      >
        <ExternalLinkIcon size={13} />
      </a>
    </span>
  );
}

export default function App() {
  const [theme, setTheme] = useState(getInitialTheme);
  const [walletProvider, setWalletProvider] = useState(null);
  const [contract, setContract] = useState(null);
  const [account, setAccount] = useState("");
  const [balance, setBalance] = useState(null);
  const [wrongNetwork, setWrongNetwork] = useState(false);
  const [campaigns, setCampaigns] = useState([]);
  const [loadingCampaigns, setLoadingCampaigns] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedId, setSelectedId] = useState(parseCampaignIdFromHash);
  const [busy, setBusy] = useState(false);
  const [txState, setTxState] = useState(null); // { status: "pending" | "confirmed", label, hash }
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [amount, setAmount] = useState("");
  const [proof, setProof] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sortBy, setSortBy] = useState("newest");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pendingWithdrawal, setPendingWithdrawal] = useState(null);

  const contractAddress = getContractAddress();
  const contractRef = useRef(null);
  const refreshSeqRef = useRef(0);
  const hasLoadedOnceRef = useRef(false);

  useEffect(() => {
    contractRef.current = contract;
  }, [contract]);

  // Apply and persist theme
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem("mf-theme", theme);
  }, [theme]);

  // Tick every 1s on Campaign Detail view (for live countdowns), every 15s on grid view
  useEffect(() => {
    const intervalMs = selectedId != null ? 1000 : 15000;
    const id = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [selectedId]);

  // Hash routing listener for shareable campaign URLs & browser Back/Forward
  useEffect(() => {
    const handleHashChange = () => {
      setSelectedId(parseCampaignIdFromHash());
      setShowCreate(false);
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, []);

  const openCampaign = useCallback((id) => {
    setShowCreate(false);
    window.location.hash = `#/campaign/${id}`;
    setSelectedId(id);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const closeCampaign = useCallback(() => {
    setShowCreate(false);
    if (window.location.hash) {
      window.location.hash = "#/";
    }
    setSelectedId(null);
  }, []);

  const closeCreateModal = useCallback(() => {
    setShowCreate(false);
  }, []);

  const refreshBalance = useCallback(async (addr, provider = null) => {
    if (!addr) {
      setBalance(null);
      return;
    }
    const bal = await getAccountBalance(addr, provider);
    setBalance(bal);
  }, []);

  // Stable refresh callback (zero dependency on `contract` state!) to prevent infinite loops.
  // Uses sequence counter so stale overlapping responses never overwrite newer state.
  // Keeps existing campaign cards visible during manual refreshes instead of blinking skeletons.
  const refresh = useCallback(async (activeContract = null, { isInitial = false } = {}) => {
    const seq = ++refreshSeqRef.current;
    if (isInitial && !hasLoadedOnceRef.current) {
      setLoadingCampaigns(true);
    } else {
      setRefreshing(true);
    }

    const fetchFromContract = async (target) => {
      const count = Number(await target.campaignCount());
      const ids = Array.from({ length: count }, (_, i) => i);
      const rows = await Promise.all(
        ids.map(async (id) => {
          const [c, milestones] = await Promise.all([
            target.getCampaign(id),
            target.getMilestones(id)
          ]);
          return {
            id,
            creator: c[0],
            title: c[1],
            description: c[2],
            goal: c[3],
            deadline: c[4],
            raised: c[5],
            released: c[6],
            status: Number(c[7]),
            currentMilestone: Number(c[8]),
            milestoneCount: Number(c[9]),
            milestones: milestones.map((m) => ({
              title: m[0],
              percent: Number(m[1]),
              status: Number(m[2]),
              proofURI: m[3],
              voteEnd: m[4],
              yesWeight: m[5],
              noWeight: m[6],
              attempts: Number(m[7])
            }))
          };
        })
      );
      return rows.reverse();
    };

    try {
      const target = activeContract || contractRef.current;
      const rows = target
        ? await fetchFromContract(target)
        : await runWithReadFallback(fetchFromContract);

      if (seq !== refreshSeqRef.current) return;
      hasLoadedOnceRef.current = true;
      setCampaigns(rows);
    } finally {
      if (seq === refreshSeqRef.current) {
        setLoadingCampaigns(false);
        setRefreshing(false);
      }
    }
  }, []);

  // Run initial load + silent wallet auto-reconnect EXACTLY ONCE on mount.
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await refresh(null, { isInitial: true });
      } catch (e) {
        if (active) {
          setLoadingCampaigns(false);
          setRefreshing(false);
          setError(errorText(e));
        }
      }

      if (window.localStorage.getItem("mf-disconnected") === "1") return;

      try {
        const session = await getAuthorizedSession();
        if (!active || !session) return;
        setWalletProvider(session.walletProvider);
        setAccount(session.account);
        setWrongNetwork(Boolean(session.wrongNetwork));
        if (session.contract && !session.wrongNetwork) {
          setContract(session.contract);
          contractRef.current = session.contract;
          await refreshBalance(session.account, session.walletProvider);
        } else {
          setContract(null);
          contractRef.current = null;
          setBalance(null);
        }
      } catch {
        // Silent auto-reconnect should never interrupt browsing
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Check creator pull-payment withdrawal balance if contract supports v2 ABI
  useEffect(() => {
    let live = true;
    (async () => {
      if (!account) {
        if (live) setPendingWithdrawal(null);
        return;
      }
      const pending = await getPendingWithdrawal(account, contract);
      if (live) setPendingWithdrawal(pending);
    })();
    return () => {
      live = false;
    };
  }, [account, contract, campaigns]);

  // React to MetaMask account and network changes
  useEffect(() => {
    if (!walletProvider || typeof walletProvider.on !== "function") return;

    const handleAccountsChanged = async (accounts) => {
      if (!Array.isArray(accounts) || !accounts.length) {
        setAccount("");
        setBalance(null);
        setContract(null);
        contractRef.current = null;
        setWrongNetwork(false);
        setPendingWithdrawal(null);
        setNotice("Wallet disconnected.");
        return;
      }

      try {
        const chainId = await walletProvider.request({ method: "eth_chainId" });
        const onSepolia = chainId?.toLowerCase() === SEPOLIA_CHAIN_ID_HEX.toLowerCase();
        setAccount(accounts[0]);
        setWrongNetwork(!onSepolia);
        if (onSepolia) {
          const session = await createSignedSession(walletProvider);
          setContract(session.contract);
          contractRef.current = session.contract;
          setAccount(session.account);
          setError("");
          await Promise.all([
            refresh(session.contract),
            refreshBalance(session.account, walletProvider)
          ]);
          setNotice(`Switched to account ${shortAddress(session.account)}.`);
        } else {
          setContract(null);
          contractRef.current = null;
          setBalance(null);
          setError(`Wrong network selected. Switch to ${NETWORK_NAME} (Chain ID ${SEPOLIA_CHAIN_ID}).`);
        }
      } catch (e) {
        setError(errorText(e));
      }
    };

    const handleChainChanged = async (chainId) => {
      const onSepolia = chainId?.toLowerCase() === SEPOLIA_CHAIN_ID_HEX.toLowerCase();
      setWrongNetwork(!onSepolia);

      if (!onSepolia) {
        setContract(null);
        contractRef.current = null;
        setBalance(null);
        setNotice("");
        setError(`Wrong network selected. Switch to ${NETWORK_NAME} (Chain ID ${SEPOLIA_CHAIN_ID}).`);
        return;
      }

      try {
        const accounts = await walletProvider.request({ method: "eth_accounts" });
        if (Array.isArray(accounts) && accounts.length) {
          const session = await createSignedSession(walletProvider);
          setContract(session.contract);
          contractRef.current = session.contract;
          setAccount(session.account);
          setError("");
          await Promise.all([
            refresh(session.contract),
            refreshBalance(session.account, walletProvider)
          ]);
          setNotice(`Connected to ${NETWORK_NAME} (Chain ID ${SEPOLIA_CHAIN_ID}).`);
        } else {
          setAccount("");
          setBalance(null);
          setContract(null);
          contractRef.current = null;
          setError("");
        }
      } catch (e) {
        setError(errorText(e));
      }
    };

    walletProvider.on("accountsChanged", handleAccountsChanged);
    walletProvider.on("chainChanged", handleChainChanged);

    return () => {
      if (typeof walletProvider.removeListener === "function") {
        walletProvider.removeListener("accountsChanged", handleAccountsChanged);
        walletProvider.removeListener("chainChanged", handleChainChanged);
      }
    };
  }, [walletProvider, refresh, refreshBalance]);

  async function connect() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await connectWallet();
      window.localStorage.removeItem("mf-disconnected");
      setWalletProvider(result.walletProvider);
      setContract(result.contract);
      contractRef.current = result.contract;
      setAccount(result.account);
      setWrongNetwork(false);
      await refreshBalance(result.account, result.walletProvider);
      setNotice(`Wallet connected on ${NETWORK_NAME} (${shortAddress(result.account)}).`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function disconnect() {
    window.localStorage.setItem("mf-disconnected", "1");
    setAccount("");
    setBalance(null);
    setContract(null);
    contractRef.current = null;
    setWalletProvider(null);
    setWrongNetwork(false);
    setPendingWithdrawal(null);
    setNotice("Wallet disconnected from MilestoneFund. (You can also revoke access in MetaMask.)");
  }

  async function runTransaction(label, action) {
    setBusy(true);
    setError("");
    setNotice("");
    setTxState(null);
    try {
      let active = contract;
      let providerToUse = walletProvider;
      let activeAccount = account;

      if (!providerToUse || !activeAccount || !active || wrongNetwork) {
        const connected =
          providerToUse && activeAccount
            ? await (async () => {
                await ensureSepoliaNetwork(providerToUse);
                return createSignedSession(providerToUse);
              })()
            : await connectWallet();
        providerToUse = connected.walletProvider;
        active = connected.contract;
        activeAccount = connected.account;
        window.localStorage.removeItem("mf-disconnected");
        setWalletProvider(connected.walletProvider);
        setContract(connected.contract);
        contractRef.current = connected.contract;
        setAccount(connected.account);
        setWrongNetwork(false);
      } else {
        await ensureSepoliaNetwork(providerToUse);
      }

      const tx = await action(active);
      setTxState({ status: "pending", label, hash: tx.hash });
      await tx.wait();
      await Promise.all([refresh(active), refreshBalance(activeAccount, providerToUse)]);
      setTxState({ status: "confirmed", label, hash: tx.hash });
      return true;
    } catch (e) {
      setTxState(null);
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function createCampaign(event) {
    event.preventDefault();
    const formEl = event.currentTarget;
    setError("");
    setNotice("");
    try {
      const form = new FormData(formEl);
      const titles = form.getAll("milestoneTitle").map((x) => String(x).trim());
      const percents = form.getAll("milestonePercent").map((x) => Number(x));
      if (
        !titles.length ||
        titles.length > 10 ||
        titles.some((x) => !x) ||
        percents.some((x) => !Number.isInteger(x) || x <= 0) ||
        percents.reduce((a, b) => a + b, 0) !== 100
      ) {
        setError("Add 1–10 milestones. Each percentage must be positive and all percentages must total 100.");
        return;
      }
      const title = String(form.get("title") || "").trim();
      const description = String(form.get("description") || "").trim();
      const goal = String(form.get("goal") || "").trim();
      const days = Number(form.get("days"));
      if (!title || !goal || Number(goal) <= 0 || !Number.isInteger(days) || days < 1 || days > 365) {
        setError("Enter a title, a goal greater than zero, and a duration from 1 to 365 days.");
        return;
      }
      const goalWei = toWei(goal);
      const ok = await runTransaction("Campaign creation", async (c) =>
        c.createCampaign(title, description, goalWei, days, titles, percents)
      );
      if (ok) {
        formEl?.reset();
        setShowCreate(false);
      }
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function fund(id) {
    setError("");
    setNotice("");
    if (!amount || Number(amount) <= 0) {
      setError("Enter a valid ETH amount greater than 0.");
      return;
    }
    try {
      const valueWei = toWei(amount);
      const ok = await runTransaction("Contribution", (c) => c.contribute(id, { value: valueWei }));
      if (ok) setAmount("");
    } catch (e) {
      setError(errorText(e));
    }
  }

  const detail = useMemo(
    () => (selectedId == null ? null : campaigns.find((c) => c.id === selectedId) || null),
    [campaigns, selectedId]
  );

  // Live stats computed from on-chain data
  const stats = useMemo(() => {
    let activeCount = 0;
    let totalRaised = 0n;
    let totalReleased = 0n;
    for (const c of campaigns) {
      if (c.status === 0) activeCount += 1;
      totalRaised += c.raised || 0n;
      totalReleased += c.released || 0n;
    }
    return {
      total: campaigns.length,
      active: activeCount,
      raised: formatEthDisplay(eth(totalRaised)),
      released: formatEthDisplay(eth(totalReleased))
    };
  }, [campaigns]);

  // Counts per filter chip
  const statusCounts = useMemo(() => {
    const counts = { all: campaigns.length, 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 };
    for (const c of campaigns) {
      counts[c.status] = (counts[c.status] || 0) + 1;
    }
    return counts;
  }, [campaigns]);

  // Filtered and sorted campaigns
  const visibleCampaigns = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = campaigns.filter((c) => {
      if (statusFilter !== "all" && String(c.status) !== statusFilter) return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        (c.description || "").toLowerCase().includes(q) ||
        `#${c.id}` === q ||
        c.creator.toLowerCase().includes(q)
      );
    });
    return [...filtered].sort((a, b) => {
      if (sortBy === "mostFunded") {
        if (b.raised === a.raised) return b.id - a.id;
        return b.raised > a.raised ? 1 : -1;
      }
      if (sortBy === "endingSoon") {
        const aEnded = Number(a.deadline) * 1000 < nowMs;
        const bEnded = Number(b.deadline) * 1000 < nowMs;
        if (aEnded !== bEnded) return aEnded ? 1 : -1;
        return Number(a.deadline) - Number(b.deadline);
      }
      return b.id - a.id;
    });
  }, [campaigns, searchQuery, statusFilter, sortBy, nowMs]);

  const activeFilterLabel =
    statusFilter === "all"
      ? "All campaigns"
      : `${FILTER_OPTIONS.find((f) => f.key === statusFilter)?.label || ""} campaigns`;

  const isConnected = Boolean(account && !wrongNetwork && contract);

  return (
    <div className="app-shell">
      <header className="topbar">
        <button type="button" className="brand" onClick={closeCampaign}>
          <span className="brand-mark">M</span>
          <span className="brand-text">MilestoneFund</span>
        </button>

        <nav aria-label="Primary navigation">
          <button
            type="button"
            className={selectedId == null ? "nav-active" : ""}
            onClick={closeCampaign}
          >
            Campaigns
          </button>
          <button type="button" onClick={() => setShowCreate(true)}>
            Create Campaign
          </button>
        </nav>

        <div className="topbar-right">
          <span className={`network-badge ${wrongNetwork ? "network-bad" : ""}`}>
            <span className="network-dot" />
            {wrongNetwork ? "Wrong network" : NETWORK_NAME}
          </span>

          <button
            type="button"
            className="theme-btn"
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          >
            {theme === "dark" ? <SunIcon size={16} /> : <MoonIcon size={16} />}
          </button>

          {account ? (
            <div className="wallet-group">
              <button
                type="button"
                className="wallet-btn connected"
                onClick={connect}
                disabled={busy}
                title={account}
              >
                <WalletIcon size={15} />
                <span>
                  {wrongNetwork
                    ? `Switch to ${NETWORK_NAME}`
                    : `${balance != null ? `${formatEthDisplay(balance, 3)} ETH · ` : ""}${shortAddress(account)}`}
                </span>
              </button>
              <button
                type="button"
                className="disconnect-btn"
                onClick={disconnect}
                disabled={busy}
                aria-label="Disconnect wallet"
                title="Disconnect wallet"
              >
                <LogOutIcon size={15} />
              </button>
            </div>
          ) : (
            <button type="button" className="wallet-btn" onClick={connect} disabled={busy}>
              <WalletIcon size={15} />
              <span>Connect Wallet</span>
            </button>
          )}
        </div>
      </header>

      <main className="container">
        {txState && (
          <div className={`tx-banner tx-${txState.status}`} role="status" aria-live="polite">
            <div className="tx-banner-body">
              {txState.status === "pending" ? (
                <span className="spinner spinner-inline" />
              ) : (
                <CheckIcon size={16} />
              )}
              <span>
                <strong>{txState.label}</strong>{" "}
                {txState.status === "pending" ? "is pending on-chain confirmation…" : "confirmed on-chain!"}
              </span>
              {txState.hash && (
                <a
                  href={explorerTxUrl(txState.hash)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="tx-link"
                >
                  View on Etherscan <ExternalLinkIcon size={12} />
                </a>
              )}
            </div>
            <button
              type="button"
              className="banner-close"
              onClick={() => setTxState(null)}
              aria-label="Dismiss transaction notification"
            >
              <CloseIcon size={16} />
            </button>
          </div>
        )}

        {notice && (
          <div className="notice" role="status">
            <span>{notice}</span>
            <button
              type="button"
              className="banner-close"
              onClick={() => setNotice("")}
              aria-label="Dismiss notice"
            >
              <CloseIcon size={16} />
            </button>
          </div>
        )}

        {error && (
          <div className="error" role="alert">
            <span>{error}</span>
            <button
              type="button"
              className="banner-close"
              onClick={() => setError("")}
              aria-label="Dismiss error message"
            >
              <CloseIcon size={16} />
            </button>
          </div>
        )}

        {pendingWithdrawal != null && pendingWithdrawal > 0n && (
          <div className="withdraw-banner">
            <div>
              <strong>You have {formatEthDisplay(eth(pendingWithdrawal))} ETH ready to withdraw</strong>
              <span>Credited from approved milestone payouts via pull-payment escrow.</span>
            </div>
            <button
              type="button"
              className="primary-btn"
              disabled={busy}
              onClick={() => runTransaction("Creator withdrawal", (c) => c.withdraw())}
            >
              Withdraw ETH
            </button>
          </div>
        )}

        {selectedId != null ? (
          loadingCampaigns && !detail ? (
            <section className="detail">
              <button type="button" className="back-btn" onClick={closeCampaign}>
                <ArrowLeftIcon size={16} /> Back to campaigns
              </button>
              <div className="skeleton-detail" aria-busy="true" aria-label="Loading campaign details">
                <div className="skeleton sk-title" />
                <div className="skeleton sk-text" />
                <div className="skeleton sk-stats" />
                <div className="skeleton sk-panel" />
              </div>
            </section>
          ) : detail ? (
            <CampaignDetail
              campaign={detail}
              account={account}
              contract={contract}
              isConnected={isConnected}
              busy={busy}
              nowMs={nowMs}
              amount={amount}
              setAmount={setAmount}
              proof={proof}
              setProof={setProof}
              onConnect={connect}
              onBack={closeCampaign}
              onFund={() => fund(detail.id)}
              onSubmitProof={async () => {
                if (!isValidProofInput(proof)) {
                  setError("Enter a valid https:// or ipfs:// proof link.");
                  return;
                }
                const ok = await runTransaction("Proof submission", (c) =>
                  c.submitMilestone(detail.id, proof.trim())
                );
                if (ok) setProof("");
              }}
              onVote={(yes) => runTransaction("Vote", (c) => c.vote(detail.id, yes))}
              onFinalize={() =>
                runTransaction("Campaign finalization", (c) => c.finalizeCampaign(detail.id))
              }
              onResolve={() =>
                runTransaction("Milestone resolution", (c) => c.resolveMilestone(detail.id))
              }
              onRefund={() => runTransaction("Refund", (c) => c.refund(detail.id))}
              onCancel={() =>
                runTransaction("Campaign cancellation", (c) => c.cancelCampaign(detail.id))
              }
            />
          ) : (
            <section className="detail">
              <button type="button" className="back-btn" onClick={closeCampaign}>
                <ArrowLeftIcon size={16} /> Back to campaigns
              </button>
              <div className="empty">
                <div className="empty-icon">
                  <AlertTriangleIcon size={34} />
                </div>
                <h3>Campaign #{selectedId} not found</h3>
                <p>It may not exist on this contract or network.</p>
                <button type="button" className="outline-btn" onClick={closeCampaign}>
                  Return to all campaigns
                </button>
              </div>
            </section>
          )
        ) : (
          <>
            <section className="hero">
              <div className="hero-content">
                <p className="eyebrow">DECENTRALIZED • TRANSPARENT • COMMUNITY-DRIVEN</p>
                <h1>
                  Fund ideas. <span>Release progress.</span>
                </h1>
                <p className="hero-sub">
                  Support projects with milestone-based funding secured by Ethereum smart contracts.
                  Backers vote before every stage payout is released.
                </p>
                <div className="hero-actions">
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={() => setShowCreate(true)}
                  >
                    <PlusIcon size={16} /> Create a campaign
                  </button>
                  <button
                    type="button"
                    className="outline-btn"
                    onClick={() =>
                      document.getElementById("campaigns-section")?.scrollIntoView({ behavior: "smooth" })
                    }
                  >
                    Explore projects <ArrowRightIcon size={15} />
                  </button>
                </div>
              </div>
              <div className="hero-stats" aria-label="Platform statistics">
                <div className="stat-tile">
                  <span>Total Campaigns</span>
                  <strong>{loadingCampaigns ? "—" : stats.total}</strong>
                </div>
                <div className="stat-tile">
                  <span>Active Projects</span>
                  <strong>{loadingCampaigns ? "—" : stats.active}</strong>
                </div>
                <div className="stat-tile">
                  <span>Total ETH Raised</span>
                  <strong>{loadingCampaigns ? "—" : `${stats.raised} ETH`}</strong>
                </div>
                <div className="stat-tile">
                  <span>Total ETH Released</span>
                  <strong>{loadingCampaigns ? "—" : `${stats.released} ETH`}</strong>
                </div>
              </div>
            </section>

            <section className="how-it-works" aria-label="How it works">
              <div className="step-card">
                <span className="step-icon"><LayersIcon size={19} /></span>
                <div>
                  <strong>1. Fund into escrow</strong>
                  <p>Backers contribute ETH directly to the smart contract until the deadline.</p>
                </div>
              </div>
              <div className="step-card">
                <span className="step-icon"><FileCheckIcon size={19} /></span>
                <div>
                  <strong>2. Creator submits proof</strong>
                  <p>After hitting the goal, creators submit IPFS or HTTPS proof for each milestone.</p>
                </div>
              </div>
              <div className="step-card">
                <span className="step-icon"><VoteIcon size={19} /></span>
                <div>
                  <strong>3. Backers vote to release</strong>
                  <p>Weighted backer voting approves payouts or halts stalled projects for refunds.</p>
                </div>
              </div>
            </section>

            <section className="section" id="campaigns-section">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">DISCOVER PROJECTS</p>
                  <h2>{activeFilterLabel}</h2>
                </div>
                <button
                  type="button"
                  className="outline-btn refresh-btn"
                  onClick={() => {
                    refresh(null).catch((e) => setError(errorText(e)));
                  }}
                  disabled={busy || loadingCampaigns || refreshing}
                >
                  <RefreshIcon size={15} className={loadingCampaigns || refreshing ? "spin" : ""} /> Refresh
                </button>
              </div>

              <div className="toolbar">
                <div className="search-wrap">
                  <SearchIcon size={16} className="search-icon" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search campaigns by title, description, or #id..."
                    aria-label="Search campaigns"
                  />
                </div>
                <label className="sort-wrap">
                  <span className="sr-only">Sort campaigns</span>
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value)}
                    aria-label="Sort campaigns"
                  >
                    <option value="newest">Newest first</option>
                    <option value="mostFunded">Most funded</option>
                    <option value="endingSoon">Ending soon</option>
                  </select>
                </label>
              </div>

              <div className="filter-chips" role="tablist" aria-label="Filter campaigns by status">
                {FILTER_OPTIONS.map((opt) => {
                  const count = statusCounts[opt.key] || 0;
                  const active = statusFilter === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`chip ${active ? "chip-active" : ""}`}
                      onClick={() => setStatusFilter(opt.key)}
                    >
                      {opt.label}
                      <span className="chip-count">{count}</span>
                    </button>
                  );
                })}
              </div>

              {loadingCampaigns ? (
                <div className="campaign-grid" aria-busy="true" aria-label="Loading campaigns">
                  {[0, 1, 2].map((i) => (
                    <div className="campaign-card skeleton-card" key={i}>
                      <div className="skeleton sk-badge" />
                      <div className="skeleton sk-banner" />
                      <div className="skeleton sk-title" />
                      <div className="skeleton sk-text" />
                      <div className="skeleton sk-bar" />
                      <div className="skeleton sk-btn" />
                    </div>
                  ))}
                </div>
              ) : !visibleCampaigns.length ? (
                <div className="empty">
                  <div className="empty-icon">
                    <LayersIcon size={34} />
                  </div>
                  <h3>
                    {campaigns.length ? "No campaigns match your filters" : "No campaigns found"}
                  </h3>
                  <p>
                    {campaigns.length
                      ? "Try clearing your search term or selecting a different status filter."
                      : "Create the first milestone-based campaign on Sepolia."}
                  </p>
                  {campaigns.length > 0 && (
                    <button
                      type="button"
                      className="outline-btn"
                      onClick={() => {
                        setSearchQuery("");
                        setStatusFilter("all");
                      }}
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              ) : (
                <div className="campaign-grid">
                  {visibleCampaigns.map((c) => {
                    const pct = calcProgressPercent(c.raised, c.goal);
                    const banner = getCampaignBanner(c);
                    const msDone = Math.min(c.currentMilestone, c.milestoneCount);
                    const countdown = formatCountdown(c.deadline, nowMs);
                    return (
                      <article className="campaign-card" key={c.id}>
                        <div className="card-top">
                          <span className={`status status-${c.status}`}>
                            {campaignStates[c.status] || "Unknown"}
                          </span>
                          <span className="campaign-id">#{c.id}</span>
                        </div>
                        <div className={`campaign-art ${banner.className}`}>
                          <CampaignCategoryIcon title={c.title} size={32} />
                          <span className="art-label">{banner.label}</span>
                        </div>
                        <h3>{c.title}</h3>
                        <p className="description">{c.description || "No description provided."}</p>
                        <div className="progress-label">
                          <span>{pct.toFixed(pct % 1 === 0 ? 0 : 1)}% funded</span>
                          <span>
                            {formatEthDisplay(eth(c.raised))} / {formatEthDisplay(eth(c.goal))} ETH
                          </span>
                        </div>
                        <div className="progress-track">
                          <span style={{ width: `${pct}%` }} />
                        </div>
                        <div className="card-meta">
                          <span>
                            Milestone {msDone}/{c.milestoneCount}
                          </span>
                          <span className="meta-clock">
                            <ClockIcon size={12} /> {c.status === 0 ? countdown : dateText(c.deadline)}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="card-btn"
                          onClick={() => openCampaign(c.id)}
                        >
                          <span>View campaign</span>
                          <ArrowRightIcon size={15} />
                        </button>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </main>

      <footer className="site-footer">
        <div className="footer-inner">
          <div className="footer-brand">
            <strong>MilestoneFund</strong>
            <span>Built on Ethereum {NETWORK_NAME} · Secured by smart contracts</span>
          </div>
          {contractAddress && (
            <div className="footer-contract">
              <span>Contract:</span>
              <AddressChip address={contractAddress} />
            </div>
          )}
        </div>
      </footer>

      {showCreate && (
        <CreateCampaign
          onClose={closeCreateModal}
          onSubmit={createCampaign}
          busy={busy}
        />
      )}

      {busy && (
        <div className="loading" role="status" aria-live="polite">
          <div className="spinner" />
          Waiting for blockchain confirmation…
        </div>
      )}
    </div>
  );
}

function CreateCampaign({ onClose, onSubmit, busy }) {
  const [milestones, setMilestones] = useState([
    { title: "Prototype", percent: 40 },
    { title: "Manufacturing", percent: 30 },
    { title: "Delivery", percent: 30 }
  ]);
  const total = milestones.reduce((s, m) => s + Number(m.percent || 0), 0);
  const update = (i, key, value) =>
    setMilestones((old) => old.map((m, n) => (n === i ? { ...m, [key]: value } : m)));

  // Lock background scroll & close on Escape key (only re-bind if callback changes)
  const busyRef = useRef(busy);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e) => {
      if (e.key === "Escape" && !busyRef.current) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <form
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-campaign-title"
        onSubmit={onSubmit}
      >
        <div className="modal-head">
          <div>
            <p className="eyebrow">START SOMETHING</p>
            <h2 id="create-campaign-title">Create campaign</h2>
          </div>
          <button
            type="button"
            className="close-btn"
            onClick={onClose}
            aria-label="Close create campaign dialog"
          >
            <CloseIcon size={18} />
          </button>
        </div>

        <div className="modal-body">
          <label htmlFor="campaign-title">
            Campaign title
            <input
              id="campaign-title"
              name="title"
              placeholder="e.g. Community Solar Project"
              required
            />
          </label>
          <label htmlFor="campaign-desc">
            Description
            <textarea
              id="campaign-desc"
              name="description"
              rows="3"
              placeholder="Describe your project, impact, and deliverables"
            />
          </label>
          <div className="form-row">
            <label htmlFor="campaign-goal">
              Funding goal (ETH)
              <input
                id="campaign-goal"
                name="goal"
                type="number"
                min="0.000000000000000001"
                step="any"
                placeholder="e.g. 2.5"
                required
              />
            </label>
            <label htmlFor="campaign-days">
              Duration (days)
              <input
                id="campaign-days"
                name="days"
                type="number"
                min="1"
                max="365"
                defaultValue="30"
                required
              />
            </label>
          </div>

          <div className="milestone-editor-head">
            <h3>Milestones</h3>
            <span className={total === 100 ? "total-ok" : "total-bad"}>{total}% / 100%</span>
          </div>

          <div className="milestone-inputs">
            {milestones.map((m, i) => (
              <div className="milestone-input" key={i}>
                <input
                  id={`ms-title-${i}`}
                  name="milestoneTitle"
                  value={m.title}
                  onChange={(e) => update(i, "title", e.target.value)}
                  placeholder={`Milestone ${i + 1} name`}
                  aria-label={`Milestone ${i + 1} name`}
                  required
                />
                <div className="percent-input-wrap">
                  <input
                    id={`ms-pct-${i}`}
                    name="milestonePercent"
                    type="number"
                    min="1"
                    max="100"
                    value={m.percent}
                    onChange={(e) => update(i, "percent", e.target.value)}
                    aria-label={`Milestone ${i + 1} percentage`}
                    required
                  />
                  <span aria-hidden="true">%</span>
                </div>
                {milestones.length > 1 && (
                  <button
                    type="button"
                    className="remove-btn"
                    onClick={() => setMilestones((old) => old.filter((_, n) => n !== i))}
                    aria-label={`Remove milestone ${i + 1}`}
                  >
                    <CloseIcon size={15} />
                  </button>
                )}
              </div>
            ))}
          </div>

          <button
            type="button"
            className="add-btn"
            disabled={milestones.length >= 10}
            onClick={() => setMilestones((old) => [...old, { title: "", percent: 1 }])}
          >
            <PlusIcon size={14} /> Add milestone
          </button>
          <p className="hint">
            Milestone percentages must add up to exactly 100%. Maximum 10 milestones.
          </p>
        </div>

        <div className="modal-footer">
          <button
            type="submit"
            className="primary-btn full"
            disabled={busy || total !== 100}
          >
            Create campaign
          </button>
        </div>
      </form>
    </div>
  );
}

function CampaignDetail({
  campaign: c,
  account,
  contract,
  isConnected,
  busy,
  nowMs,
  amount,
  setAmount,
  proof,
  setProof,
  onConnect,
  onBack,
  onFund,
  onSubmitProof,
  onVote,
  onFinalize,
  onResolve,
  onRefund,
  onCancel
}) {
  const [myContributionWei, setMyContributionWei] = useState(0n);
  const [contribError, setContribError] = useState("");
  const [alreadyVoted, setAlreadyVoted] = useState(null);
  const [confirmCancel, setConfirmCancel] = useState(false);

  const current = c.milestones[c.currentMilestone];

  useEffect(() => {
    let live = true;
    (async () => {
      if (!account) {
        if (live) {
          setMyContributionWei(0n);
          setContribError("");
        }
        return;
      }
      try {
        const target = contract || readContract();
        const value = await target.contributions(c.id, account);
        if (live) {
          setMyContributionWei(value ?? 0n);
          setContribError("");
        }
      } catch (e) {
        if (live) {
          setContribError(errorText(e));
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [c.id, c.raised, account, contract]);

  useEffect(() => {
    let live = true;
    (async () => {
      if (!account || !current || current.status !== 1) {
        if (live) setAlreadyVoted(null);
        return;
      }
      const voted = await checkHasVoted(c.id, c.currentMilestone, current.attempts, account, contract);
      if (live) setAlreadyVoted(voted);
    })();
    return () => {
      live = false;
    };
  }, [c.id, c.currentMilestone, current?.status, current?.attempts, account, contract]);

  const isCreator = Boolean(account && account.toLowerCase() === c.creator.toLowerCase());
  const active = c.status === 0;
  const funded = c.status === 1;
  const canRefund = c.status === 2 || c.status === 3;
  const deadlinePassed = nowMs / 1000 >= Number(c.deadline);
  const voteOpen = funded && current?.status === 1 && nowMs / 1000 < Number(current.voteEnd);
  const voteEnded = funded && current?.status === 1 && nowMs / 1000 >= Number(current.voteEnd);
  const pct = calcProgressPercent(c.raised, c.goal);
  const myContributionEth = eth(myContributionWei);
  const votingWeightPct =
    c.raised > 0n && myContributionWei > 0n
      ? ((Number((myContributionWei * 10000n) / c.raised)) / 100).toFixed(1)
      : "0";
  const proofValid = isValidProofInput(proof);

  return (
    <section className="detail">
      <button type="button" className="back-btn" onClick={onBack}>
        <ArrowLeftIcon size={16} /> Back to campaigns
      </button>

      <div className="detail-heading">
        <div>
          <span className={`status status-${c.status}`}>{campaignStates[c.status]}</span>
          <span className="detail-id">Campaign #{c.id}</span>
          <h1>{c.title}</h1>
          <p>{c.description || "No description provided."}</p>
        </div>
        <div className="goal-box">
          <span>Funding goal</span>
          <strong>{formatEthDisplay(eth(c.goal))} ETH</strong>
          <small>{pct.toFixed(1)}% reached</small>
        </div>
      </div>

      <div className="detail-stats">
        <div>
          <span>Raised</span>
          <strong>{formatEthDisplay(eth(c.raised))} ETH</strong>
        </div>
        <div>
          <span>Released</span>
          <strong>{formatEthDisplay(eth(c.released))} ETH</strong>
        </div>
        <div>
          <span>{active && !deadlinePassed ? "Time remaining" : "Deadline"}</span>
          <strong>
            {active && !deadlinePassed ? formatCountdown(c.deadline, nowMs) : dateText(c.deadline)}
          </strong>
        </div>
        <div>
          <span>Creator</span>
          <strong>
            <AddressChip address={c.creator} />
          </strong>
        </div>
      </div>

      <div className="progress-track large">
        <span style={{ width: `${pct}%` }} />
      </div>

      <div className="detail-columns">
        <div className="panel">
          <div className="panel-title">
            <h2>Project milestones</h2>
            <span>{c.milestoneCount} stages</span>
          </div>

          <div className="milestone-list">
            {c.milestones.map((m, i) => {
              const safeUrl = m.proofURI ? sanitizeProofUrl(m.proofURI) : null;
              const yesNum = Number(eth(m.yesWeight));
              const noNum = Number(eth(m.noWeight));
              const totalVotes = yesNum + noNum;
              const yesBar = totalVotes > 0 ? (yesNum / totalVotes) * 100 : 0;

              return (
                <div
                  className={`milestone-row ${i === c.currentMilestone && funded ? "current" : ""}`}
                  key={i}
                >
                  <div className="milestone-number">{String(i + 1).padStart(2, "0")}</div>
                  <div className="milestone-info">
                    <div className="milestone-title-row">
                      <strong>{m.title}</strong>
                      <span className="attempt-pill">Attempt {m.attempts}/3</span>
                    </div>
                    <span>{m.percent}% of total funds</span>
                    {m.proofURI &&
                      (safeUrl ? (
                        <a href={safeUrl} target="_blank" rel="noopener noreferrer">
                          View submitted proof <ExternalLinkIcon size={12} />
                        </a>
                      ) : (
                        <span className="unsafe-proof" title="Blocked unsafe link scheme">
                          Proof text (non-HTTPS link blocked): {m.proofURI}
                        </span>
                      ))}
                    {totalVotes > 0 && (
                      <div className="vote-bar-wrap" aria-label="Milestone vote breakdown">
                        <div className="vote-bar">
                          <span className="vote-bar-yes" style={{ width: `${yesBar}%` }} />
                        </div>
                        <div className="vote-bar-labels">
                          <span className="yes-text">Approve {formatEthDisplay(yesNum)} ETH</span>
                          <span className="no-text">Reject {formatEthDisplay(noNum)} ETH</span>
                        </div>
                      </div>
                    )}
                  </div>
                  <span className={`status status-ms-${m.status}`}>
                    {milestoneStates[m.status] || "Unknown"}
                  </span>
                </div>
              );
            })}
          </div>

          {funded && isCreator && current && current.status !== 1 && (
            <div className="action-box">
              <h3>
                Submit milestone proof{" "}
                <span className="attempt-inline">(Attempt {current.attempts + 1} of 3)</span>
              </h3>
              <p className="hint">
                Only <code>https://</code> or <code>ipfs://</code> links are accepted for backer safety.
              </p>
              <input
                value={proof}
                onChange={(e) => setProof(e.target.value)}
                placeholder="https://... or ipfs://Qm..."
                aria-label="Milestone proof URL"
              />
              {proof.trim() && !proofValid && (
                <p className="inline-warn">Please enter a valid https:// or ipfs:// URL.</p>
              )}
              <button
                type="button"
                className="primary-btn"
                disabled={busy || !proofValid}
                onClick={onSubmitProof}
              >
                Submit proof
              </button>
            </div>
          )}

          {funded && current?.status === 1 && (
            <div className="action-box">
              <div className="vote-header">
                <h3>Milestone voting</h3>
                <span className="meta-clock">
                  <ClockIcon size={13} />{" "}
                  {voteOpen ? formatCountdown(current.voteEnd, nowMs) : "Voting ended"}
                </span>
              </div>
              <p>
                Ends: {dateTimeText(current.voteEnd)} · Attempt {current.attempts} of 3
              </p>
              <p>
                Approve weight: <strong>{formatEthDisplay(eth(current.yesWeight))} ETH</strong> · Reject
                weight: <strong>{formatEthDisplay(eth(current.noWeight))} ETH</strong>
              </p>
              {alreadyVoted && (
                <p className="voted-pill">
                  <CheckIcon size={14} /> You already voted on this attempt.
                </p>
              )}
              {voteOpen ? (
                <>
                  <div className="button-row">
                    <button
                      type="button"
                      className="approve-btn"
                      disabled={busy || !isConnected || myContributionWei === 0n || alreadyVoted === true}
                      onClick={() => onVote(true)}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className="reject-btn"
                      disabled={busy || !isConnected || myContributionWei === 0n || alreadyVoted === true}
                      onClick={() => onVote(false)}
                    >
                      Reject
                    </button>
                  </div>
                  {!isConnected && (
                    <p className="hint-action">
                      Connect your wallet to vote.{" "}
                      <button type="button" className="link-btn" onClick={onConnect}>
                        Connect wallet
                      </button>
                    </p>
                  )}
                  {isConnected && myContributionWei === 0n && (
                    <p className="hint">Only backers who contributed to this campaign can vote.</p>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  className="primary-btn"
                  disabled={busy || !isConnected || !voteEnded}
                  onClick={onResolve}
                >
                  Resolve milestone
                </button>
              )}
            </div>
          )}
        </div>

        <aside className="side-column">
          <div className="panel">
            <h3>Your participation</h3>
            {!account ? (
              <p className="hint-action">
                Connect your wallet to view your contribution and voting weight.{" "}
                <button type="button" className="link-btn" onClick={onConnect}>
                  Connect wallet
                </button>
              </p>
            ) : contribError ? (
              <p className="inline-warn">Could not load contribution: {contribError}</p>
            ) : (
              <div className="my-stats">
                <div>
                  <span>My contribution</span>
                  <strong>{formatEthDisplay(myContributionEth)} ETH</strong>
                </div>
                <div>
                  <span>Voting weight</span>
                  <strong>{votingWeightPct}%</strong>
                </div>
              </div>
            )}
          </div>

          {active && (
            <div className="panel">
              <h3>Support this campaign</h3>
              <p>Your ETH stays in the smart contract until milestone approval.</p>
              <label htmlFor="fund-amount">
                Contribution amount (ETH)
                <input
                  id="fund-amount"
                  type="number"
                  min="0.000000000000000001"
                  step="any"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="e.g. 0.1"
                />
              </label>
              <button
                type="button"
                className="primary-btn full"
                disabled={busy || !isConnected || !amount || Number(amount) <= 0 || deadlinePassed}
                onClick={onFund}
              >
                Fund campaign
              </button>
              {!isConnected && (
                <p className="hint-action">
                  Connect wallet on {NETWORK_NAME} to contribute.{" "}
                  <button type="button" className="link-btn" onClick={onConnect}>
                    Connect wallet
                  </button>
                </p>
              )}
              {deadlinePassed && (
                <p className="hint">Funding deadline has passed. Finalize the campaign below.</p>
              )}
            </div>
          )}

          <div className="panel">
            <h3>Campaign actions</h3>
            {active && (
              <>
                <button
                  type="button"
                  className="outline-btn full"
                  disabled={busy || !isConnected || !deadlinePassed}
                  onClick={onFinalize}
                >
                  Finalize campaign
                </button>
                {!deadlinePassed && (
                  <p className="hint">
                    Available after the deadline ({dateTimeText(c.deadline)}).
                  </p>
                )}
              </>
            )}

            {active && isCreator && (
              <button
                type="button"
                className="outline-btn full danger-outline"
                disabled={busy || !isConnected}
                onClick={() => setConfirmCancel(true)}
              >
                Cancel campaign
              </button>
            )}

            {canRefund && (
              <>
                <button
                  type="button"
                  className="primary-btn full"
                  disabled={busy || !isConnected || myContributionWei <= 0n}
                  onClick={onRefund}
                >
                  Claim refund
                </button>
                {!isConnected ? (
                  <p className="hint-action">
                    Connect wallet to check &amp; claim refunds.{" "}
                    <button type="button" className="link-btn" onClick={onConnect}>
                      Connect wallet
                    </button>
                  </p>
                ) : (
                  myContributionWei <= 0n && (
                    <p className="hint">No refundable balance recorded for this account.</p>
                  )
                )}
              </>
            )}

            {!active && !canRefund && (
              <p className="hint">No additional campaign action is available right now.</p>
            )}
          </div>

          <div className="security-note">
            <ShieldCheckIcon size={22} />
            <div>
              <strong>Smart-contract escrow</strong>
              <p>Funds are held on-chain. Milestone payouts require weighted backer approval.</p>
            </div>
          </div>
        </aside>
      </div>

      {confirmCancel && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setConfirmCancel(false);
          }}
        >
          <div
            className="modal modal-compact"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="cancel-dialog-title"
          >
            <div className="modal-head">
              <h2 id="cancel-dialog-title">Cancel campaign?</h2>
              <button
                type="button"
                className="close-btn"
                onClick={() => setConfirmCancel(false)}
                aria-label="Close confirmation dialog"
              >
                <CloseIcon size={18} />
              </button>
            </div>
            <div className="modal-body">
              <p className="confirm-copy">
                Cancelling <strong>{c.title}</strong> will permanently halt it and allow all
                backers to claim refunds. This action cannot be undone on-chain.
              </p>
            </div>
            <div className="modal-footer button-row">
              <button
                type="button"
                className="outline-btn"
                onClick={() => setConfirmCancel(false)}
                disabled={busy}
              >
                Keep active
              </button>
              <button
                type="button"
                className="reject-btn"
                disabled={busy}
                onClick={async () => {
                  const ok = await onCancel();
                  if (ok) setConfirmCancel(false);
                }}
              >
                Yes, cancel campaign
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
