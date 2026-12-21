import { useCallback, useEffect, useState } from "react";
import {
  connectWallet,
  createSignedSession,
  ensureSepoliaNetwork,
  getErrorCode,
  readContract,
  SEPOLIA_CHAIN_ID,
  SEPOLIA_CHAIN_ID_HEX,
  NETWORK_NAME,
  eth,
  toWei
} from "./services/contract";

const campaignStates = ["Active", "Funded", "Failed", "Halted", "Completed"];
const milestoneStates = ["Pending", "Under Vote", "Rejected", "Released"];

function shortAddress(value = "") {
  return value ? `${value.slice(0, 6)}...${value.slice(-4)}` : "";
}
function errorText(error) {
  const code = getErrorCode(error);
  if (code === 4001 || code === "ACTION_REJECTED") {
    return "Request rejected in MetaMask. Approve the prompt to continue.";
  }
  if (code === -32002) {
    return "A MetaMask request is already pending. Open the MetaMask extension to approve or reject it.";
  }
  const raw = error?.shortMessage || error?.reason || error?.info?.error?.message || error?.message || "Something went wrong.";
  if (/OutOfFunds|INSUFFICIENT_FUNDS|insufficient funds/i.test(raw)) {
    return "Insufficient test ETH in the connected MetaMask account to cover the transaction value and gas. Try a smaller ETH amount, switch to a funded account, or get test ETH from a Sepolia faucet.";
  }
  if (/network changed/i.test(raw)) {
    return `MetaMask network changed. Please stay on ${NETWORK_NAME} (Chain ID ${SEPOLIA_CHAIN_ID}) and try again.`;
  }
  return raw;
}
function dateText(seconds) {
  return new Date(Number(seconds) * 1000).toLocaleDateString();
}

