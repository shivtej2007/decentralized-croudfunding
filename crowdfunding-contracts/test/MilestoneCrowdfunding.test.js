import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { JsonRpcProvider, parseEther } from "ethers";
import solc from "solc";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const contractPath = path.join(rootDir, "contracts", "MilestoneCrowdfunding.sol");
const source = fs.readFileSync(contractPath, "utf8");

function compileContract() {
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
  const errors = (output.errors || []).filter((e) => e.severity === "error");
  assert.equal(errors.length, 0, errors.map((e) => e.formattedMessage).join("\n"));
  return output.contracts["MilestoneCrowdfunding.sol"]["MilestoneCrowdfunding"];
}

describe("MilestoneCrowdfunding compilation, ABI & security checks", () => {
  const compiled = compileContract();
  const abi = compiled.abi;
  const bytecode = compiled.evm.bytecode.object;
  const fnNames = new Set(abi.filter((item) => item.type === "function").map((item) => item.name));
  const eventNames = new Set(abi.filter((item) => item.type === "event").map((item) => item.name));

  it("compiles cleanly within the EIP-170 24 KB contract size limit", () => {
    const deployedBytes = bytecode.length / 2;
    assert.ok(deployedBytes > 0, "bytecode should be non-empty");
    assert.ok(deployedBytes < 24576, `bytecode too large: ${deployedBytes} bytes`);
  });

  it("exposes all core crowdfunding functions and upgraded v2 security functions", () => {
    for (const name of [
      "campaignCount",
      "createCampaign",
      "contribute",
      "finalizeCampaign",
      "cancelCampaign",
      "submitMilestone",
      "vote",
      "resolveMilestone",
      "refund",
      "contributions",
      "getCampaign",
      "getMilestones",
      "hasVoted",
      "pendingWithdrawals",
      "withdraw"
    ]) {
      assert.ok(fnNames.has(name), `missing function: ${name}`);
    }
  });

  it("emits lifecycle and pull-payment events", () => {
    for (const name of [
      "CampaignCreated",
      "Contributed",
      "CampaignFinalized",
      "CampaignCancelled",
      "MilestoneSubmitted",
      "Voted",
      "MilestoneResolved",
      "PayoutCredited",
      "Withdrawn",
      "Refunded"
    ]) {
      assert.ok(eventNames.has(name), `missing event: ${name}`);
    }
  });

  it("uses pull-payment in resolveMilestone and zeroes balance before external calls", () => {
    assert.match(source, /pendingWithdrawals\[c\.creator\]\s*\+=\s*payout;/);
    const withdrawFn = source.slice(source.indexOf("function withdraw()"));
    assert.ok(
      withdrawFn.indexOf("pendingWithdrawals[msg.sender] = 0;") <
        withdrawFn.indexOf(".call{value: amount}"),
      "withdraw() must follow checks-effects-interactions"
    );
    const refundFn = source.slice(source.indexOf("function refund("));
    assert.ok(
      refundFn.indexOf("contributions[id][msg.sender] = 0;") <
        refundFn.indexOf(".call{value: amount}"),
      "refund() must follow checks-effects-interactions"
    );
    assert.match(source, /require\(c\.raised > 0, "No contributions"\);/);
  });

  it("matches MilestoneCrowdfunding validation rules for milestones, voting, and attempts", () => {
    assert.match(source, /MAX_MILESTONES\s*=\s*10;/);
    assert.match(source, /MAX_ATTEMPTS\s*=\s*3;/);
    assert.match(source, /VOTING_DURATION\s*=\s*3 days;/);
    assert.match(source, /require\(totalPercent == 100, "Percents must sum to 100"\);/);
    assert.match(source, /require\(!_hasVoted\[id\]\[c\.currentMilestone\]\[m\.attempts\]\[msg\.sender\], "Already voted"\);/);
  });
});

