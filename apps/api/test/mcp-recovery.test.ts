import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import * as z from "zod/v4";
import { executeX402Fetch } from "../src/x402-service.js";
import type { executeTransfer } from "../src/transfer-service.js";
import { parseX402PaymentHeader } from "../src/x402.js";
import { registerRecoveryTools } from "../src/recovery-tools.js";
import { createRecoveryService } from "../src/recovery-service.js";
import {
  type RecoveryRecord, type RecoveryStore, type RecoveryScope,
} from "../src/recovery-core.js";

function memoryStore() {
  const records = new Map<string, RecoveryRecord>();
  const payments = new Map<string, { hash: string }>();
  const store: RecoveryStore = {
    async claim(input) {
      const old = [...records.values()].find(r => r.userId === input.userId &&
        r.sessionId === input.sessionId && r.requestKey === input.requestKey);
      if (old) return { record: old, created: false };
      const record = { ...input, id: randomBytes(12).toString("hex") };
      records.set(record.id, record);
      return { record, created: true };
    },
    async find(scope, id) {
      const r = records.get(id);
      return r?.userId === scope.userId && r.sessionId === scope.sessionId ? r : null;
    },
    async complete(id, resultJson, resultDigest) {
      const record = { ...records.get(id)!, state: "COMPLETE", resultJson, resultDigest, failureCode: null };
      records.set(id, record); return record;
    },
    async review(id, failureCode) {
      const old = records.get(id)!;
      if (old.state === "COMPLETE") return old;
      const record = { ...old, state: "REVIEW", failureCode };
      records.set(id, record); return record;
    },
    async payment(record) { return payments.get(record.paymentKey) ?? null; },
  };
  return { store, payments };
}

async function connect(server: McpServer, name: string) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name, version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const response = await client.callTool({ name, arguments: args });
  const content = response.content as Array<{ type: string; text?: string }>;
  assert.equal(content[0]?.type, "text");
  return { error: response.isError === true, data: JSON.parse(content[0].text!) };
}

