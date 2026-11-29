// Local end-to-end test: boots an in-process Ganache chain, deploys the
// contracts, runs the full HSP mandate flow plus negative cases.
// Run: npm test        (exit 0 = all pass; no funds, no network needed)
import Ganache from "ganache";
import { ethers } from "ethers";
import { HspClient } from "../agent/src/hsp.js";
import { deployAll, seedDirectory, buyTask, DEMO_SERVICES, ZERO_ADDRESS } from "../agent/src/gateway.js";
import { createMandate, signMandate, verifyMandate } from "../agent/src/mandate.js";

let pass = 0, fail = 0;
function check(name, ok, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);
  ok ? pass++ : fail++;
}
async function expectRevert(name, promise, needle) {
  try {
    await promise;
    check(name, false, "expected revert, tx succeeded");
  } catch (e) {
    const msg = e?.shortMessage ?? e?.message ?? String(e);
    check(name, !needle || msg.includes(needle), `reverted: ${msg.slice(0, 90)}`);
  }
}

const MNEMONIC = "test test test test test test test test test test test junk";
const server = Ganache.server({ logging: { quiet: true }, wallet: { mnemonic: MNEMONIC, totalAccounts: 10 } });
await server.listen(8545);
const provider = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
// Sign locally with wallets derived from Ganache's mnemonic
// (JsonRpcSigner sends eth_signTypedData_v4 as a string, which Ganache rejects).
const wallets = [0, 1, 2, 3, 4, 5, 6].map((i) =>
  ethers.HDNodeWallet.fromPhrase(MNEMONIC, "", `m/44'/60'/0'/0/${i}`).connect(provider)
);
const [deployer, buyer, relayer, seller0, seller1, seller2] = wallets;

console.log("== deploy ==");
const { token, gateway, directory, addresses } = await deployAll(deployer);
const chainId = Number((await provider.getNetwork()).chainId);
check("chain id is local ganache (1337)", chainId === 1337, `chainId=${chainId}`);
check("contracts deployed", !!addresses.token && !!addresses.gateway && !!addresses.directory);

console.log("== directory ==");
await seedDirectory(directory, addresses.token, [seller0, seller1, seller2]);
check("agent count = 3", (await directory.agentCount()) === 3n);
const agent0 = await directory.getAgent(0);
check("agent 0 is DataScout @ 2 mUSDC", agent0.name === "DataScout" && agent0.priceAmount === 2_000_000n);

console.log("== funding ==");
await (await token.mint(buyer.address, 100_000_000n)).wait(); // 100 mUSDC
await (await token.connect(buyer).approve(addresses.gateway, ethers.MaxUint256)).wait();
check("buyer mUSDC balance = 100", (await token.balanceOf(buyer.address)) === 100_000_000n);

console.log("== HSP sim flow (buyTask) ==");
const hsp = new HspClient({
  mode: "sim",
  executor: async (order, mandate, signature) => {
    const tx = await gateway.connect(relayer).settle(mandate, signature);
    const rc = await tx.wait();
    const { mandateId } = await import("../agent/src/mandate.js");
    return { txHash: rc.hash, mandateId: mandateId(mandate) };
  },
});
const receipt = await buyTask({ provider, buyer, gateway, directory, hsp, agentId: 0, taskId: "task-brief-001" });
check("HSP order created", receipt.order.status === "created");
check("quote locked at exact amount", receipt.prepared.token_total_raw === "2000000");
check("signature recovers payer", verifyMandate(chainId, addresses.gateway, receipt.mandate, receipt.signature) === buyer.address);
check("payment confirmed", receipt.queried.status === "confirmed", `tx=${receipt.payment.tx_hash?.slice(0, 18)}…`);
check("seller received 2 mUSDC", (await token.balanceOf(agent0.payee)) === 2_000_000n);
check("buyer spent 2 mUSDC", (await token.balanceOf(buyer.address)) === 98_000_000n);
check("settlement recorded on-chain", receipt.settlement.amount === 2_000_000n && receipt.settlement.timestamp > 0n);
check("buyer nonce bumped to 1", (await gateway.nonces(buyer.address)) === 1n);

