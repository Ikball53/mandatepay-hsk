// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function allowance(address owner, address spender) external view returns (uint256);
    function balanceOf(address account) external view returns (uint256);
}

/// @title MandatePay Settlement Gateway
/// @notice Verifies EIP-712 Payment Mandates and executes the payment on HSK Chain.
///
/// Flow (mirrors the HSP / x402 mandate model for Track 2):
///   1. A receiving agent publishes payment terms (see AgentDirectory).
///   2. The paying agent builds a Mandate (payer, payee, token, amount, nonce,
///      expiry, memoHash = hash of the task/quote id) and signs it with EIP-712.
///   3. Anyone (payee, relayer, or the HSP Gateway) calls settle() with the
///      mandate + signature. The gateway checks expiry, sequential nonce
///      (replay protection) and the signature, then moves the funds.
///   4. The settlement is recorded on-chain (settlements mapping + Settled
///      event) so every payment is an auditable receipt.
///
/// No funds are ever custodied: ERC-20 is pulled via transferFrom (payer must
/// have approved the gateway) and native HSK is forwarded in the same call.
contract SettlementGateway {
    string public constant NAME = "MandatePay Gateway";
    string public constant VERSION = "1";

    bytes32 public immutable DOMAIN_SEPARATOR;
    bytes32 public constant MANDATE_TYPEHASH =
        keccak256(
            "Mandate(address payer,address payee,address token,uint256 amount,uint256 nonce,uint256 expiry,bytes32 memoHash)"
        );

    // secp256k1 curve order / 2 — rejects malleable signatures.
    uint256 private constant HALF_CURVE_ORDER =
        0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    struct Mandate {
        address payer;
        address payee;
        address token; // address(0) = native HSK
        uint256 amount;
        uint256 nonce;
        uint256 expiry;
        bytes32 memoHash; // keccak256(taskId / quoteId) the mandate pays for
    }

    struct Settlement {
        address payer;
        address payee;
        address token;
        uint256 amount;
        uint256 timestamp;
        bytes32 memoHash;
    }

    mapping(address => uint256) public nonces;
    mapping(bytes32 => Settlement) public settlements;

    event Settled(
        bytes32 indexed mandateId,
        address indexed payer,
        address indexed payee,
        address token,
        uint256 amount,
        bytes32 memoHash
    );
    event NonceInvalidated(address indexed payer, uint256 newNonce);

    constructor() {
        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256(bytes(NAME)),
                keccak256(bytes(VERSION)),
                block.chainid,
                address(this)
            )
        );
    }

    function mandateId(Mandate calldata m) public pure returns (bytes32) {
        return
            keccak256(
                abi.encode(
                    m.payer,
                    m.payee,
                    m.token,
                    m.amount,
                    m.nonce,
                    m.expiry,
                    m.memoHash
                )
            );
    }

    function hashMandate(Mandate calldata m) public view returns (bytes32) {
        return
            keccak256(
                abi.encodePacked(
                    "\x19\x01",
                    DOMAIN_SEPARATOR,
                    keccak256(
                        abi.encode(
                            MANDATE_TYPEHASH,
                            m.payer,
                            m.payee,
                            m.token,
                            m.amount,
                            m.nonce,
                            m.expiry,
                            m.memoHash
                        )
                    )
                )
            );
    }

    function recoverSigner(
        Mandate calldata m,
        bytes calldata sig
    ) public view returns (address) {
        require(sig.length == 65, "bad sig length");
        bytes memory b = sig;
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := mload(add(b, 32))
            s := mload(add(b, 64))
            v := byte(0, mload(add(b, 96)))
        }
        require(v == 27 || v == 28, "bad v");
        require(uint256(s) <= HALF_CURVE_ORDER, "malleable s");
        address signer = ecrecover(hashMandate(m), v, r, s);
        require(signer != address(0), "bad sig");
        return signer;
    }

    /// @notice Execute a signed mandate. Callable by anyone (payee / relayer / HSP Gateway).
    function settle(
        Mandate calldata m,
        bytes calldata sig
    ) external payable returns (bytes32 id) {
        require(block.timestamp <= m.expiry, "mandate expired");
        require(m.nonce == nonces[m.payer], "bad nonce");
        require(m.payer != address(0) && m.payee != address(0), "zero address");
        require(m.amount > 0, "zero amount");
        require(recoverSigner(m, sig) == m.payer, "bad signature");

        nonces[m.payer]++;
        id = mandateId(m);
        require(settlements[id].timestamp == 0, "already settled");

        if (m.token == address(0)) {
            require(msg.value == m.amount, "wrong native value");
            (bool ok, ) = m.payee.call{value: m.amount}("");
            require(ok, "native payout failed");
        } else {
            require(msg.value == 0, "no native value for token mandate");
            require(
                IERC20(m.token).transferFrom(m.payer, m.payee, m.amount),
                "transferFrom failed"
            );
        }

        settlements[id] = Settlement(
            m.payer,
            m.payee,
            m.token,
            m.amount,
            block.timestamp,
            m.memoHash
        );
        emit Settled(id, m.payer, m.payee, m.token, m.amount, m.memoHash);
    }

    /// @notice Void every outstanding signed mandate by bumping the payer nonce.
    function invalidateNonce() external {
        nonces[msg.sender]++;
        emit NonceInvalidated(msg.sender, nonces[msg.sender]);
    }
}
