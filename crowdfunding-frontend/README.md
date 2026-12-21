# Decentralized Crowdfunding – Frontend

React + Vite frontend for the **Decentralized Crowdfunding with Milestone Release** project.

## Features
- MetaMask wallet connection using ethers.js v6
- Campaign listing and funding progress
- Create campaign with 1–10 milestones (percentages must total 100)
- Contribute ETH to a campaign
- Submit milestone proof links
- Weighted approve/reject voting through the smart contract
- Finalize campaigns, resolve milestones and claim refunds
- Transaction confirmation and error messages

## Setup
1. Install Node.js 18 or later.
2. Open a terminal in this `crowdfunding-frontend` folder.
3. Install dependencies:
   ```bash
   npm install
   ```
4. Copy `.env.example` to `.env`.
5. Set your deployed contract address:
   ```env
   VITE_CONTRACT_ADDRESS=0xYourDeployedContractAddress
   ```
6. Ensure MetaMask is connected to the same network where the contract is deployed.
7. Start the app:
   ```bash
   npm run dev
   ```
8. Open the local URL shown by Vite (usually `http://localhost:5173`).

## Important: contract ABI
The service currently includes a human-readable ABI based on the function signatures and data structures in the project report. For the exact deployed contract, replace `src/services/contract.js`'s `abi` with the ABI from your compiled `MilestoneCrowdfunding` artifact. The contract must expose `campaignCount`, `getCampaign`, and `getMilestones` as used here.

If your Solidity contract uses different return types or function signatures, update the service calls to match the actual compiled ABI.

## Project structure
```text
crowdfunding-frontend/
  index.html
  package.json
  .env.example
  src/
    main.jsx
    App.jsx
    styles.css
    services/
      contract.js
```

This frontend does not deploy the smart contract. Deploy the Solidity contract first, then paste its address and ABI into the frontend configuration.
