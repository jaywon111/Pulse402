// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IPulseToken {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice Escrows one ERC-20 for usage-metered gateway sessions or pays a burst in one transaction.
contract PulseMeter {
    struct Gateway {
        address owner;
        string name;
        uint256 ratePerMinute;
        uint256 maxCapPerSession;
        string verifiedBadge;
        bool verified;
    }

    enum SessionStatus {
        None,
        Open,
        Settled,
        Refunded
    }

    struct Session {
        bytes32 gatewayId;
        address payer;
        address recipient;
        uint256 depositAmount;
        uint256 ratePerMinute;
        uint256 openedAt;
        uint8 speed;
        SessionStatus status;
        uint256 secondsUsed;
        uint256 charged;
        uint256 refunded;
    }

    error Unauthorized();
    error ReentrantCall();
    error InvalidToken(address tokenAddress);
    error InvalidOperator();
    error InvalidRate(uint256 ratePerMinute);
    error InvalidCap(uint256 maxCapPerSession);
    error InvalidDeposit(uint256 depositAmount, uint256 maxCapPerSession);
    error UnknownGateway(bytes32 gatewayId);
    error UnverifiedGateway(bytes32 gatewayId);
    error RateMismatch(uint256 expected, uint256 actual);
    error InvalidSpeed(uint8 speed);
    error SessionNotOpen(bytes32 sessionId);
    error UsageExceedsElapsed(uint256 secondsUsed, uint256 elapsed, uint8 speed);
    error ChallengeAlreadyPaid(bytes32 challengeId);
    error BurstBudgetExceeded(uint256 maxCharge);
    error BurstExpired(uint256 deadline);
    error EmptyBurst();
    error InvalidBurstBudget(uint256 maxBudget, uint256 maxCapPerSession);
    error TokenBalanceCheckFailed(address account);
    error TokenTransferFailed();
    error InexactTokenTransfer(address from, address to, uint256 amount);

    event GatewayRegistered(bytes32 indexed gatewayId, address indexed owner, string name, uint256 ratePerMinute);
    event GatewayVerified(bytes32 indexed gatewayId, uint256 maxCapPerSession, string verifiedBadge);
    event SessionOpened(
        bytes32 indexed sessionId,
        bytes32 indexed gatewayId,
        address indexed payer,
        uint256 depositAmount,
        uint256 ratePerMinute,
        uint256 openedAt,
        uint8 speed
    );
    event SessionSettled(
        bytes32 indexed sessionId,
        address indexed payer,
        address indexed recipient,
        uint256 secondsUsed,
        uint256 charged,
        uint256 refunded
    );
    event SessionRefunded(bytes32 indexed sessionId, address indexed payer, uint256 refunded);
    event BurstPaid(
        bytes32 indexed challengeId,
        bytes32 indexed gatewayId,
        address indexed payer,
        address recipient,
        uint256 secondsUsed,
        uint256 charged,
        uint256 maxBudget
    );

    address public immutable token;
    address public immutable operator;
    address private immutable _admin;

    mapping(bytes32 gatewayId => Gateway) public gateways;
    mapping(bytes32 sessionId => Session) public sessions;
    mapping(address payer => mapping(bytes32 challengeId => bool)) private _paidChallenges;

    // Bounds rate, cap, and (via the cap) deposit, in the token's raw units. In particular
    // ((MAX_AMOUNT + 1) * 60 + MAX_AMOUNT - 1) fits comfortably into uint256.
    uint256 private constant MAX_AMOUNT = type(uint128).max;
    uint256 private _gatewayNonce;
    uint256 private _sessionNonce;
    uint256 private _lock = 1;

    constructor(address token_, address operator_) {
        if (token_.code.length == 0) revert InvalidToken(token_);
        if (operator_ == address(0)) revert InvalidOperator();
        token = token_;
        operator = operator_;
        _admin = msg.sender;
    }

    modifier nonReentrant() {
        if (_lock != 1) revert ReentrantCall();
        _lock = 2;
        _;
        _lock = 1;
    }

    function registerGateway(string calldata name, uint256 ratePerMinute)
        external
        nonReentrant
        returns (bytes32 gatewayId)
    {
        if (ratePerMinute == 0 || ratePerMinute > MAX_AMOUNT) revert InvalidRate(ratePerMinute);
        gatewayId = keccak256(abi.encode(block.chainid, address(this), msg.sender, ++_gatewayNonce));
        Gateway storage gateway = gateways[gatewayId];
        gateway.owner = msg.sender;
        gateway.name = name;
        gateway.ratePerMinute = ratePerMinute;
        emit GatewayRegistered(gatewayId, msg.sender, name, ratePerMinute);
    }

    function verifyGateway(bytes32 gatewayId, uint256 maxCapPerSession, string calldata verifiedBadge)
        external
        nonReentrant
    {
        if (msg.sender != _admin) revert Unauthorized();
        Gateway storage gateway = gateways[gatewayId];
        if (gateway.owner == address(0)) revert UnknownGateway(gatewayId);
        if (maxCapPerSession == 0 || maxCapPerSession > MAX_AMOUNT) revert InvalidCap(maxCapPerSession);
        gateway.maxCapPerSession = maxCapPerSession;
        gateway.verifiedBadge = verifiedBadge;
        gateway.verified = true;
        emit GatewayVerified(gatewayId, maxCapPerSession, verifiedBadge);
    }

    function openSession(bytes32 gatewayId, uint256 depositAmount) external nonReentrant returns (bytes32 sessionId) {
        return _openSession(gatewayId, _verifiedGateway(gatewayId), depositAmount, 1);
    }

    function openMeteredSession(bytes32 gatewayId, uint256 depositAmount, uint256 expectedRate, uint8 speed)
        external
        nonReentrant
        returns (bytes32 sessionId)
    {
        Gateway storage gateway = _verifiedGateway(gatewayId);
        _checkRate(gateway.ratePerMinute, expectedRate);
        if (speed != 1 && speed != 10 && speed != 60) revert InvalidSpeed(speed);
        return _openSession(gatewayId, gateway, depositAmount, speed);
    }

    /// @notice Charge floor(rate * secondsUsed / 60), capped by the original deposit, and return the rest.
    function settleSession(bytes32 sessionId, uint256 secondsUsed)
        external
        nonReentrant
        returns (uint256 charged, uint256 refunded)
    {
        Session storage session = _authorizedOpenSession(sessionId);
        uint256 elapsed = block.timestamp - session.openedAt;
        // Equivalent to secondsUsed > elapsed * speed, without multiplying an unbounded timestamp.
        if (secondsUsed != 0 && (secondsUsed - 1) / session.speed >= elapsed) {
            revert UsageExceedsElapsed(secondsUsed, elapsed, session.speed);
        }

        uint256 depositAmount = session.depositAmount;
        uint256 rate = session.ratePerMinute;
        charged = secondsUsed >= _firstSecondAtCost(depositAmount, rate) ? depositAmount : rate * secondsUsed / 60;
        refunded = depositAmount - charged;
        session.status = SessionStatus.Settled;
        session.secondsUsed = secondsUsed;
        session.charged = charged;
        session.refunded = refunded;

        _moveExact(address(this), session.recipient, charged, false);
        _moveExact(address(this), session.payer, refunded, false);
        emit SessionSettled(sessionId, session.payer, session.recipient, secondsUsed, charged, refunded);
    }

    function emergencyRefund(bytes32 sessionId) external nonReentrant returns (uint256 refunded) {
        Session storage session = _authorizedOpenSession(sessionId);
        refunded = session.depositAmount;
        session.status = SessionStatus.Refunded;
        session.refunded = refunded;
        _moveExact(address(this), session.payer, refunded, false);
        emit SessionRefunded(sessionId, session.payer, refunded);
    }

    /// @notice Charge the exact floor cost, or revert if it exceeds either the signed budget or the verified cap.
    function payForBurst(bytes32 gatewayId, bytes32 challengeId, uint256 secondsUsed, uint256 maxBudget, uint256 expectedRate)
        external
        nonReentrant
        returns (uint256 charged)
    {
        return _payForBurst(gatewayId, challengeId, secondsUsed, maxBudget, expectedRate);
    }

    /// @notice Also enforce the HTTP quote's last valid block timestamp; a late transaction doesn't pay.
    function payForBurstBefore(
        bytes32 gatewayId,
        bytes32 challengeId,
        uint256 secondsUsed,
        uint256 maxBudget,
        uint256 expectedRate,
        uint256 deadline
    ) external nonReentrant returns (uint256 charged) {
        if (block.timestamp > deadline) revert BurstExpired(deadline);
        return _payForBurst(gatewayId, challengeId, secondsUsed, maxBudget, expectedRate);
    }

    function _payForBurst(bytes32 gatewayId, bytes32 challengeId, uint256 secondsUsed, uint256 maxBudget, uint256 expectedRate)
        private
        returns (uint256 charged)
    {
        Gateway storage gateway = _verifiedGateway(gatewayId);
        uint256 rate = gateway.ratePerMinute;
        _checkRate(rate, expectedRate);
        if (_paidChallenges[msg.sender][challengeId]) revert ChallengeAlreadyPaid(challengeId);

        uint256 cap = gateway.maxCapPerSession;
        if (maxBudget == 0 || maxBudget > cap) revert InvalidBurstBudget(maxBudget, cap);
        charged = _burstCharge(rate, secondsUsed, maxBudget);
        if (charged == 0) revert EmptyBurst();
        _paidChallenges[msg.sender][challengeId] = true;
        address recipient = gateway.owner;
        _moveExact(msg.sender, recipient, charged, true);
        emit BurstPaid(challengeId, gatewayId, msg.sender, recipient, secondsUsed, charged, maxBudget);
    }

    function _openSession(bytes32 gatewayId, Gateway storage gateway, uint256 depositAmount, uint8 speed)
        private
        returns (bytes32 sessionId)
    {
        uint256 cap = gateway.maxCapPerSession;
        if (depositAmount == 0 || depositAmount > cap) revert InvalidDeposit(depositAmount, cap);
        sessionId = keccak256(abi.encode(block.chainid, address(this), gatewayId, msg.sender, ++_sessionNonce));
        uint256 rate = gateway.ratePerMinute;
        uint256 openedAt = block.timestamp;
        Session storage session = sessions[sessionId];
        session.gatewayId = gatewayId;
        session.payer = msg.sender;
        session.recipient = gateway.owner;
        session.depositAmount = depositAmount;
        session.ratePerMinute = rate;
        session.openedAt = openedAt;
        session.speed = speed;
        session.status = SessionStatus.Open;

        _moveExact(msg.sender, address(this), depositAmount, true);
        emit SessionOpened(sessionId, gatewayId, msg.sender, depositAmount, rate, openedAt, speed);
    }

    function _verifiedGateway(bytes32 gatewayId) private view returns (Gateway storage gateway) {
        gateway = gateways[gatewayId];
        if (gateway.owner == address(0)) revert UnknownGateway(gatewayId);
        if (!gateway.verified) revert UnverifiedGateway(gatewayId);
    }

    function _authorizedOpenSession(bytes32 sessionId) private view returns (Session storage session) {
        session = sessions[sessionId];
        if (session.status != SessionStatus.Open) revert SessionNotOpen(sessionId);
        if (msg.sender != operator && msg.sender != session.payer) revert Unauthorized();
    }

    function _checkRate(uint256 actual, uint256 expected) private pure {
        if (actual != expected) revert RateMismatch(expected, actual);
    }

    // First whole second whose floor price is at least cost. When secondsUsed is below this
    // threshold, rate * secondsUsed < cost * 60, so multiplying only then cannot overflow.
    function _firstSecondAtCost(uint256 cost, uint256 rate) private pure returns (uint256) {
        return (cost * 60 + rate - 1) / rate;
    }

    function _balanceOf(address account) private view returns (uint256) {
        (bool ok, bytes memory result) = token.staticcall(abi.encodeCall(IPulseToken.balanceOf, (account)));
        if (!ok || result.length != 32) revert TokenBalanceCheckFailed(account);
        return abi.decode(result, (uint256));
    }

    function _burstCharge(uint256 rate, uint256 secondsUsed, uint256 maxBudget) private pure returns (uint256) {
        if (secondsUsed >= _firstSecondAtCost(maxBudget + 1, rate)) revert BurstBudgetExceeded(maxBudget);
        return rate * secondsUsed / 60;
    }

    /// @dev Support no-return ERC-20s but reject false, malformed, fee-on-transfer, and no-op transfers.
    function _moveExact(address from, address to, uint256 amount, bool pull) private {
        if (amount == 0) return;
        uint256 fromBefore = _balanceOf(from);
        uint256 toBefore = from == to ? fromBefore : _balanceOf(to);
        _callToken(
            pull ? abi.encodeCall(IPulseToken.transferFrom, (from, to, amount))
                : abi.encodeCall(IPulseToken.transfer, (to, amount))
        );
        uint256 fromAfter = _balanceOf(from);
        if (from == to) {
            // A standard ERC-20 self-transfer still checks allowance on transferFrom, but nets to zero.
            if (fromBefore < amount || fromAfter != fromBefore) revert InexactTokenTransfer(from, to, amount);
        } else {
            uint256 toAfter = _balanceOf(to);
            if (
                fromAfter > fromBefore || toAfter < toBefore || fromBefore - fromAfter != amount
                    || toAfter - toBefore != amount
            ) revert InexactTokenTransfer(from, to, amount);
        }
    }

    function _callToken(bytes memory payload) private {
        (bool ok, bytes memory result) = token.call(payload);
        if (!ok || (result.length != 0 && (result.length != 32 || abi.decode(result, (uint256)) != 1))) {
            revert TokenTransferFailed();
        }
    }
}
