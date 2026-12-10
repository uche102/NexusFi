// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import "@openzeppelin/contracts/access/AccessControl.sol";
contract DecisionRegistry is AccessControl {
    bytes32 public constant RELAYER_ROLE = keccak256("RELAYER_ROLE");
    enum Status { NONE, APPROVED, REJECTED, REQUIRES_REVIEW }
    struct Decision { address borrower; address asset; address lendingPool; bytes32 requestId; bytes32 decisionId; uint256 policyVersion; uint256 maxAmount; uint256 maxLtvBps; uint256 expiresAt; bytes32 payloadHash; Status status; }
    mapping(bytes32 => Decision) public decisions; mapping(bytes32 => bool) public decisionIdUsed; mapping(bytes32 => uint256) public amountConsumed;
    event DecisionRecorded(bytes32 indexed requestId, bytes32 indexed decisionId, address indexed borrower, Status status, uint256 policyVersion, uint256 expiresAt);
    event AuthorizationConsumed(bytes32 indexed decisionId, bytes32 indexed requestId, uint256 amount, uint256 totalConsumed);
    constructor(address admin) { require(admin != address(0), "invalid admin"); _grantRole(DEFAULT_ADMIN_ROLE, admin); }
    function record(Decision calldata d) external onlyRole(RELAYER_ROLE) { require(d.borrower != address(0) && d.asset != address(0) && d.lendingPool != address(0), "invalid scope"); require(d.requestId != bytes32(0) && d.decisionId != bytes32(0), "invalid ids"); require(!decisionIdUsed[d.decisionId], "decision id used"); require(decisions[d.requestId].requestId == bytes32(0), "request id used"); require(d.policyVersion > 0 && d.expiresAt > block.timestamp, "invalid decision"); require(d.status != Status.NONE, "missing status"); if (d.status == Status.APPROVED) require(d.maxAmount > 0 && d.maxLtvBps > 0 && d.maxLtvBps <= 10000, "invalid limits"); decisions[d.requestId] = d; decisionIdUsed[d.decisionId] = true; emit DecisionRecorded(d.requestId, d.decisionId, d.borrower, d.status, d.policyVersion, d.expiresAt); }
    function isUsable(bytes32 requestId, address borrower, address asset, address pool, uint256 amount, uint256 ltvBps) external view returns (bool) { Decision memory d = decisions[requestId]; return d.status == Status.APPROVED && d.borrower == borrower && d.asset == asset && d.lendingPool == pool && d.expiresAt >= block.timestamp && amount > 0 && amount <= d.maxAmount - amountConsumed[d.decisionId] && ltvBps <= d.maxLtvBps; }
    function consume(bytes32 requestId, address borrower, address asset, uint256 amount, uint256 ltvBps) external returns (bool) { Decision memory d = decisions[requestId]; require(msg.sender == d.lendingPool, "wrong pool"); require(d.status == Status.APPROVED && d.borrower == borrower && d.asset == asset && d.expiresAt >= block.timestamp, "invalid decision"); require(amount > 0 && amount <= d.maxAmount - amountConsumed[d.decisionId], "amount exceeded"); require(ltvBps <= d.maxLtvBps, "ltv exceeded"); amountConsumed[d.decisionId] += amount; emit AuthorizationConsumed(d.decisionId, requestId, amount, amountConsumed[d.decisionId]); return true; }
}
