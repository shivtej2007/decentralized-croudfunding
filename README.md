# MilestoneFund — Decentralized Crowdfunding with Milestone Escrow

A full-stack Ethereum dApp for milestone-based crowdfunding. Backers fund projects into a smart-contract escrow, creators submit HTTPS or IPFS proof for each milestone, and backers vote (weighted by contribution) before each payout is unlocked.

- **Live Demo:** https://decentralized-croudfunding.vercel.app/
- **Network:** Ethereum Sepolia Testnet (`chainId: 11155111`)
- **Current Deployed Contract (v1):** [`0x3b07b176C1575fa478CecB871013f6EBCB79EF86`](https://sepolia.etherscan.io/address/0x3b07b176C1575fa478CecB871013f6EBCB79EF86)

> **v2 Contract Notice:** `crowdfunding-contracts/contracts/MilestoneCrowdfunding.sol` has been upgraded with `hasVoted(...)` and pull-payment withdrawals (`pendingWithdrawals` + `withdraw()`). The frontend stays backwards-compatible with the currently deployed v1 contract on Sepolia via graceful feature detection. Run `npm run deploy:sepolia` in `crowdfunding-contracts` and update `VITE_CONTRACT_ADDRESS` on Vercel to enable the v2 on-chain features.

---

## Architecture

```mermaid
flowchart LR
  User["Backer / Creator (Browser)"] --> UI["React + Vite Frontend<br/>(MilestoneFund)"]
  UI --> Wallet["MetaMask<br/>(EIP-6963 Discovery)"]
  UI -->|Read-only RPC| RPC["Sepolia Public RPC"]
  Wallet -->|Signed Transactions| Contract["MilestoneCrowdfunding.sol<br/>(Sepolia Escrow)"]
  Contract -->|Approve milestone| Pull["pendingWithdrawals[creator]<br/>withdraw()"]
  Contract -->|Failed / Halted / Cancelled| Refund["Proportional refund()"]
```

---

## Project Structure

```text
.
├── .gitignore
├── README.md
├── crowdfunding-contracts/
│   ├── contracts/
│   │   └── MilestoneCrowdfunding.sol
│   ├── scripts/
│   │   ├── compile.js
│   │   └── deploy.js
│   ├── test/
│   │   └── MilestoneCrowdfunding.test.js
│   ├── .env.example
│   └── package.json
└── crowdfunding-frontend/
    ├── index.html
    ├── vite.config.js
    ├── .env.example
    ├── package.json
    └── src/
        ├── App.jsx
        ├── main.jsx
        ├── styles.css
        ├── components/
        │   └── Icons.jsx
        ├── services/
        │   └── contract.js
        └── utils/
            └── format.js
```

---

## Key Features

### Smart Contract (`MilestoneCrowdfunding.sol`)
- Create campaigns with **1–10 milestones** whose percentages sum to **100%**.
- Accept ETH contributions until the campaign deadline (`1–365` days).
- Finalize campaigns as `Funded` (goal met) or `Failed` (goal missed).
- Submit milestone proof links (`https://` or `ipfs://`) for **3-day weighted voting** (`MAX_ATTEMPTS = 3`).
- Track voter participation via `hasVoted(id, milestoneIndex, attempt, voter)`.
- **Pull-payment payouts:** approved milestones credit `pendingWithdrawals[creator]`, withdrawn safely via `withdraw()`.
- **Proportional refunds** when a campaign is `Failed`, `Cancelled`, or `Halted` after 3 failed milestone attempts.

### Frontend (`crowdfunding-frontend`)
- EIP-6963 MetaMask discovery with silent auto-reconnect (`eth_accounts`), balance display, `Sepolia` badge, and disconnect button.
- Skeleton loading cards, live platform stats strip, and `"How it works"` guide.
- Search bar, status filter chips with counts, sort dropdown (`Newest`, `Most funded`, `Ending soon`), and hash routing (`#/campaign/<id>`).
- Transaction status banners (Pending → Confirmed) with Sepolia Etherscan links, plus copy/explorer links for creator and contract addresses.
- Milestone attempt counter (`Attempt X / 3`), Approve/Reject vote progress bar, live countdown timers, and creator pending withdrawal banner.
- Sanitized proof link rendering (blocks unsafe non-`https://` / non-`ipfs://` URIs) and accessible confirmation dialogs.
- Responsive mobile layout with sticky-header/footer Create Campaign modal, dark/light theme toggle, and clean CSS design tokens.

---

## Local Setup

### Prerequisites
- Node.js 18+ (tested on Node.js 26)
- MetaMask browser extension configured for **Sepolia**
- Sepolia test ETH from a faucet (for write transactions or deployment)

### 1. Contracts (compile, test & optional deploy)
```bash
cd crowdfunding-contracts
npm install
npm run compile
npm test
```

To run the optional end-to-end EVM integration tests inside `MilestoneCrowdfunding.test.js`, start a local JSON-RPC node (such as Anvil or Hardhat node) and pass `LOCAL_RPC_URL`:
```bash
LOCAL_RPC_URL=http://127.0.0.1:8545 npm test
```

To deploy the upgraded v2 contract to Sepolia:
```bash
cp .env.example .env
# Set SEPOLIA_RPC_URL and DEPLOYER_PRIVATE_KEY (never commit .env!)
npm run deploy:sepolia
```

### 2. Frontend
```bash
cd crowdfunding-frontend
npm install
cp .env.example .env
# Set VITE_CONTRACT_ADDRESS=0x3b07b176C1575fa478CecB871013f6EBCB79EF86 (or your new deployment)
npm run dev
```

For production build:
```bash
npm run build
npm run preview
```

---

## Security & Environment Hygiene
- Never commit `.env` files, private keys, or seed phrases. Root `.gitignore` excludes `.env`, `.env.*`, `node_modules/`, `dist/`, and `artifacts/`.
- `DEPLOYER_PRIVATE_KEY` belongs **only** in `crowdfunding-contracts/.env`, never in `crowdfunding-frontend/.env`.
- On-chain `proofURI` links are validated and sanitized to `https://` or `ipfs://` (via `https://ipfs.io/ipfs/...`) before rendering as clickable anchors.
