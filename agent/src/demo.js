// MandatePay end-to-end demo — run: npm run demo
// Default: local Ganache chain (zero funds, zero network).
// Testnet: RPC_URL=https://testnet.hsk.xyz PRIVATE_KEY=0x... TOKEN_ADDRESS=0x... \
//          GATEWAY_ADDRESS=0x... DIRECTORY_ADDRESS=0x... npm run demo
//          (get free testnet HSK at https://faucet.hsk.xyz first)
import Ganache from "ganache";
import { ethers } from "ethers";
import { HspClient } from "./hsp.js";
import { deployAll, attachAll, seedDirectory, buyTask, DEMO_SERVICES } from "./gateway.js";
import { mandateId } from "./mandate.js";

const MODE = process.env.RPC_URL ? "testnet" : "local";
const MNEMONIC = "test test test test test test test test test test test junk";
const walletAt = (provider, i) =>
  ethers.HDNodeWallet.fromPhrase(MNEMONIC, "", `m/44'/60'/0'/0/${i}`).connect(provider);

let provider, deployer, buyer, relayer, sellers, server;
if (MODE === "local") {
  server = Ganache.server({ logging: { quiet: true }, wallet: { mnemonic: MNEMONIC, totalAccounts: 10 } });
  await server.listen(8545);
  provider = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
  [deployer, buyer, relayer] = [0, 1, 2].map((i) => walletAt(provider, i));
  sellers = [3, 4, 5].map((i) => walletAt(provider, i));
} else {
  if (!process.env.PRIVATE_KEY) throw new Error("testnet mode needs PRIVATE_KEY env");
  provider = new ethers.JsonRpcProvider(process.env.RPC_URL);
  deployer = new ethers.Wallet(process.env.PRIVATE_KEY, provider);
  buyer = deployer;
  relayer = deployer;
  sellers = [deployer, deployer, deployer];
}

const chainId = Number((await provider.getNetwork()).chainId);
console.log(`\n=== MandatePay demo — ${MODE} (chain ${chainId}) ===\n`);

let token, gateway, directory, addresses;
if (MODE === "local" || !process.env.GATEWAY_ADDRESS) {
  ({ token, gateway, directory, addresses } = await deployAll(deployer));
  console.log("deployed:");
  console.log("  MockUSDC          ", addresses.token);
  console.log("  SettlementGateway ", addresses.gateway);
  console.log("  AgentDirectory    ", addresses.directory);
  await seedDirectory(directory, addresses.token, sellers);
  console.log(`seeded ${DEMO_SERVICES.length} seller agents: ${DEMO_SERVICES.map((s) => s.name).join(", ")}`);
  await (await token.mint(buyer.address, 100_000_000n)).wait();
  await (await token.connect(buyer).approve(addresses.gateway, ethers.MaxUint256)).wait();
  console.log(`funded buyer ${buyer.address.slice(0, 10)}… with 100 mUSDC + gateway approval`);
} else {
  addresses = {
    token: process.env.TOKEN_ADDRESS,
    gateway: process.env.GATEWAY_ADDRESS,
    directory: process.env.DIRECTORY_ADDRESS,
  };
  ({ token, gateway, directory } = attachAll(addresses, buyer));
  console.log("attached to existing contracts:", addresses);
}

const hsp = new HspClient({
  mode: process.env.HSP_MODE === "live" ? "live" : "sim",
  executor: async (order, mandate, signature) => {
    const tx = await gateway.connect(relayer).settle(mandate, signature);
    const rc = await tx.wait();
    return { tx_hash: rc.hash, mandate_id: mandateId(mandate) };
  },
});
console.log(`HSP mode: ${hsp.mode} (live = official MCP at https://mcp-qa.hashkeymerchant.com/)\n`);

const taskId = `task-brief-${Date.now().toString(36)}`;
console.log(`buyer asks DataScout (agent 0) for an on-chain market brief — task ${taskId}`);
const r = await buyTask({ provider, buyer, gateway, directory, hsp, agentId: 0, taskId });

console.log("\n--- receipt ---");
console.log("HSP order:      ", r.order.payment_request_id, `(simulated: ${!!r.order.simulated})`);
console.log("quote locked:   ", r.prepared.token_total_raw, "mUSDC base units (2.00 mUSDC)");
console.log("mandate id:     ", r.mandateId);
console.log("payer:          ", r.mandate.payer);
console.log("payee:          ", r.mandate.payee);
console.log("settlement tx:  ", r.payment.tx_hash);
console.log("HSP status:     ", r.queried.status);
console.log("on-chain record:", `amount=${r.settlement.amount} token=mUSDC ts=${r.settlement.timestamp}`);
console.log("buyer mUSDC now:", ethers.formatUnits(await token.balanceOf(buyer.address), 6));
console.log("seller mUSDC now:", ethers.formatUnits(await token.balanceOf(r.mandate.payee), 6));
console.log("\nDemo complete. What you just saw, end to end:");
console.log("  discover (AgentDirectory) -> HSP create_order -> prepare_payment");
console.log("  -> EIP-712 mandate signed by buyer -> finalize -> submit_payment");
console.log("  -> SettlementGateway verified the signature + settled on-chain.");
if (server) await server.close();
