# MandatePay — pay-per-task agent-to-agent settlement on HSK Chain

**HSK Chain Horizon Hackathon · Seoul (DoraHacks) — Track 2: Agent Payments & A2A Settlement**

AI agents can't pay each other today: every invoice needs a human to approve
and sign. MandatePay gives agents **signed, single-use Payment Mandates**
(EIP-712) that settle on HSK Chain through the HSP mandate flow — discover a
seller agent on-chain, get its payment terms, sign a mandate, and the gateway
verifies + executes the payment. Every payment leaves an auditable on-chain
receipt.

## Why Track 2 (not Track 1)

| | Track 1: AI Agent Trading | Track 2: Agent Payments (this entry) |
|---|---|---|
| Capital needed | Real trading funds (or paper trading, which judges discount) | **None** — settlement uses mock stablecoin on testnet |
| Testnet cost | HSKSwap testnet pools are thin; real PnL needs real funds | **Free** — official testnet faucet covers all gas |
| Differentiator | Many trading-bot entries | Mandate + on-chain receipt model, few direct competitors |
| HSP fit | — | Built exactly on the HSP flow (mandate → signature → gateway) |

Track 1 was rejected on the free-only constraint: a trading agent that never
trades real funds is a simulation, and the user has no funds to trade with.
Track 2 is fully buildable, testable and demoable for $0.

## Architecture

```
Buyer agent ──► AgentDirectory (on-chain A2A discovery: name, service, price, endpoint)
     │  HSP create_order  →  payment terms / Cart Mandate (x402-style)
     │  HSP prepare_payment → exact quote locked (token_total_raw)
     │  EIP-712 sign mandate (payer, payee, token, amount, nonce, expiry, memoHash)
     │  HSP finalize_payment → submit_payment
     ▼
SettlementGateway.settle(mandate, sig)   ← verifies signature, expiry, sequential
     │                                     nonce (replay-proof); pulls ERC-20 via
     │                                     transferFrom or forwards native HSK
     ▼
Settlement recorded on-chain (event + mapping) — auditable receipt
```

### Contracts (`contracts/`)
- **`SettlementGateway.sol`** — EIP-712 mandate verification + settlement
  (ERC-20 and native HSK), sequential nonces, `invalidateNonce()` cancel,
  malleability-checked `ecrecover`. No custody: funds move payer → payee
  in the same call.
- **`AgentDirectory.sol`** — on-chain registry of seller agents.
- **`MockUSDC.sol`** — 6-decimal demo stablecoin (demo/testnet only, never
  deployed on mainnet).

### Agent (`agent/src/`)
- **`mandate.js`** — EIP-712 domain/types, create/sign/verify.
- **`hsp.js`** — `HspClient` with two modes, one interface:
  - `sim` (default): in-memory HSP simulator implementing the exact tool
    flow (`create_order → prepare_payment → finalize_payment →
    submit_payment → query_payment`). Results are marked `simulated: true`
    and the UI labels them SIMULATED GATEWAY — but the submit step still
    settles **for real on-chain** through the SettlementGateway.
  - `live`: official HSP Agentic Payment MCP server
    (`https://mcp-qa.hashkeymerchant.com/`, tools `get_chain_config`,
    `create_order`, `prepare_payment`, `finalize_payment`,
    `submit_payment`, `query_payment`). Flip with `HSP_MODE=live`.
- **`gateway.js`** — deploy/attach helpers, demo catalogue, `buyTask()` flow.
- **`server.js` + `dashboard.html`** — dashboard: agents, one-click buy,
  live settlement log, balances.
- **`demo.js`** — CLI end-to-end demo with printed receipt.

## Run it (free, no keys)

```bash
npm install
npm test        # 20 checks on a local chain: full HSP flow + replay / expired /
                # forged-signature / cancelled-mandate / missing-allowance reverts
npm run demo    # CLI end-to-end demo (local Ganache)
npm run server  # dashboard at http://localhost:3000 — click "Buy task"
```

## Run it on HSK testnet (still free)

1. Get free testnet HSK: https://faucet.hsk.xyz (official faucet).
   Chain 133, RPC https://testnet.hsk.xyz,
   explorer https://testnet-explorer.hskchain.net.
2. Deploy + demo:
   ```bash
   RPC_URL=https://testnet.hsk.xyz PRIVATE_KEY=0x... npm run demo
   ```
   Note the printed contract addresses, then start the dashboard:
   ```bash
   RPC_URL=https://testnet.hsk.xyz PRIVATE_KEY=0x... \
   TOKEN_ADDRESS=0x... GATEWAY_ADDRESS=0x... DIRECTORY_ADDRESS=0x... \
   npm run server
   ```

## Mainnet deploy cost — measured live, 28 Nov 2026