console.log("== negative cases ==");
await expectRevert(
  "replay same mandate reverts",
  gateway.connect(relayer).settle.staticCall(receipt.mandate, receipt.signature),
  "bad nonce"
);

// Expired mandate
const expired = createMandate({
  payer: buyer.address, payee: agent0.payee, token: addresses.token,
  amount: 1_000_000n, nonce: await gateway.nonces(buyer.address),
  expiry: Math.floor(Date.now() / 1000) - 60, taskId: "task-expired",
});
const expiredSig = await signMandate(buyer, chainId, addresses.gateway, expired);
await expectRevert("expired mandate reverts", gateway.connect(relayer).settle.staticCall(expired, expiredSig), "mandate expired");

// Wrong signer (seller signs a mandate that claims buyer as payer)
const forged = createMandate({
  payer: buyer.address, payee: agent0.payee, token: addresses.token,
  amount: 1_000_000n, nonce: await gateway.nonces(buyer.address),
  expiry: Math.floor(Date.now() / 1000) + 900, taskId: "task-forged",
});
const forgedSig = await signMandate(seller0, chainId, addresses.gateway, forged);
await expectRevert("forged signature reverts", gateway.connect(relayer).settle.staticCall(forged, forgedSig), "bad signature");

// Cancel: invalidate nonce, then the pre-signed mandate is dead
const doomed = createMandate({
  payer: buyer.address, payee: agent0.payee, token: addresses.token,
  amount: 1_000_000n, nonce: await gateway.nonces(buyer.address),
  expiry: Math.floor(Date.now() / 1000) + 900, taskId: "task-doomed",
});
const doomedSig = await signMandate(buyer, chainId, addresses.gateway, doomed);
await (await gateway.connect(buyer).invalidateNonce()).wait();
await expectRevert("cancelled mandate reverts", gateway.connect(relayer).settle.staticCall(doomed, doomedSig), "bad nonce");

// No allowance: fresh buyer with balance but no approval
const buyer2 = wallets[6];
await (await token.mint(buyer2.address, 5_000_000n)).wait();
const noAllow = createMandate({
  payer: buyer2.address, payee: agent0.payee, token: addresses.token,
  amount: 1_000_000n, nonce: 0n, expiry: Math.floor(Date.now() / 1000) + 900, taskId: "task-noallow",
});
const noAllowSig = await signMandate(buyer2, chainId, addresses.gateway, noAllow);
await expectRevert("missing allowance reverts", gateway.connect(relayer).settle.staticCall(noAllow, noAllowSig), "allowance");

console.log("== native HSK mandate ==");
const sellerBalBefore = await provider.getBalance(agent0.payee);
const native = createMandate({
  payer: buyer.address, payee: agent0.payee, token: ZERO_ADDRESS,
  amount: ethers.parseEther("0.05"), nonce: await gateway.nonces(buyer.address),
  expiry: Math.floor(Date.now() / 1000) + 900, taskId: "task-native-hsk",
});
const nativeSig = await signMandate(buyer, chainId, addresses.gateway, native);
const ntx = await gateway.connect(relayer).settle(native, nativeSig, { value: ethers.parseEther("0.05") });
const nrc = await ntx.wait();
// Ganache can serve a "latest" balance one block behind the receipt right
// after mining; wait until the chain's head reaches the receipt's block.
for (let i = 0; i < 50 && (await provider.getBlockNumber()) < nrc.blockNumber; i++) {
  await new Promise((r) => setTimeout(r, 100));
}
check("native HSK settled to seller", (await provider.getBalance(agent0.payee)) - sellerBalBefore === ethers.parseEther("0.05"));

console.log("== HSP sim query ==");
const q = await hsp.queryPayment(receipt.payment.payment_id);
check("queryPayment returns confirmed", q.status === "confirmed");

console.log(`\n${pass} passed, ${fail} failed`);
await server.close();
process.exit(fail ? 1 : 0);
