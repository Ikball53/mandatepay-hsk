# Demo video script — MandatePay (target 2–3 minutes)

Record after `npm run server` is up on http://localhost:3000 (local mode),
or against HSK testnet once contracts are deployed there (see README).

## Shots

1. **(0:00–0:20) Problem + what this is**
   - Show the dashboard header. Say: "AI agents can't pay each other today —
     they need a human to approve every invoice. MandatePay gives agents
     signed, single-use Payment Mandates that settle on HSK Chain through
     HashKey's HSP flow."
2. **(0:20–0:50) Discovery**
   - Show the three seller agents (DataScout 2 mUSDC, TranslateBot 0.5,
     Summarizer 1.0). "Sellers register on-chain in the AgentDirectory with
     their price and endpoint — any buyer agent can discover them."
3. **(0:50–1:40) The payment (the core demo)**
   - Click **Buy task** on TranslateBot. Narrate the steps as they happen:
     HSP `create_order` → `prepare_payment` locks the exact quote →
     buyer signs an EIP-712 mandate → `finalize_payment` →
     `submit_payment` → SettlementGateway verifies the signature, checks
     expiry + nonce, and settles on-chain.
   - Show the receipt (mandate id, tx hash, "confirmed") and the buyer
     balance dropping 100 → 99.5 mUSDC.
4. **(1:40–2:10) The receipt is on-chain**
   - Scroll to Settlements: the payment appears with payer, payee, amount,
     mandate id and tx hash. "Every payment is an auditable receipt —
     that is the HSP mandate model."
5. **(2:10–2:30) Safety (quick terminal cut)**
   - Show `npm test` output (20 passed): replay, expired mandate, forged
     signature, cancelled mandate and missing allowance all revert.
6. **(2:30–end) Close**
   - "Runs today on HSK testnet with free faucet HSK. Mainnet deploy for the
     two real contracts costs under $0.10 at live gas prices — only needed if
     we are selected for Demo Day. HSP live mode flips on with
     `HSP_MODE=live`."

## Recording notes
- Record the dashboard at 1280×800, terminal at a readable font size.
- Keep the HSP "SIMULATED GATEWAY" badge visible and say it out loud:
  the gateway simulation is labelled, the settlement itself is a real
  on-chain transaction.
- Do NOT show any private key on screen (local demo keys are public
  test keys, but keep the habit).
