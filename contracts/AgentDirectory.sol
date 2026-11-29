// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title AgentDirectory — on-chain A2A discovery for seller agents.
/// @notice A seller agent registers its service, price and payment endpoint.
/// A buyer agent reads the directory, picks a service, and pays it with a
/// signed Payment Mandate through the SettlementGateway. This is the
/// agent-to-agent discovery layer for Track 2.
contract AgentDirectory {
    struct Agent {
        address payee;
        string name;
        string service;
        address priceToken; // address(0) = native HSK
        uint256 priceAmount;
        string endpoint; // A2A endpoint / agent card URI
        bool active;
    }

    mapping(uint256 => Agent) public agents;
    uint256 public agentCount;

    event AgentRegistered(uint256 indexed id, address indexed payee, string name);
    event AgentUpdated(uint256 indexed id, address indexed payee);

    function registerAgent(
        string calldata name,
        string calldata service,
        address priceToken,
        uint256 priceAmount,
        string calldata endpoint
    ) external returns (uint256 id) {
        require(bytes(name).length > 0, "empty name");
        require(priceAmount > 0, "zero price");
        id = agentCount;
        agents[id] = Agent(
            msg.sender,
            name,
            service,
            priceToken,
            priceAmount,
            endpoint,
            true
        );
        agentCount++;
        emit AgentRegistered(id, msg.sender, name);
    }

    function updateAgent(
        uint256 id,
        string calldata service,
        address priceToken,
        uint256 priceAmount,
        string calldata endpoint,
        bool active
    ) external {
        require(id < agentCount, "unknown agent");
        require(agents[id].payee == msg.sender, "not owner");
        agents[id].service = service;
        agents[id].priceToken = priceToken;
        agents[id].priceAmount = priceAmount;
        agents[id].endpoint = endpoint;
        agents[id].active = active;
        emit AgentUpdated(id, msg.sender);
    }

    function getAgent(uint256 id) external view returns (Agent memory) {
        require(id < agentCount, "unknown agent");
        return agents[id];
    }

    function listAgentIds() external view returns (uint256[] memory ids) {
        ids = new uint256[](agentCount);
        for (uint256 i = 0; i < agentCount; i++) ids[i] = i;
    }
}