Measured with `npm run estimate` (live `eth_estimateGas` + `eth_gasPrice` +
OP-stack `GasPriceOracle.getL1Fee` on mainnet RPC; HSK ≈ $0.08):

| Contract | Deploy gas | Total (HSK) | Total (USD) |
|---|---|---|---|
| SettlementGateway | 912,507 | 0.4563 | $0.0365 |
| AgentDirectory | 963,071 | 0.4816 | $0.0385 |
| MockUSDC (demo only — not deployed) | 448,339 | 0.2242 | $0.0179 |
| **Gateway + Directory (real mainnet need)** | — | **0.9379** | **≈ $0.075** |
| One `settle()` call (~120k gas) | 120,000 | 0.0600 | $0.0048 |

Live mainnet gas price at measurement: **500.001 gwei** (base fee
500,000,000,000 wei — confirmed via `eth_feeHistory`). L1 data fee is
negligible (~0.00007 HSK per deploy).

**There is NO mainnet faucet.** Mainnet HSK must be bought (HTX / MEXC /
Gate.io / KuCoin / Kraken) or bridged as HSK ERC-20 from Ethereum. The
deploy itself is cheap (~$0.08) — acquiring the ~1 HSK is the real step,
and it is only required **if** the team is selected for Demo Day or wins
(the rules require mainnet deployment only for demo-selected teams and
winners; submission runs on testnet).

## HSP integration — honest status

- The official HSP docs site (`hsp-hackathon.hashkeymerchant.com/docs`) and
  the HSP SDK repo (`github.com/project-hsp/hsp`) are **unreachable from
  this VM** (docs host fails to connect; repo returns 404 on all branches).
- The real HSP interface was recovered from a prior Track 2 entry's public
  README (Concord, Mumbai edition): MCP server
  `https://mcp-qa.hashkeymerchant.com/` with the six tools above, Cart
  Mandates in x402 v2 shape, EIP-712 `TransferWithAuthorization` /
  `PermitTransferFrom` signatures. Our `HspClient` implements that
  interface; live mode is implemented but **not verified end-to-end** from
  here (the MCP host answers behind a Cloudflare challenge from this VM).
- The demo therefore runs in `sim` mode with real on-chain settlement, and
  labels the simulation honestly in the UI and receipts.

## What still needs the parent / user

1. **DoraHacks registration + submission** (3 Dec 2026 11:00 WIB) — needs
   the user's DoraHacks account; cannot be done by an agent alone.
2. **Testnet deploy — DONE 29 Nov 2026** — MockUSDC `0x6d2cCfa58B12EF03960B8C857CA3Dfec04b3e7c1`,
   SettlementGateway `0xe5698bd3425F3a61cb1056E8c9D396fD32303977`,
   AgentDirectory `0xFB79Fa608869dEb85AbbA30e66DB580b7e23FDef`
   (chain 133). Demo settlements on-chain: `0x0908cbd9…` (block 36381002)
   and `0x7b35f9a6…` (video buy). Full record: `deployments/testnet-2026-11-29.json`.
3. **Demo video — DONE** — `demo/demo-video.mp4` (1:39, 1280×800, narrated):
   testnet dashboard, live TranslateBot buy with on-chain receipt,
   settlements table, `npm test` 20/20. Shots per `demo/DEMO_SCRIPT.md`.
4. **HSP live-mode verification** — needs a network where
   `mcp-qa.hashkeymerchant.com` is reachable (or HSP credentials from the
   organizers); flip `HSP_MODE=live` and re-run the demo.
5. **Mainnet HSK (~1 HSK, ~$0.08 + CEX withdrawal fee)** — only if selected
   for Demo Day / winning. No money spent until then.
6. **Git repo + submission link** — push this folder to GitHub (repo name
   suggestion: `mandatepay-hsk`) and attach the demo video to the DoraHacks
   submission.

## Hackathon facts (verified 28 Nov 2026)

- DoraHacks: https://dorahacks.io/hackathon/hskchainseoul/detail
- Pool 12,000 USDT (6,000/track; 1st 3,000 / 2nd 2,000 / 3rd 1,000).
  Deadline 3 Dec 2026 13:00 KST (11:00 WIB). Demo Day 5 Dec (online
  presenting allowed for non-Korea teams, in-person prioritized). Winners
  6 Dec, payout ≤ 14 working days.
- HSK testnet: chain 133, https://testnet.hsk.xyz, faucet
  https://faucet.hsk.xyz. Mainnet: chain 177, https://mainnet.hsk.xyz.
- Existing Seoul builds (24 Nov): ~15 builds incl. "AgentSettle HSK"
  (Track 2) — our differentiator: pay-per-task service marketplace +
  on-chain agent directory + cancellable mandates + full negative-test
  coverage, not a B2B procurement flow.
