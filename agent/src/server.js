// MandatePay dashboard server — run: npm run server  (http://localhost:3000)
// Zero-dependency HTTP server (Node built-ins + ethers).
// Default: boots a local Ganache chain, deploys contracts, seeds 3 seller
// agents and funds the demo buyer — open the page and click Buy.
// Testnet: RPC_URL=https://testnet.hsk.xyz PRIVATE_KEY=0x... \
//          TOKEN_ADDRESS=0x... GATEWAY_ADDRESS=0x... DIRECTORY_ADDRESS=0x... npm run server
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import Ganache from "ganache";
import { ethers } from "ethers";
import { HspClient } from "./hsp.js";
import { deployAll, attachAll, seedDirectory, buyTask, DEMO_SERVICES } from "./gateway.js";
import { mandateId } from "./mandate.js";

const PORT = Number(process.env.PORT || 3000);
const MODE = process.env.RPC_URL ? "testnet" : "local";
const MNEMONIC = "test test test test test test test test test test test junk";
const walletAt = (provider, i) =>
  ethers.HDNodeWallet.fromPhrase(MNEMONIC, "", `m/44'/60'/0'/0/${i}`).connect(provider);

let provider, buyer, relayer, sellers, server;
let token, gateway, directory, addresses, chainId;

async function boot() {
  if (MODE === "local") {
    server = Ganache.server({ logging: { quiet: true }, wallet: { mnemonic: MNEMONIC, totalAccounts: 10 } });
    await server.listen(8545);
    provider = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
    buyer = walletAt(provider, 1);
    relayer = walletAt(provider, 2);
    sellers = [3, 4, 5].map((i) => walletAt(provider, i));
    const deployer = walletAt(provider, 0);
    ({ token, gateway, directory, addresses } = await deployAll(deployer));
    await seedDirectory(directory, addresses.token, sellers);
    await (await token.mint(buyer.address, 100_000_000n)).wait();
    await (await token.connect(buyer).approve(addresses.gateway, ethers.MaxUint256)).wait();
  } else {
    if (!process.env.PRIVATE_KEY) throw new Error("testnet mode needs PRIVATE_KEY env");
    provider = new ethers.JsonRpcProvider(process.env.RPC_URL);
    buyer = new ethers.Wallet(process.env.PRIVATE_KEY, provider);
    relayer = buyer;
    addresses = {
      token: process.env.TOKEN_ADDRESS,
      gateway: process.env.GATEWAY_ADDRESS,
      directory: process.env.DIRECTORY_ADDRESS,
    };
    ({ token, gateway, directory } = attachAll(addresses, buyer));
  }
  chainId = Number((await provider.getNetwork()).chainId);
}

const hsp = new HspClient({
  mode: process.env.HSP_MODE === "live" ? "live" : "sim",
  executor: async (order, mandate, signature) => {
    const tx = await gateway.connect(relayer).settle(mandate, signature);
    const rc = await tx.wait();
    return { tx_hash: rc.hash, mandate_id: mandateId(mandate) };
  },
});

const json = (v) => JSON.stringify(v, (k, x) => (typeof x === "bigint" ? x.toString() : x));

async function listAgents() {
  const count = Number(await directory.agentCount());
  const out = [];
  for (let i = 0; i < count; i++) {
    const a = await directory.getAgent(i);
    out.push({
      id: i, payee: a.payee, name: a.name, service: a.service,
      priceToken: a.priceToken, priceAmount: a.priceAmount.toString(),
      priceDisplay: `${ethers.formatUnits(a.priceAmount, 6)} mUSDC`,
      endpoint: a.endpoint, active: a.active,
    });
  }
  return out;
}

async function listSettlements() {
  // Gateway deployed ~block 36380900 (testnet); querying from genesis makes
  // public RPCs reject the range. Start just before deployment instead.
  const events = await gateway.queryFilter(gateway.filters.Settled, 36380000, "latest");
  return events.slice(-20).reverse().map((e) => ({
    mandateId: e.args.mandateId,
    payer: e.args.payer,
    payee: e.args.payee,
    token: e.args.token,
    amount: e.args.amount.toString(),
    amountDisplay: `${ethers.formatUnits(e.args.amount, 6)} mUSDC`,
    memoHash: e.args.memoHash,
    txHash: e.transactionHash,
    block: e.blockNumber,
  }));
}

const dashboardHtml = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "dashboard.html"), "utf8");

const httpServer = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  res.setHeader("Access-Control-Allow-Origin", "*");
  try {
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(dashboardHtml);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/status") {
      const out = {
        mode: MODE, chainId, hspMode: hsp.mode, addresses,
        buyer: buyer.address,
        buyerMusdc: ethers.formatUnits(await token.balanceOf(buyer.address), 6),
        buyerNonce: (await gateway.nonces(buyer.address)).toString(),
        explorer: chainId === 133 ? "https://testnet-explorer.hskchain.net" : chainId === 177 ? "https://hsk.blockscout.com" : null,
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(json(out));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/agents") {
      const agents = await listAgents();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(json(agents));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/settlements") {
      const settlements = await listSettlements();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(json(settlements));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/buy") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { agentId, taskId } = JSON.parse(body || "{}");
      const receipt = await buyTask({
        provider, buyer, gateway, directory, hsp,
        agentId: Number(agentId ?? 0),
        taskId: taskId || `task-${Date.now().toString(36)}`,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(json({
        ok: true,
        orderId: receipt.order.payment_request_id,
        mandateId: receipt.mandateId,
        txHash: receipt.payment.tx_hash,
        status: receipt.queried.status,
        simulatedGateway: !!receipt.order.simulated,
        amount: receipt.mandate.amount.toString(),
        payer: receipt.mandate.payer,
        payee: receipt.mandate.payee,
      }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(json({ error: "not found" }));
  } catch (e) {
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(json({ error: e?.shortMessage ?? e?.message ?? String(e) }));
    }
  }
});

await boot();
httpServer.listen(PORT, () => {
  console.log(`MandatePay dashboard: http://localhost:${PORT}  (mode=${MODE}, chain=${chainId}, hsp=${hsp.mode})`);
  console.log(`  gateway:   ${addresses.gateway}`);
  console.log(`  directory: ${addresses.directory}`);
  console.log(`  token:     ${addresses.token}`);
});
