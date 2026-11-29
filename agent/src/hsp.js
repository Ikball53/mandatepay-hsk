// HSP (HashKey Settlement Platform) client.
//
// Two modes, one interface — the same code path the judges can flip:
//
//   HSP_MODE=sim  (default) — in-memory simulator implementing the exact HSP
//                  tool flow (create_order -> prepare_payment -> finalize_payment
//                  -> submit_payment -> query_payment). Every result is marked
//                  simulated:true and the UI labels it "SIMULATED GATEWAY".
//                  The simulated submit still settles FOR REAL on-chain through
//                  our SettlementGateway when an executor is provided.
//
//   HSP_MODE=live — talks to the official HSP Agentic Payment MCP server
//                  (https://mcp-qa.hashkeymerchant.com/) via MCP Streamable
//                  HTTP JSON-RPC: get_chain_config, create_order,
//                  prepare_payment, finalize_payment, submit_payment,
//                  query_payment. Requires HSP_API_KEY if the server asks for
//                  one. NOTE (28 Nov 2026): the MCP host answers behind a
//                  Cloudflare challenge from this VM, so live mode could not be
//                  verified here — it is implemented, documented, and opt-in;
//                  the demo + tests run in sim mode with real on-chain settlement.
//
// Mandate shape follows the HSP / x402 v2 model: the receiving agent's payment
// terms become a Cart Mandate (USD details, RFC 3339 expiry); the payer signs
// EIP-712 (TransferWithAuthorization-style mandate); the gateway verifies the
// signature and executes the on-chain payment.
export const HSP_MCP_URL = "https://mcp-qa.hashkeymerchant.com/";
export const HSP_DOCS_URL = "https://hsp-hackathon.hashkeymerchant.com/docs";

const MCP_TOOLS = ["get_chain_config", "create_order", "prepare_payment", "finalize_payment", "submit_payment", "query_payment"];

export class HspClient {
  /**
   * @param {object} opts
   * @param {"sim"|"live"} opts.mode
   * @param {string} [opts.mcpUrl]
   * @param {string} [opts.apiKey]
   * @param {(order: object, mandate: object, signature: string) => Promise<{txHash: string, mandateId: string}>} [opts.executor]
   *   Called by submit_payment to settle for real on-chain. In sim mode the
   *   executor is our SettlementGateway; in live mode HSP's gateway executes.
   */
  constructor({ mode = "sim", mcpUrl = HSP_MCP_URL, apiKey = null, executor = null } = {}) {
    this.mode = mode;
    this.mcpUrl = mcpUrl;
    this.apiKey = apiKey;
    this.executor = executor;
    this.sessionId = null;
    this.seq = 0;
    this.orders = new Map();
    this.payments = new Map();
  }

  // ---- public flow -------------------------------------------------------

