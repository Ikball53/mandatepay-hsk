// Ethers wrappers for the MandatePay contracts.
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";
import { createMandate, signMandate, mandateId } from "./mandate.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function loadArtifact(name) {
  return JSON.parse(readFileSync(join(root, "artifacts", `${name}.json`), "utf8"));
}

export async function deployAll(signer) {
  // NOTE: ethers v6's ContractFactory.getAddress() can compute the address
  // from a stale deployment-tx nonce on fast local chains (observed: the 2nd
  // deploy reported the 1st deploy's address). Always take the address from
  // the mined receipt instead.
  const deploy = async (name) => {
    const { abi, bytecode } = loadArtifact(name);
    const c = await new ethers.ContractFactory(abi, bytecode, signer).deploy();
    await c.waitForDeployment();
    const receipt = await signer.provider.getTransactionReceipt(c.deploymentTransaction().hash);
    if (!receipt?.contractAddress) throw new Error(`no receipt for ${name} deploy`);
    return new ethers.Contract(receipt.contractAddress, abi, signer);
  };
  const token = await deploy("MockUSDC");
  const gateway = await deploy("SettlementGateway");
  const directory = await deploy("AgentDirectory");
  return {
    token, gateway, directory,
    addresses: {
      token: await token.getAddress(),
      gateway: await gateway.getAddress(),
      directory: await directory.getAddress(),
    },
  };
}

export function attachAll(addresses, runner) {
  const mk = (name, address) => {
    const { abi } = loadArtifact(name);
    return new ethers.Contract(address, abi, runner);
  };
  return {
    token: mk("MockUSDC", addresses.token),
    gateway: mk("SettlementGateway", addresses.gateway),
    directory: mk("AgentDirectory", addresses.directory),
  };
}

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** Demo catalogue of seller agents (price in mUSDC base units, 6 decimals). */
export const DEMO_SERVICES = [
  { name: "DataScout", service: "On-chain market brief: top HSKSwap movers + whale flows, delivered as a signed report.", price: 2_000_000n, endpoint: "a2a://datascout.hsk/brief" },
  { name: "TranslateBot", service: "Indonesian -> English translation, per page, human-grade.", price: 500_000n, endpoint: "a2a://translatebot.hsk/id-en" },
  { name: "Summarizer", service: "Research-paper summary with key claims + sources, per document.", price: 1_000_000n, endpoint: "a2a://summarizer.hsk/paper" },
];

/** Seed the directory with the demo sellers (each uses its own signer). */
export async function seedDirectory(directory, tokenAddress, sellers) {
  const ids = [];
  for (let i = 0; i < DEMO_SERVICES.length; i++) {
    const s = DEMO_SERVICES[i];
    const tx = await directory
      .connect(sellers[i])
      .registerAgent(s.name, s.service, tokenAddress, s.price, s.endpoint);
    await tx.wait();
    ids.push(i);
  }
  return ids;
}

/**
 * Full pay-per-task flow for one purchase:
 * directory terms -> HSP order -> prepare -> sign mandate -> finalize -> submit (settle on-chain).
 * Returns the receipt. `hsp` is an HspClient whose executor settles via the gateway.
 */
export async function buyTask({ provider, buyer, gateway, directory, hsp, agentId, taskId }) {
  const chainId = Number((await provider.getNetwork()).chainId);
  const gatewayAddress = await gateway.getAddress();
  const agent = await directory.getAgent(agentId);
  if (!agent.active) throw new Error(`agent ${agentId} is not active`);

  const order = await hsp.createOrder({
    payee: agent.payee, token: agent.priceToken, amount: agent.priceAmount,
    tokenSymbol: "mUSDC", taskId, description: agent.service,
  });
  const prepared = await hsp.preparePayment(order);

  const nonce = await gateway.nonces(buyer.address);
  const mandate = createMandate({
    payer: buyer.address,
    payee: agent.payee,
    token: agent.priceToken,
    amount: BigInt(prepared.token_total_raw),
    nonce,
    expiry: Math.floor(Date.now() / 1000) + 15 * 60,
    taskId,
  });
  const signature = await signMandate(buyer, chainId, gatewayAddress, mandate);
  const finalized = await hsp.finalizePayment(prepared, signature);

  // The submit step executes the settlement on-chain through the gateway.
  const payment = await hsp.submitPayment(finalized, { order, mandate });
  const queried = await hsp.queryPayment(payment.payment_id);
  const id = mandateId(mandate);
  const settlement = await gateway.settlements(id);
  return { order, prepared, mandate, signature, finalized, payment, queried, mandateId: id, settlement };
}