test("MCP buyer recovers a lost paid response using one simulated payment", async t => {
  const { store, payments } = memoryStore();
  const ledger = new Set<string>();
  let proofRequests = 0;
  let quotedAsset = "XLM";
  const catalog = { item: "sample report", value: 42 };
  const provider = createServer((req, res) => {
    if (req.method !== "GET" || req.url !== "/catalog") { res.writeHead(404).end(); return; }
    const proof = parseX402PaymentHeader(req.headers["x-payment"] as string | undefined);
    if (!proof || !ledger.has(proof)) {
      res.writeHead(402, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ x402Version: 1, accepts: [{ amount: "0.25", asset: quotedAsset, payTo: "G" + "A".repeat(55) }] }));
      return;
    }
    proofRequests++;
    if (proofRequests === 1) { res.destroy(); return; }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(catalog));
  });
  await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
  const address = provider.address();
  assert.ok(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port + "/catalog";
  const previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  const clients: Client[] = [];
  const servers: McpServer[] = [];
  try {
    const simulatedTransfer: typeof executeTransfer = async input => {
      assert.equal(input.amount, "0.25");
      assert.ok(input.idempotencyKey);
      let payment = payments.get(input.idempotencyKey);
      if (!payment) {
        const hash = randomBytes(32).toString("hex");
        payment = { hash };
        payments.set(input.idempotencyKey, payment);
        ledger.add(hash);
      }
      return { transaction: { status: "SUCCESS", stellarTransactionHash: payment.hash } } as unknown as Awaited<ReturnType<typeof executeTransfer>>;
    };
    async function buyer(scope: RecoveryScope) {
      const server = new McpServer({ name: "pay3-test-buyer", version: "1.0.0" });
      servers.push(server);
      const service = createRecoveryService({
        store, allowedUrls: () => [url],
        async fetchPaid(ctx, input) {
          const result = await executeX402Fetch({ ...ctx, ...input }, { executeTransfer: simulatedTransfer });
          return { status: result.status, body: {
            paid: result.paid, paymentTxHash: result.paymentTxHash, response: result.body,
          } };
        },
      });
      registerRecoveryTools(server, {
        start: input => service.start(scope, input),
        status: id => service.status(scope, id),
        reconcile: id => service.reconcile(scope, id),
      });
      const client = await connect(server, "test-agent");
      clients.push(client); return client;
    }
    const providerMcp = new McpServer({ name: "catalog-provider", version: "1.0.0" });
    servers.push(providerMcp);
    providerMcp.registerTool("provider_stats", { inputSchema: {} }, async () => ({
      content: [{ type: "text", text: JSON.stringify({ payments: ledger.size, proofRequests }) }],
    }));
    providerMcp.registerTool("read_paid_catalog", { inputSchema: { proof: z.string() } }, async ({ proof }) => {
      const response = await fetch(url, { headers: { "X-Payment": proof } });
      return { isError: !response.ok, content: [{ type: "text", text: await response.text() }] };
    });
    const providerClient = await connect(providerMcp, "test-agent");
    clients.push(providerClient);
    const pay3 = await buyer({ userId: "owner", sessionId: "buyer" });
    const other = await buyer({ userId: "owner", sessionId: "other" });
    const tools = await pay3.listTools();
    for (const name of ["x402_recoverable_fetch", "x402_recovery_status", "x402_reconcile"]) {
      assert.ok(tools.tools.some(t => t.name === name));
    }
    const input = { url, max_amount: "0.5", idempotency_key: "purchase-1" };
    const first = await call(pay3, "x402_recoverable_fetch", input);
    assert.equal(first.error, false);
    assert.equal(first.data.state, "REVIEW");
    assert.equal(ledger.size, 1);
    t.diagnostic("Purchase response lost after one simulated payment; state REVIEW.");
    const id = first.data.id;
    const duplicate = await call(pay3, "x402_recoverable_fetch", input);
    assert.equal(duplicate.data.id, id);
    assert.equal(ledger.size, 1);
    const tooLow = await call(pay3, "x402_recoverable_fetch", {
      ...input, max_amount: "0.1", idempotency_key: "purchase-over-limit",
    });
    assert.equal(tooLow.data.state, "REVIEW");
    assert.equal(ledger.size, 1);
    quotedAsset = "USDC";
    const wrongAsset = await call(pay3, "x402_recoverable_fetch", {
      ...input, idempotency_key: "purchase-wrong-asset",
    });
    assert.equal(wrongAsset.data.state, "REVIEW");
    assert.equal(ledger.size, 1);
    quotedAsset = "XLM";
    const conflict = await call(pay3, "x402_recoverable_fetch", { ...input, max_amount: "0.6" });
    assert.equal(conflict.error, true);
    assert.equal((await call(other, "x402_recovery_status", { id })).error, true);
    const recovered = await call(pay3, "x402_reconcile", { id });
    assert.equal(recovered.data.state, "COMPLETE");
    assert.deepEqual(recovered.data.result.response, catalog);
    const status = await call(pay3, "x402_recovery_status", { id });
    assert.equal(status.data.resultDigest, recovered.data.resultDigest);
    await call(pay3, "x402_reconcile", { id });
    const providerRead = await call(providerClient, "read_paid_catalog", {
      proof: "stellar-tx=" + recovered.data.result.paymentTxHash,
    });
    assert.deepEqual(providerRead.data, catalog);
    const stats = await call(providerClient, "provider_stats");
    assert.deepEqual(stats.data, { payments: 1, proofRequests: 3 });
    assert.equal(payments.size, 1);
    t.diagnostic("Reconciled to COMPLETE. Provider confirmed one simulated payment and no repeat charge.");
  } finally {
    await Promise.all(clients.map(c => c.close()));
    await Promise.all(servers.map(s => s.close()));
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    if (previousEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousEnv;
  }
});