export default function App() {
  const [walletProvider, setWalletProvider] = useState(null);
  const [contract, setContract] = useState(null);
  const [account, setAccount] = useState("");
  const [wrongNetwork, setWrongNetwork] = useState(false);
  const [campaigns, setCampaigns] = useState([]);
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [amount, setAmount] = useState("");
  const [proof, setProof] = useState("");

  const refresh = useCallback(async (activeContract = contract) => {
    if (!activeContract) return;
    const count = Number(await activeContract.campaignCount());
    const rows = [];
    for (let id = 0; id < count; id++) {
      const [c, milestones] = await Promise.all([
        activeContract.getCampaign(id),
        activeContract.getMilestones(id)
      ]);
      rows.push({
        id, creator: c[0], title: c[1], description: c[2], goal: c[3],
        deadline: c[4], raised: c[5], released: c[6], status: Number(c[7]),
        currentMilestone: Number(c[8]), milestoneCount: Number(c[9]),
        milestones: milestones.map(m => ({
          title: m[0], percent: Number(m[1]), status: Number(m[2]),
          proofURI: m[3], voteEnd: m[4], yesWeight: m[5], noWeight: m[6],
          attempts: Number(m[7])
        }))
      });
    }
    setCampaigns(rows.reverse());
    setSelected(current => current == null ? null : rows.find(x => x.id === current.id) || null);
  }, [contract]);

  useEffect(() => {
    try {
      const target = contract || readContract();
      refresh(target).catch(e => setError(errorText(e)));
    } catch (e) {
      setError(errorText(e));
    }
  }, [contract, refresh]);

  useEffect(() => {
    if (!walletProvider || typeof walletProvider.on !== "function") return;

    const handleAccountsChanged = async (accounts) => {
      if (!Array.isArray(accounts) || !accounts.length) {
        setAccount("");
        setContract(null);
        setWrongNetwork(false);
        setNotice("MetaMask wallet disconnected.");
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
          setAccount(session.account);
          setError("");
          await refresh(session.contract);
          setNotice(`Switched to account ${shortAddress(session.account)}.`);
        } else {
          setContract(null);
          setError(`Wrong network selected in MetaMask. Switch to ${NETWORK_NAME} (Chain ID ${SEPOLIA_CHAIN_ID}).`);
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
        setNotice("");
        setError(`Wrong network selected in MetaMask. Switch to ${NETWORK_NAME} (Chain ID ${SEPOLIA_CHAIN_ID}).`);
        return;
      }

      try {
        const accounts = await walletProvider.request({ method: "eth_accounts" });
        if (Array.isArray(accounts) && accounts.length) {
          const session = await createSignedSession(walletProvider);
          setContract(session.contract);
          setAccount(session.account);
          setError("");
          await refresh(session.contract);
          setNotice(`Connected to ${NETWORK_NAME} (Chain ID ${SEPOLIA_CHAIN_ID}).`);
        } else {
          setAccount("");
          setContract(null);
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
  }, [walletProvider, refresh]);

  async function connect() {
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await connectWallet();
      setWalletProvider(result.walletProvider);
      setContract(result.contract);
      setAccount(result.account);
      setWrongNetwork(false);
      await refresh(result.contract);
      setNotice(`MetaMask connected on ${NETWORK_NAME} (${shortAddress(result.account)}).`);
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }

  async function runTransaction(label, action) {
    setBusy(true); setError(""); setNotice("");
    try {
      let active = contract;
      let providerToUse = walletProvider;

      if (!providerToUse || !account || !active || wrongNetwork) {
        const connected = providerToUse && account
          ? await (async () => {
              await ensureSepoliaNetwork(providerToUse);
              return createSignedSession(providerToUse);
            })()
          : await connectWallet();
        providerToUse = connected.walletProvider;
        active = connected.contract;
        setWalletProvider(connected.walletProvider);
        setContract(connected.contract);
        setAccount(connected.account);
        setWrongNetwork(false);
      } else {
        await ensureSepoliaNetwork(providerToUse);
      }

      const tx = await action(active);
      await tx.wait();
      await refresh(active);
      setNotice(`${label} completed successfully.`);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function createCampaign(event) {
    event.preventDefault();
    const formEl = event.currentTarget;
    setError(""); setNotice("");
    try {
      const form = new FormData(formEl);
      const titles = form.getAll("milestoneTitle").map(x => String(x).trim());
      const percents = form.getAll("milestonePercent").map(x => Number(x));
      if (!titles.length || titles.length > 10 || titles.some(x => !x) ||
          percents.some(x => !Number.isInteger(x) || x <= 0) ||
          percents.reduce((a, b) => a + b, 0) !== 100) {
        setError("Add 1–10 milestones. Each percentage must be positive and all percentages must total 100.");
        return;
      }
      const title = String(form.get("title") || "").trim();
      const description = String(form.get("description") || "").trim();
      const goal = String(form.get("goal") || "").trim();
      const days = Number(form.get("days"));
      if (!title || !goal || Number(goal) <= 0 || !Number.isInteger(days) || days < 1 || days > 365) {
        setError("Enter a title, a goal greater than zero and a duration from 1 to 365 days.");
        return;
      }
      const goalWei = toWei(goal);
      const ok = await runTransaction("Campaign creation", async c =>
        c.createCampaign(title, description, goalWei, days, titles, percents));
      if (ok) {
        formEl?.reset();
        setShowCreate(false);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function fund(id) {
    setError(""); setNotice("");
    if (!amount || Number(amount) <= 0) {
      setError("Enter a valid ETH amount.");
      return;
    }
    try {
      const valueWei = toWei(amount);
      const ok = await runTransaction("Contribution", c => c.contribute(id, { value: valueWei }));
      if (ok) setAmount("");
    } catch (e) {
      setError(errorText(e));
    }
  }

  const detail = selected && campaigns.find(c => c.id === selected.id);
  const progress = (c) => c.goal > 0n ? Math.min(100, Number(c.raised * 10000n / c.goal) / 100) : 0;

  return <div className="app-shell">
    <header className="topbar">
      <button className="brand" onClick={() => setSelected(null)}><span className="brand-mark">M</span> MilestoneFund</button>
      <nav><button className={!selected ? "nav-active" : ""} onClick={() => setSelected(null)}>Campaigns</button>
        <button onClick={() => setShowCreate(true)}>Create Campaign</button></nav>
      <button className="wallet-btn" onClick={connect} disabled={busy}>
        {account ? (wrongNetwork ? `Switch to ${NETWORK_NAME}` : shortAddress(account)) : "Connect Wallet"}
      </button>
    </header>

    <main className="container">
      <section className="hero">
        <div><p className="eyebrow">DECENTRALIZED • TRANSPARENT • COMMUNITY-DRIVEN</p>
          <h1>Fund ideas. <span>Release progress.</span></h1>
          <p>Support projects with milestone-based funding secured by Ethereum smart contracts.</p>
        </div>
        <button className="primary-btn" onClick={() => setShowCreate(true)}>＋ Create a campaign</button>
      </section>

      {notice && <div className="notice">{notice}</div>}
      {error && <div className="error">{error}<button onClick={() => setError("")}>×</button></div>}

      {showCreate && <CreateCampaign onClose={() => setShowCreate(false)} onSubmit={createCampaign} busy={busy} />}

      {detail ? <CampaignDetail campaign={detail} account={account} contract={contract} busy={busy}
        amount={amount} setAmount={setAmount} proof={proof} setProof={setProof}
        onBack={() => setSelected(null)} onFund={() => fund(detail.id)}
        onSubmitProof={async () => {
          const ok = await runTransaction("Proof submission", c => c.submitMilestone(detail.id, proof));
          if (ok) setProof("");
        }}
        onVote={(yes) => runTransaction("Vote", c => c.vote(detail.id, yes))}
        onFinalize={() => runTransaction("Campaign finalization", c => c.finalizeCampaign(detail.id))}
        onResolve={() => runTransaction("Milestone resolution", c => c.resolveMilestone(detail.id))}
        onRefund={() => runTransaction("Refund", c => c.refund(detail.id))}
        onCancel={() => runTransaction("Campaign cancellation", c => c.cancelCampaign(detail.id))}
      /> : <section className="section">
        <div className="section-heading"><div><p className="eyebrow">DISCOVER PROJECTS</p><h2>Active campaigns</h2></div>
          <button className="outline-btn" onClick={() => {
            try {
              refresh(contract || readContract()).catch(e => setError(errorText(e)));
            } catch (e) {
              setError(errorText(e));
            }
          }} disabled={busy}>Refresh</button>
        </div>
        {!campaigns.length ? <div className="empty"><div className="empty-icon">✦</div><h3>No campaigns found</h3>
          <p>Connect to your deployed contract or create the first campaign.</p></div> :
          <div className="campaign-grid">{campaigns.map(c => <article className="campaign-card" key={c.id}>
            <div className="card-top"><span className={`status status-${c.status}`}>{campaignStates[c.status] || "Unknown"}</span>
              <span className="campaign-id">#{c.id}</span></div>
            <div className="campaign-art">✧</div>
            <h3>{c.title}</h3><p className="description">{c.description || "No description provided."}</p>
            <div className="progress-label"><span>{progress(c)}% funded</span><span>{eth(c.raised)} / {eth(c.goal)} ETH</span></div>
            <div className="progress-track"><span style={{ width: `${progress(c)}%` }} /></div>
            <div className="card-meta"><span>{c.milestoneCount} milestones</span><span>Deadline: {dateText(c.deadline)}</span></div>
            <button className="card-btn" onClick={() => setSelected(c)}>View campaign <span>→</span></button>
          </article>)}</div>}
      </section>}
      <footer>MilestoneFund <span>Built on Ethereum · Powered by smart contracts</span></footer>
    </main>
    {busy && <div className="loading"><div className="spinner" />Waiting for blockchain confirmation…</div>}
  </div>;
}

function CreateCampaign({ onClose, onSubmit, busy }) {
  const [milestones, setMilestones] = useState([{ title: "Prototype", percent: 40 }, { title: "Manufacturing", percent: 30 }, { title: "Delivery", percent: 30 }]);
  const total = milestones.reduce((s, m) => s + Number(m.percent || 0), 0);
  const update = (i, key, value) => setMilestones(old => old.map((m, n) => n === i ? { ...m, [key]: value } : m));
  return <div className="modal-backdrop"><form className="modal" onSubmit={onSubmit}>
    <div className="modal-head"><div><p className="eyebrow">START SOMETHING</p><h2>Create campaign</h2></div>
      <button type="button" className="close-btn" onClick={onClose}>×</button></div>
    <label>Campaign title<input name="title" placeholder="e.g. Community Solar Project" required /></label>
    <label>Description<textarea name="description" rows="3" placeholder="Describe your project and its goals" /></label>
    <div className="form-row"><label>Funding goal (ETH)<input name="goal" type="number" min="0.000000000000000001" step="any" placeholder="10" required /></label>
      <label>Duration (days)<input name="days" type="number" min="1" max="365" defaultValue="30" required /></label></div>
    <div className="milestone-editor-head"><h3>Milestones</h3><span className={total === 100 ? "total-ok" : "total-bad"}>{total}% / 100%</span></div>
    {milestones.map((m, i) => <div className="milestone-input" key={i}>
      <input name="milestoneTitle" value={m.title} onChange={e => update(i, "title", e.target.value)} placeholder="Milestone name" required />
      <input name="milestonePercent" type="number" min="1" max="100" value={m.percent} onChange={e => update(i, "percent", e.target.value)} required />
      <span>%</span>
      {milestones.length > 1 && <button type="button" className="remove-btn" onClick={() => setMilestones(old => old.filter((_, n) => n !== i))}>×</button>}
    </div>)}
    <button type="button" className="add-btn" disabled={milestones.length >= 10} onClick={() => setMilestones(old => [...old, { title: "", percent: 1 }])}>＋ Add milestone</button>
    <p className="hint">Milestone percentages must add up to exactly 100. Maximum 10 milestones.</p>
    <button className="primary-btn full" disabled={busy || total !== 100}>Create campaign with MetaMask</button>
  </form></div>;
}

function CampaignDetail({ campaign: c, account, contract, busy, amount, setAmount, proof, setProof,
  onBack, onFund, onSubmitProof, onVote, onFinalize, onResolve, onRefund, onCancel }) {
  const [myContribution, setMyContribution] = useState("0");
  useEffect(() => {
    let live = true;
    (async () => {
      if (!account) {
        if (live) setMyContribution("0");
        return;
      }
      try {
        const target = contract || readContract();
        const value = await target.contributions(c.id, account);
        if (live) setMyContribution(eth(value));
      } catch {}
    })();
    return () => { live = false; };
  }, [c.id, account, contract]);

  const isCreator = account && account.toLowerCase() === c.creator.toLowerCase();
  const current = c.milestones[c.currentMilestone];
  const active = c.status === 0;
  const funded = c.status === 1;
  const canRefund = c.status === 2 || c.status === 3;
  const voteOpen = funded && current?.status === 1 && Date.now() / 1000 < Number(current.voteEnd);

  return <section className="detail">
    <button className="back-btn" onClick={onBack}>← Back to campaigns</button>
    <div className="detail-heading"><div><span className={`status status-${c.status}`}>{campaignStates[c.status]}</span>
      <h1>{c.title}</h1><p>{c.description}</p></div><div className="goal-box"><span>Funding goal</span><strong>{eth(c.goal)} ETH</strong></div></div>
    <div className="detail-stats"><div><span>Raised</span><strong>{eth(c.raised)} ETH</strong></div>
      <div><span>Released</span><strong>{eth(c.released)} ETH</strong></div>
      <div><span>Deadline</span><strong>{dateText(c.deadline)}</strong></div>
      <div><span>Creator</span><strong>{shortAddress(c.creator)}</strong></div></div>
    <div className="progress-track large"><span style={{ width: `${c.goal > 0n ? Math.min(100, Number(c.raised * 10000n / c.goal) / 100) : 0}%` }} /></div>

    <div className="detail-columns"><div className="panel"><div className="panel-title"><h2>Project milestones</h2><span>{c.milestoneCount} stages</span></div>
      <div className="milestone-list">{c.milestones.map((m, i) => <div className={`milestone-row ${i === c.currentMilestone ? "current" : ""}`} key={i}>
        <div className="milestone-number">{String(i + 1).padStart(2, "0")}</div>
        <div className="milestone-info"><strong>{m.title}</strong><span>{m.percent}% of total funds</span>
          {m.proofURI && <a href={m.proofURI} target="_blank" rel="noreferrer">View submitted proof ↗</a>}</div>
        <span className={`status status-ms-${m.status}`}>{milestoneStates[m.status] || "Unknown"}</span>
      </div>)}</div>
      {funded && isCreator && current && current.status !== 1 && <div className="action-box"><h3>Submit milestone proof</h3>
        <input value={proof} onChange={e => setProof(e.target.value)} placeholder="Proof URL (e.g. IPFS link)" />
        <button className="primary-btn" disabled={busy || !proof.trim()} onClick={onSubmitProof}>Submit proof</button></div>}
      {funded && current?.status === 1 && <div className="action-box"><h3>Milestone voting</h3>
        <p>Voting ends: {new Date(Number(current.voteEnd) * 1000).toLocaleString()}</p>
        <p>Approve weight: {eth(current.yesWeight)} ETH · Reject weight: {eth(current.noWeight)} ETH</p>
        {voteOpen ? <div className="button-row"><button className="approve-btn" disabled={busy} onClick={() => onVote(true)}>Approve</button>
          <button className="reject-btn" disabled={busy} onClick={() => onVote(false)}>Reject</button></div> :
          <button className="primary-btn" disabled={busy || Date.now()/1000 < Number(current.voteEnd)} onClick={onResolve}>Resolve milestone</button>}
      </div>}
    </div>

    <aside className="side-column">
      {active && <div className="panel"><h3>Support this campaign</h3><p>Your ETH stays in the smart contract until milestone approval.</p>
        <label>Contribution amount (ETH)<input type="number" min="0.000000000000000001" step="any" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.5" /></label>
        <button className="primary-btn full" disabled={busy || !amount} onClick={onFund}>Fund campaign</button></div>}
      <div className="panel"><h3>Campaign actions</h3>
        {active && <button className="outline-btn full" disabled={busy || Date.now()/1000 < Number(c.deadline)} onClick={onFinalize}>Finalize campaign</button>}
        {active && isCreator && <button className="outline-btn full danger-outline" disabled={busy} onClick={onCancel}>Cancel campaign</button>}
        {canRefund && <><p className="hint">Your recorded contribution: {myContribution} ETH</p>
          <button className="primary-btn full" disabled={busy || Number(myContribution) <= 0} onClick={onRefund}>Claim refund</button></>}
        {!active && !canRefund && <p className="hint">No additional campaign action is available right now.</p>}
      </div>
      <div className="security-note"><span>♢</span><div><strong>Smart-contract escrow</strong><p>Funds are held by the contract. Milestone payouts require backer approval.</p></div></div>
    </aside></div>
  </section>;
}