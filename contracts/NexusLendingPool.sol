// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/access/AccessControl.sol";
import "./DecisionRegistry.sol";
/// @notice Single-asset demonstration pool. Collateral and debt use equal units. No production oracle or interest model exists.
contract NexusLendingPool is ReentrancyGuard, AccessControl {
    using SafeERC20 for IERC20;
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE"); IERC20 public immutable asset; DecisionRegistry public immutable registry; bool public paused;
    uint256 public immutable collateralFactorBps; uint256 public totalSupplied; uint256 public totalBorrowed; mapping(address => uint256) public supplied; mapping(address => uint256) public collateral; mapping(address => uint256) public debt;
    event Supplied(address indexed user, uint256 amount); event Withdrawn(address indexed user, uint256 amount); event CollateralAdded(address indexed user, uint256 amount); event CollateralWithdrawn(address indexed user, uint256 amount); event Borrowed(address indexed user, bytes32 indexed requestId, uint256 amount); event Repaid(address indexed user, uint256 amount);
    modifier active() { require(!paused, "paused"); _; }
    constructor(IERC20 _asset, DecisionRegistry _registry, uint256 _collateralFactorBps, address admin) { require(address(_asset) != address(0) && address(_registry) != address(0) && admin != address(0), "invalid address"); require(_collateralFactorBps > 0 && _collateralFactorBps <= 9000, "factor"); asset = _asset; registry = _registry; collateralFactorBps = _collateralFactorBps; _grantRole(DEFAULT_ADMIN_ROLE, admin); _grantRole(PAUSER_ROLE, admin); }
    function setPaused(bool value) external onlyRole(PAUSER_ROLE) { paused = value; }
    function supply(uint256 amount) external nonReentrant active { require(amount > 0, "amount"); asset.safeTransferFrom(msg.sender, address(this), amount); supplied[msg.sender] += amount; totalSupplied += amount; emit Supplied(msg.sender, amount); }
    /// Withdrawals are paused in emergencies; repayment remains enabled.
    function withdraw(uint256 amount) external nonReentrant active { require(amount > 0 && supplied[msg.sender] >= amount, "balance"); require(asset.balanceOf(address(this)) >= amount, "liquidity"); supplied[msg.sender] -= amount; totalSupplied -= amount; asset.safeTransfer(msg.sender, amount); emit Withdrawn(msg.sender, amount); }
    function addCollateral(uint256 amount) external nonReentrant active { require(amount > 0, "amount"); asset.safeTransferFrom(msg.sender, address(this), amount); collateral[msg.sender] += amount; emit CollateralAdded(msg.sender, amount); }
    function withdrawCollateral(uint256 amount) external nonReentrant active { require(amount > 0 && collateral[msg.sender] >= amount, "collateral"); uint256 remaining = collateral[msg.sender] - amount; require(debt[msg.sender] == 0 || debt[msg.sender] * 10000 <= remaining * collateralFactorBps, "undercollateralized"); collateral[msg.sender] = remaining; asset.safeTransfer(msg.sender, amount); emit CollateralWithdrawn(msg.sender, amount); }
    function borrow(bytes32 requestId, uint256 amount) external nonReentrant active { require(amount > 0 && totalSupplied >= totalBorrowed && totalSupplied - totalBorrowed >= amount, "liquidity"); uint256 userCollateral = collateral[msg.sender]; require(userCollateral > 0, "collateral"); uint256 newDebt = debt[msg.sender] + amount; require(newDebt * 10000 <= userCollateral * collateralFactorBps, "collateral"); uint256 ltv = (newDebt * 10000 + userCollateral - 1) / userCollateral; require(registry.isUsable(requestId, msg.sender, address(asset), address(this), amount, ltv), "decision"); registry.consume(requestId, msg.sender, address(asset), amount, ltv); debt[msg.sender] = newDebt; totalBorrowed += amount; asset.safeTransfer(msg.sender, amount); emit Borrowed(msg.sender, requestId, amount); }
    /// Repayment is intentionally available while paused.
    function repay(uint256 amount) external nonReentrant { require(amount > 0 && debt[msg.sender] >= amount, "debt"); asset.safeTransferFrom(msg.sender, address(this), amount); debt[msg.sender] -= amount; totalBorrowed -= amount; emit Repaid(msg.sender, amount); }
}
