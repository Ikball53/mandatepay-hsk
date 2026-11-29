// Measure the REAL mainnet cost of deploying MandatePay contracts.
// Uses live HSK mainnet RPC only (no transaction is sent, no funds needed):
//   - eth_estimateGas for each contract creation
//   - eth_gasPrice (live base fee)
//   - GasPriceOracle.getL1Fee() for the OP-stack L1 data fee
// HSK price is a market snapshot (see HSK_USD below) — re-check before paying.
// Run: npm run estimate
import { ethers } from "ethers";
import { loadArtifact } from "../agent/src/gateway.js";

const MAINNET_RPC = "https://mainnet.hsk.xyz";
const GAS_PRICE_ORACLE = "0x420000000000000000000000000000000000000F";
const ORACLE_ABI = ["function getL1Fee(bytes calldata _data) external view returns (uint256)"];
// HSK/USD snapshot 28 Nov 2026 (Coinbase $0.07727, Gate $0.08044, DefiLlama $0.08).
const HSK_USD = 0.08;

const provider = new ethers.JsonRpcProvider(MAINNET_RPC);
const oracle = new ethers.Contract(GAS_PRICE_ORACLE, ORACLE_ABI, provider);
const from = "0x0000000000000000000000000000000000000001"; // estimate only; no tx sent

const gasPrice = await provider.getFeeData().then((f) => f.gasPrice);
console.log(`HSK mainnet (chain 177) — live gasPrice: ${ethers.formatUnits(gasPrice, "gwei")} gwei`);
console.log(`HSK price snapshot: $${HSK_USD} (28 Nov 2026)\n`);

console.log("contract              | deploy gas | L2 fee (HSK) | L1 fee (HSK) | total HSK  | total USD");
console.log("----------------------|------------|--------------|--------------|------------|----------");
let grandTotal = 0n;
for (const name of ["SettlementGateway", "AgentDirectory", "MockUSDC"]) {
  const { bytecode } = loadArtifact(name);
  const gas = await provider.estimateGas({ from, data: bytecode });
  const l1Fee = await oracle.getL1Fee(bytecode);
  const l2Fee = gas * gasPrice;
  const total = l2Fee + l1Fee;
  grandTotal += total;
  const usd = Number(ethers.formatEther(total)) * HSK_USD;
  console.log(
    `${name.padEnd(21)} | ${gas.toString().padStart(10)} | ${ethers.formatEther(l2Fee).padStart(12)} | ${ethers.formatEther(l1Fee).padStart(12)} | ${ethers.formatEther(total).padStart(10)} | $${usd.toFixed(4)}`
  );
}
// One settle() call (ERC-20 path) for context: ~95k gas on local tests.
const settleGas = 120_000n;
const settleL2 = settleGas * gasPrice;
console.log(
  `${"settle() call (~120k gas)".padEnd(21)} | ${settleGas.toString().padStart(10)} | ${ethers.formatEther(settleL2).padStart(12)} | ${"~0".padStart(12)} | ${ethers.formatEther(settleL2).padStart(10)} | $${(Number(ethers.formatEther(settleL2)) * HSK_USD).toFixed(4)}`
);
console.log("----------------------|------------|--------------|--------------|------------|----------");
console.log(`ALL THREE CONTRACTS   |            |              |              | ${ethers.formatEther(grandTotal).padStart(10)} | $${(Number(ethers.formatEther(grandTotal)) * HSK_USD).toFixed(4)}`);
console.log("\nNote: MockUSDC is demo-only and would NOT be deployed on mainnet (real");
console.log("settlement uses a real stablecoin). Gateway + Directory only:");
const gd = await (async () => {
  let t = 0n;
  for (const name of ["SettlementGateway", "AgentDirectory"]) {
    const { bytecode } = loadArtifact(name);
    const gas = await provider.estimateGas({ from, data: bytecode });
    t += gas * gasPrice + (await oracle.getL1Fee(bytecode));
  }
  return t;
})();
console.log(`Gateway + Directory = ${ethers.formatEther(gd)} HSK ≈ $${(Number(ethers.formatEther(gd)) * HSK_USD).toFixed(4)} — that is the whole mainnet deploy cost if selected/winning.`);
console.log("\nNo mainnet faucet exists: mainnet HSK must be bought (CEX: HTX/MEXC/Gate/KuCoin/Kraken)");
console.log("or bridged as HSK ERC-20 from Ethereum. Deploy is only required IF the team");
console.log("is selected for Demo Day or wins — submission itself runs on testnet (free faucet).");