// End-to-end EVM integration suite: runs automatically when a local JSON-RPC node
// (e.g. Anvil, Hardhat node, or Ganache) is provided via LOCAL_RPC_URL.
const localRpc = process.env.LOCAL_RPC_URL;
describe("MilestoneCrowdfunding EVM integration", { skip: !localRpc }, () => {
  async function setup() {
    const provider = new JsonRpcProvider(localRpc);
    const [creatorSigner, backer1Signer, backer2Signer, strangerSigner] = await Promise.all([
      provider.getSigner(0),
      provider.getSigner(1),
      provider.getSigner(2),
      provider.getSigner(3)
    ]);
    const compiled = compileContract();
    const factory = new (await import("ethers")).ContractFactory(
      compiled.abi,
      `0x${compiled.evm.bytecode.object}`,
      creatorSigner
    );
    const contract = await factory.deploy();
    await contract.waitForDeployment();
    return { provider, contract, creatorSigner, backer1Signer, backer2Signer, strangerSigner };
  }

  async function advanceTime(provider, seconds) {
    await provider.send("evm_increaseTime", [seconds]);
    await provider.send("evm_mine", []);
  }

  it("covers create, contribute, finalize, vote, hasVoted, pull-payment withdraw, and completion", async () => {
    const { provider, contract, creatorSigner, backer1Signer, backer2Signer, strangerSigner } = await setup();

    await (await contract.createCampaign("Solar", "Microgrid", parseEther("2"), 1, ["Build", "Ship"], [60, 40])).wait();
    assert.equal(await contract.campaignCount(), 1n);

    await (await contract.connect(backer1Signer).contribute(0, { value: parseEther("1.5") })).wait();
    await (await contract.connect(backer2Signer).contribute(0, { value: parseEther("0.5") })).wait();

    await assert.rejects(() => contract.connect(strangerSigner).cancelCampaign(0));
    await advanceTime(provider, 86401);
    await (await contract.finalizeCampaign(0)).wait();
    assert.equal(Number((await contract.getCampaign(0)).status), 1); // Funded

    // Milestone 1: reject on attempt 1 (tie or no > yes), approve on attempt 2
    await (await contract.submitMilestone(0, "https://example.com/proof-1")).wait();
    await (await contract.connect(backer1Signer).vote(0, false)).wait();
    assert.equal(await contract.hasVoted(0, 0, 1, await backer1Signer.getAddress()), true);
    assert.equal(await contract.hasVoted(0, 0, 1, await backer2Signer.getAddress()), false);
    await assert.rejects(() => contract.connect(backer1Signer).vote(0, true));
    await advanceTime(provider, 3 * 86400 + 1);
    await (await contract.resolveMilestone(0)).wait();
    assert.equal(Number((await contract.getMilestones(0))[0].status), 2); // Rejected

    await (await contract.submitMilestone(0, "https://example.com/proof-1b")).wait();
    await (await contract.connect(backer1Signer).vote(0, true)).wait();
    await advanceTime(provider, 3 * 86400 + 1);
    await (await contract.resolveMilestone(0)).wait();

    const pending = await contract.pendingWithdrawals(await creatorSigner.getAddress());
    assert.equal(pending, parseEther("1.2"));
    await (await contract.withdraw()).wait();
    assert.equal(await contract.pendingWithdrawals(await creatorSigner.getAddress()), 0n);

    // Milestone 2: approve -> Completed
    await (await contract.submitMilestone(0, "ipfs://QmExampleHash")).wait();
    await (await contract.connect(backer1Signer).vote(0, true)).wait();
    await advanceTime(provider, 3 * 86400 + 1);
    await (await contract.resolveMilestone(0)).wait();
    assert.equal(Number((await contract.getCampaign(0)).status), 4); // Completed
    assert.equal(await contract.pendingWithdrawals(await creatorSigner.getAddress()), parseEther("0.8"));
  });

  it("halts campaign after 3 failed milestone attempts and allows proportional refunds", async () => {
    const { provider, contract, backer1Signer, backer2Signer } = await setup();
    await (await contract.createCampaign("Failed MS", "Test halt", parseEther("1"), 1, ["Only"], [100])).wait();
    await (await contract.connect(backer1Signer).contribute(0, { value: parseEther("0.6") })).wait();
    await (await contract.connect(backer2Signer).contribute(0, { value: parseEther("0.4") })).wait();

    await advanceTime(provider, 86401);
    await (await contract.finalizeCampaign(0)).wait();

    for (let i = 0; i < 3; i++) {
      await (await contract.submitMilestone(0, `https://example.com/attempt-${i + 1}`)).wait();
      await advanceTime(provider, 3 * 86400 + 1);
      await (await contract.resolveMilestone(0)).wait();
    }
    assert.equal(Number((await contract.getCampaign(0)).status), 3); // Halted

    await (await contract.connect(backer1Signer).refund(0)).wait();
    assert.equal(await contract.contributions(0, await backer1Signer.getAddress()), 0n);
    await assert.rejects(() => contract.connect(backer1Signer).refund(0));
  });
});
