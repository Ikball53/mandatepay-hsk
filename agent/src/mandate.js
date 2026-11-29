// EIP-712 Payment Mandate helpers — must match SettlementGateway.sol exactly.
import { ethers } from "ethers";

export const MANDATE_TYPES = {
  Mandate: [
    { name: "payer", type: "address" },
    { name: "payee", type: "address" },
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "expiry", type: "uint256" },
    { name: "memoHash", type: "bytes32" },
  ],
};

export const GATEWAY_NAME = "MandatePay Gateway";
export const GATEWAY_VERSION = "1";

export function mandateDomain(chainId, verifyingContract) {
  return { name: GATEWAY_NAME, version: GATEWAY_VERSION, chainId, verifyingContract };
}

/** Build a Mandate object. `taskId` is the human-readable task/quote id. */
export function createMandate({ payer, payee, token, amount, nonce, expiry, taskId }) {
  return {
    payer,
    payee,
    token,
    amount: BigInt(amount),
    nonce: BigInt(nonce),
    expiry: BigInt(expiry),
    memoHash: ethers.keccak256(ethers.toUtf8Bytes(taskId)),
  };
}

export function mandateId(mandate) {
  return ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["address", "address", "address", "uint256", "uint256", "uint256", "bytes32"],
      [mandate.payer, mandate.payee, mandate.token, mandate.amount, mandate.nonce, mandate.expiry, mandate.memoHash]
    )
  );
}

export async function signMandate(wallet, chainId, gatewayAddress, mandate) {
  return wallet.signTypedData(mandateDomain(chainId, gatewayAddress), MANDATE_TYPES, mandate);
}

export function verifyMandate(chainId, gatewayAddress, mandate, signature) {
  return ethers.verifyTypedData(mandateDomain(chainId, gatewayAddress), MANDATE_TYPES, mandate, signature);
}
