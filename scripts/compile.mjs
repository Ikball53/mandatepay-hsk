// Compile contracts/*.sol with solc-js -> artifacts/<Contract>.json { abi, bytecode }
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import solc from "solc";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const contractsDir = join(root, "contracts");
const outDir = join(root, "artifacts");
mkdirSync(outDir, { recursive: true });

const sources = {};
for (const f of readdirSync(contractsDir).filter((x) => x.endsWith(".sol"))) {
  sources[f] = { content: readFileSync(join(contractsDir, f), "utf8") };
}

const input = {
  language: "Solidity",
  sources,
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: "paris", // avoid PUSH0 so the bytecode also runs on older local EVMs (Ganache default)
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
  },
};

const output = JSON.parse(solc.compile(JSON.stringify(input)));
if (output.errors) {
  for (const e of output.errors) {
    console.log(e.severity.toUpperCase() + ": " + e.formattedMessage);
    if (e.severity === "error") process.exit(1);
  }
}

for (const [file, contracts] of Object.entries(output.contracts)) {
  for (const [name, c] of Object.entries(contracts)) {
    const artifact = { contractName: name, abi: c.abi, bytecode: "0x" + c.evm.bytecode.object };
    writeFileSync(join(outDir, `${name}.json`), JSON.stringify(artifact, null, 2));
    console.log(`compiled ${name} (${file}) — bytecode ${(c.evm.bytecode.object.length / 2).toFixed(0)} bytes`);
  }
}
console.log("artifacts written to artifacts/");
