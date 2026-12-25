// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title MilestoneCrowdfunding
/// @notice Milestone-based crowdfunding escrow matching the MilestoneFund frontend ABI.
contract MilestoneCrowdfunding {
    uint8 public constant MAX_MILESTONES = 10;
    uint8 public constant MAX_ATTEMPTS = 3;
    uint64 public constant VOTING_DURATION = 3 days;

    enum CampaignStatus {
        Active,    // 0
        Funded,    // 1
        Failed,    // 2
        Halted,    // 3
        Completed  // 4
    }

    enum MilestoneStatus {
        Pending,   // 0
        UnderVote, // 1
        Rejected,  // 2
        Released   // 3
    }

    struct Milestone {
        string title;
        uint8 percent;
        uint8 status;
        string proofURI;
        uint64 voteEnd;
        uint256 yesWeight;
        uint256 noWeight;
        uint8 attempts;
    }

    struct CampaignView {
        address creator;
        string title;
        string description;
        uint256 goal;
        uint64 deadline;
        uint256 raised;
        uint256 released;
        uint8 status;
        uint8 currentMilestone;
        uint8 milestoneCount;
    }

    struct Campaign {
        address creator;
        string title;
        string description;
        uint256 goal;
        uint64 deadline;
        uint256 raised;
        uint256 released;
        uint8 status;
        uint8 currentMilestone;
        Milestone[] milestones;
    }

    uint256 private _campaignCount;
    mapping(uint256 => Campaign) private _campaigns;
    mapping(uint256 => mapping(address => uint256)) public contributions;
    // Pull-payment balances credited when a milestone is approved
    mapping(address => uint256) public pendingWithdrawals;
    // campaignId => milestoneIndex => attempt => voter => voted
    mapping(uint256 => mapping(uint256 => mapping(uint8 => mapping(address => bool)))) private _hasVoted;

    event CampaignCreated(uint256 indexed id, address indexed creator, string title, uint256 goal, uint64 deadline);
    event Contributed(uint256 indexed id, address indexed backer, uint256 amount);
    event CampaignFinalized(uint256 indexed id, uint8 status);
    event CampaignCancelled(uint256 indexed id);
    event MilestoneSubmitted(uint256 indexed id, uint8 indexed milestoneIndex, string proofURI, uint64 voteEnd);
    event Voted(uint256 indexed id, uint8 indexed milestoneIndex, address indexed voter, bool approve, uint256 weight);
    event MilestoneResolved(uint256 indexed id, uint8 indexed milestoneIndex, uint8 status, uint256 payout);
    event PayoutCredited(uint256 indexed id, uint8 indexed milestoneIndex, address indexed creator, uint256 amount);
    event Withdrawn(address indexed creator, uint256 amount);
    event Refunded(uint256 indexed id, address indexed backer, uint256 amount);

    function campaignCount() external view returns (uint256) {
        return _campaignCount;
    }

    function createCampaign(
        string calldata title,
        string calldata description,
        uint256 goal,
        uint256 durationDays,
        string[] calldata msTitles,
        uint8[] calldata msPercents
    ) external returns (uint256 id) {
        require(bytes(title).length > 0, "Title required");
        require(goal > 0, "Goal must be > 0");
        require(durationDays >= 1 && durationDays <= 365, "Duration 1-365 days");
        require(msTitles.length >= 1 && msTitles.length <= MAX_MILESTONES, "1-10 milestones");
        require(msTitles.length == msPercents.length, "Milestone length mismatch");

        uint256 totalPercent = 0;
        for (uint256 i = 0; i < msPercents.length; i++) {
            require(bytes(msTitles[i]).length > 0, "Milestone title required");
            require(msPercents[i] > 0, "Percent must be > 0");
            totalPercent += msPercents[i];
        }
        require(totalPercent == 100, "Percents must sum to 100");

        id = _campaignCount++;
        Campaign storage c = _campaigns[id];
        c.creator = msg.sender;
        c.title = title;
        c.description = description;
        c.goal = goal;
        c.deadline = uint64(block.timestamp + durationDays * 1 days);
        c.status = uint8(CampaignStatus.Active);

        for (uint256 i = 0; i < msTitles.length; i++) {
            c.milestones.push(
                Milestone({
                    title: msTitles[i],
                    percent: msPercents[i],
                    status: uint8(MilestoneStatus.Pending),
                    proofURI: "",
                    voteEnd: 0,
                    yesWeight: 0,
                    noWeight: 0,
                    attempts: 0
                })
            );
        }

        emit CampaignCreated(id, msg.sender, title, goal, c.deadline);
    }

    function contribute(uint256 id) external payable {
        Campaign storage c = _getCampaignStorage(id);
        require(c.status == uint8(CampaignStatus.Active), "Campaign not active");
        require(block.timestamp < c.deadline, "Campaign deadline passed");
        require(msg.value > 0, "Contribution must be > 0");

        contributions[id][msg.sender] += msg.value;
        c.raised += msg.value;

        emit Contributed(id, msg.sender, msg.value);
    }

    function finalizeCampaign(uint256 id) external {
        Campaign storage c = _getCampaignStorage(id);
        require(c.status == uint8(CampaignStatus.Active), "Campaign not active");
        require(block.timestamp >= c.deadline, "Deadline not reached");

        if (c.raised >= c.goal) {
            c.status = uint8(CampaignStatus.Funded);
        } else {
            c.status = uint8(CampaignStatus.Failed);
        }

        emit CampaignFinalized(id, c.status);
    }

    function cancelCampaign(uint256 id) external {
        Campaign storage c = _getCampaignStorage(id);
        require(msg.sender == c.creator, "Only creator");
        require(c.status == uint8(CampaignStatus.Active), "Campaign not active");

        c.status = uint8(CampaignStatus.Halted);
        emit CampaignCancelled(id);
    }

    function submitMilestone(uint256 id, string calldata proofURI) external {
        Campaign storage c = _getCampaignStorage(id);
        require(msg.sender == c.creator, "Only creator");
        require(c.status == uint8(CampaignStatus.Funded), "Campaign not funded");
        require(c.currentMilestone < c.milestones.length, "All milestones done");
        require(bytes(proofURI).length > 0, "Proof URI required");

        Milestone storage m = c.milestones[c.currentMilestone];
        require(
            m.status == uint8(MilestoneStatus.Pending) || m.status == uint8(MilestoneStatus.Rejected),
            "Cannot submit milestone now"
        );

        m.proofURI = proofURI;
        m.status = uint8(MilestoneStatus.UnderVote);
        m.voteEnd = uint64(block.timestamp + VOTING_DURATION);
        m.yesWeight = 0;
        m.noWeight = 0;
        m.attempts += 1;

        emit MilestoneSubmitted(id, c.currentMilestone, proofURI, m.voteEnd);
    }

    function vote(uint256 id, bool approve) external {
        Campaign storage c = _getCampaignStorage(id);
        require(c.status == uint8(CampaignStatus.Funded), "Campaign not funded");
        require(c.currentMilestone < c.milestones.length, "No active milestone");

        Milestone storage m = c.milestones[c.currentMilestone];
        require(m.status == uint8(MilestoneStatus.UnderVote), "Milestone not under vote");
        require(block.timestamp < m.voteEnd, "Voting ended");

        uint256 weight = contributions[id][msg.sender];
        require(weight > 0, "Not a backer");
        require(!_hasVoted[id][c.currentMilestone][m.attempts][msg.sender], "Already voted");

        _hasVoted[id][c.currentMilestone][m.attempts][msg.sender] = true;
        if (approve) {
            m.yesWeight += weight;
        } else {
            m.noWeight += weight;
        }

        emit Voted(id, c.currentMilestone, msg.sender, approve, weight);
    }

    function resolveMilestone(uint256 id) external {
        Campaign storage c = _getCampaignStorage(id);
        require(c.status == uint8(CampaignStatus.Funded), "Campaign not funded");
        require(c.currentMilestone < c.milestones.length, "No active milestone");

        uint8 idx = c.currentMilestone;
        Milestone storage m = c.milestones[idx];
        require(m.status == uint8(MilestoneStatus.UnderVote), "Milestone not under vote");
        require(block.timestamp >= m.voteEnd, "Voting still open");

        uint256 payout = 0;
        if (m.yesWeight > m.noWeight) {
            m.status = uint8(MilestoneStatus.Released);
            if (idx == c.milestones.length - 1) {
                payout = c.raised - c.released;
            } else {
                payout = (c.raised * m.percent) / 100;
            }
            c.released += payout;
            c.currentMilestone = idx + 1;

            if (c.currentMilestone == c.milestones.length) {
                c.status = uint8(CampaignStatus.Completed);
            }

            // Pull-payment: credit creator instead of pushing ETH so a reverting
            // recipient contract cannot permanently block milestone resolution.
            pendingWithdrawals[c.creator] += payout;
            emit PayoutCredited(id, idx, c.creator, payout);
        } else {
            m.status = uint8(MilestoneStatus.Rejected);
            if (m.attempts >= MAX_ATTEMPTS) {
                c.status = uint8(CampaignStatus.Halted);
            }
        }

        emit MilestoneResolved(id, idx, m.status, payout);
    }

    function withdraw() external {
        uint256 amount = pendingWithdrawals[msg.sender];
        require(amount > 0, "Nothing to withdraw");
        pendingWithdrawals[msg.sender] = 0;

        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        require(ok, "Withdrawal transfer failed");

        emit Withdrawn(msg.sender, amount);
    }

    function refund(uint256 id) external {
        Campaign storage c = _getCampaignStorage(id);
        require(
            c.status == uint8(CampaignStatus.Failed) || c.status == uint8(CampaignStatus.Halted),
            "Refunds unavailable"
        );
        require(c.raised > 0, "No contributions");

        uint256 contrib = contributions[id][msg.sender];
        require(contrib > 0, "No contribution to refund");
        contributions[id][msg.sender] = 0;

        uint256 amount = (contrib * (c.raised - c.released)) / c.raised;
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        require(ok, "Refund transfer failed");

        emit Refunded(id, msg.sender, amount);
    }

    function hasVoted(
        uint256 id,
        uint8 milestoneIndex,
        uint8 attempt,
        address voter
    ) external view returns (bool) {
        return _hasVoted[id][milestoneIndex][attempt][voter];
    }

    function getCampaign(uint256 id) external view returns (CampaignView memory) {
        Campaign storage c = _getCampaignStorage(id);
        return CampaignView({
            creator: c.creator,
            title: c.title,
            description: c.description,
            goal: c.goal,
            deadline: c.deadline,
            raised: c.raised,
            released: c.released,
            status: c.status,
            currentMilestone: c.currentMilestone,
            milestoneCount: uint8(c.milestones.length)
        });
    }

    function getMilestones(uint256 id) external view returns (Milestone[] memory) {
        Campaign storage c = _getCampaignStorage(id);
        return c.milestones;
    }

    function _getCampaignStorage(uint256 id) private view returns (Campaign storage) {
        require(id < _campaignCount, "Campaign does not exist");
        return _campaigns[id];
    }
}