  /** Receiving agent's payment terms -> HSP order + Cart Mandate. */
  async createOrder({ payee, token, amount, tokenSymbol = "mUSDC", taskId, description = "" }) {
    if (this.mode === "live") {
      return this.#mcpCall("create_order", {
        payee, token, amount: String(amount), currency: "USD", task_id: taskId, description,
      });
    }
    const id = `order_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6)}`;
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString(); // RFC 3339
    const order = {
      payment_request_id: id,
      payee, token, amount: String(amount), token_symbol: tokenSymbol, task_id: taskId,
      description,
      mandate: { type: "cart", currency: "USD", details: { amount: String(amount), token: tokenSymbol }, expires_at: expiresAt },
      status: "created",
      simulated: true,
    };
    this.orders.set(id, order);
    return order;
  }

  /** Lock the quote and return the exact amount to sign. */
  async preparePayment(order) {
    if (this.mode === "live") {
      return this.#mcpCall("prepare_payment", { payment_request_id: order.payment_request_id });
    }
    const prepared = {
      prepared_id: `prep_${order.payment_request_id}`,
      payment_request_id: order.payment_request_id,
      token_total_raw: order.amount, // exact raw amount — never re-derived
      quote_expires_at: order.mandate.expires_at,
      status: "prepared",
      simulated: true,
    };
    return prepared;
  }

  /** Attach the payer's EIP-712 signature to the prepared payment. */
  async finalizePayment(prepared, signature) {
    if (this.mode === "live") {
      return this.#mcpCall("finalize_payment", { prepared_id: prepared.prepared_id, signature });
    }
    return { ...prepared, finalized_id: `fin_${prepared.prepared_id}`, signature, status: "finalized", simulated: true };
  }

  /** Execute the payment (gateway) and return a payment id to poll. */
  async submitPayment(finalized, { order, mandate } = {}) {
    if (this.mode === "live") {
      return this.#mcpCall("submit_payment", { finalized_id: finalized.finalized_id });
    }
    const paymentId = `pay_${finalized.finalized_id}`;
    let receipt = { tx_hash: null, mandate_id: null, note: "no on-chain executor configured" };
    if (this.executor && order && mandate) {
      const r = await this.executor(order, mandate, finalized.signature);
      receipt = { tx_hash: r.tx_hash ?? r.txHash ?? null, mandate_id: r.mandate_id ?? r.mandateId ?? null };
    }
    const payment = { payment_id: paymentId, status: receipt.tx_hash ? "submitted" : "simulated", tx_hash: receipt.tx_hash, mandate_id: receipt.mandate_id, simulated: true };
    this.payments.set(paymentId, payment);
    return payment;
  }

  /** Poll until the payment is confirmed. */
  async queryPayment(paymentId) {
    if (this.mode === "live") {
      return this.#mcpCall("query_payment", { payment_id: paymentId });
    }
    const p = this.payments.get(paymentId);
    if (!p) return { payment_id: paymentId, status: "not_found", simulated: true };
    return { ...p, status: p.tx_hash ? "confirmed" : "simulated", simulated: true };
  }

  async getChainConfig() {
    if (this.mode === "live") return this.#mcpCall("get_chain_config", {});
    return { chain_id: 133, chain_name: "HSK Chain Testnet", rpc: "https://testnet.hsk.xyz", simulated: true };
  }

  // ---- MCP transport -----------------------------------------------------

  async #mcpCall(tool, args) {
    if (!MCP_TOOLS.includes(tool)) throw new Error(`unknown HSP tool: ${tool}`);
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;

    if (!this.sessionId) await this.#mcpInitialize(headers);

    const res = await fetch(this.mcpUrl, {
      method: "POST", headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: ++this.seq, method: "tools/call", params: { name: tool, arguments: args } }),
    });
    const sid = res.headers.get("Mcp-Session-Id");
    if (sid) this.sessionId = sid;
    const text = await res.text();
    const json = parseSseJson(text);
    if (json.error) throw new Error(`HSP ${tool} failed: ${JSON.stringify(json.error)}`);
    return unwrapMcpResult(json, tool);
  }

  async #mcpInitialize(headers) {
    const res = await fetch(this.mcpUrl, {
      method: "POST", headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: ++this.seq, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "mandatepay-hsk", version: "0.1.0" } } }),
    });
    const sid = res.headers.get("Mcp-Session-Id");
    if (sid) this.sessionId = sid;
    const text = await res.text();
    if (!res.ok) throw new Error(`HSP MCP initialize failed (${res.status}): ${text.slice(0, 200)}`);
    await fetch(this.mcpUrl, { // notifications/initialized
      method: "POST", headers: { ...headers, ...(this.sessionId ? { "Mcp-Session-Id": this.sessionId } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    }).catch(() => {});
  }
}

function parseSseJson(text) {
  // MCP Streamable HTTP may answer as SSE ("data: {...}") or plain JSON.
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const payload = line.startsWith("data:") ? line.slice(5).trim() : line;
    if (payload.startsWith("{")) {
      try { return JSON.parse(payload); } catch { /* keep scanning */ }
    }
  }
  throw new Error(`unparseable MCP response: ${text.slice(0, 200)}`);
}

function unwrapMcpResult(json, tool) {
  const result = json.result ?? {};
  const content = result.content ?? [];
  const textPart = content.find((c) => c.type === "text");
  if (textPart) {
    try { return JSON.parse(textPart.text); } catch { return { raw: textPart.text, tool }; }
  }
  return result;
}
