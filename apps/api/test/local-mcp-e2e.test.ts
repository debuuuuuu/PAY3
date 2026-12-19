import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import express from "express";
import { Keypair } from "@stellar/stellar-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { prisma } from "@pay3/database";
import { evaluatePolicy } from "@pay3/policy-engine";
import { createApp } from "../src/app.js";
import { createRecoveryService } from "../src/recovery-service.js";
import { recoveryStore } from "../src/recovery-store.js";
import { mcpX402Fetch } from "../src/mcp-service.js";
import { executeX402Fetch } from "../src/x402-service.js";
import { parseX402PaymentHeader } from "../src/x402.js";
import { hashSep53Message } from "../src/sep53.js";
import type { executeTransfer } from "../src/transfer-service.js";

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return "http://127.0.0.1:" + address.port;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

async function connect(url: string, token?: string) {
  const client = new Client({ name: "local-recovery-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url + "/mcp"), {
    requestInit: token ? { headers: { Authorization: "Bearer " + token } } : undefined,
  }));
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ type: string; text?: string }>;
  assert.equal(content[0]?.type, "text");
  return { error: result.isError === true, data: JSON.parse(content[0].text!) };
}

test("local hosted MCP recovers a paid result with PostgreSQL and one simulated settlement", async t => {
  const db = new URL(process.env.DATABASE_URL ?? "invalid:");
  assert.equal(process.env.PAY3_LOCAL_E2E, "1", "Run through the local test runner");
  assert.equal(process.env.DATABASE_URL, process.env.PAY3_TEST_DATABASE_URL);
  assert.ok(["127.0.0.1", "localhost"].includes(db.hostname) && /^\/pay3_recovery_test_[a-f0-9]+$/.test(db.pathname));
  const clients: Client[] = [];
  const servers: Server[] = [];
  const ledger = new Set<string>();
  let proofRequests = 0;
  let dropNextProof = true;
  let web: ChildProcess | undefined;
  const recipient = Keypair.random().publicKey();
  const catalog = { report: "local test report", value: 42 };
  const provider = express();
  provider.use(express.json());
  provider.get("/catalog", (req, res) => {
    const proof = parseX402PaymentHeader(req.get("X-Payment"));
    if (!proof || !ledger.has(proof)) {
      res.status(402).json({ x402Version: 1, accepts: [{ amount: "0.25", asset: "XLM", payTo: recipient }] });
      return;
    }
    proofRequests++;
    if (dropNextProof) { dropNextProof = false; res.socket?.destroy(); return; }
    res.json(catalog);
  });
  provider.post("/mcp", async (req, res) => {
    const server = new McpServer({ name: "local-catalog-provider", version: "1.0.0" });
    server.registerTool("provider_stats", { inputSchema: {} }, async () => ({
      content: [{ type: "text", text: JSON.stringify({ payments: ledger.size, proofRequests }) }],
    }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } finally { void transport.close(); void server.close(); }
  });
  try {
    const providerServer = createServer(provider); servers.push(providerServer);
    const providerUrl = await listen(providerServer);
    const url = providerUrl + "/catalog";
    const rules = {
      durationHours: 1, dailyBudget: "10", asset: "XLM", perTxMax: "2",
      approvalAbove: "1", allowedActions: ["x402_fetch"], blockedNotes: [],
    };
    const simulatedTransfer: typeof executeTransfer = async input => {
      const session = await prisma.aiSession.findFirstOrThrow({
        where: { id: input.sessionId, userId: input.userId }, include: { policy: true },
      });
      const decision = evaluatePolicy({
        action: "x402_fetch", asset: input.asset, amount: input.amount, recipient: input.recipient,
      }, { rules: session.policy!.rulesJson as typeof rules, sessionActive: session.status === "active" });
      if (decision.decision !== "AUTO_EXECUTE") throw new Error("Simulated policy rejected payment");
      const hash = randomBytes(32).toString("hex");
      await prisma.transaction.create({ data: {
        userId: input.userId, sessionId: input.sessionId, idempotencyKey: input.idempotencyKey,
        action: "x402_fetch", asset: input.asset, amount: input.amount, recipient: input.recipient,
        status: "SUCCESS", stellarTransactionHash: hash, policyDecision: decision.decision,
      } });
      ledger.add(hash);
      return { transaction: { status: "SUCCESS", stellarTransactionHash: hash } } as unknown as Awaited<ReturnType<typeof executeTransfer>>;
    };
    const recoveryService = createRecoveryService({
      store: recoveryStore, allowedUrls: () => [url],
      fetchPaid: (ctx, args) => mcpX402Fetch(ctx, args, input =>
        executeX402Fetch(input, { executeTransfer: simulatedTransfer })),
    });
    const apiServer = createServer(createApp({ recoveryService })); servers.push(apiServer);
    const api = await listen(apiServer);
    const wallet = Keypair.random();
    const post = async (path: string, body: unknown) => fetch(api + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const challengeResponse = await post("/auth/challenge", { publicKey: wallet.publicKey() });
    assert.equal(challengeResponse.status, 200);
    const challenge = await challengeResponse.json() as { nonce: string; message: string };
    const signature = wallet.sign(hashSep53Message(challenge.message)).toString("base64");
    const login = await post("/auth/verify", { publicKey: wallet.publicKey(), nonce: challenge.nonce, signature });
    assert.equal(login.status, 200);
    const { user } = await login.json() as { user: { id: string } };
    const cookie = login.headers.getSetCookie().find(c => c.startsWith("pay3_recovery_owner="))?.split(";")[0];
    assert.ok(cookie);
    const policy = await prisma.policy.create({ data: { userId: user.id, name: "local test", rulesJson: rules } });
    async function session(policyId = policy.id) {
      const token = randomBytes(32).toString("hex");
      const row = await prisma.aiSession.create({ data: {
        userId: user.id, policyId, clientType: "test", status: "active",
        mcpTokenHash: createHash("sha256").update(token).digest("hex"),
      } });
      return { token, id: row.id };
    }
    const buyerSession = await session();
    const otherSession = await session();
    const buyer = await connect(api, buyerSession.token); clients.push(buyer);
    const other = await connect(api, otherSession.token); clients.push(other);
    const catalogMcp = await connect(providerUrl); clients.push(catalogMcp);
    const names = (await buyer.listTools()).tools.map(tool => tool.name);
    for (const name of ["x402_recoverable_fetch", "x402_recovery_status", "x402_reconcile"]) assert.ok(names.includes(name));
    const unauth = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    assert.equal(unauth.status, 401);
    const input = { url, max_amount: "0.5", idempotency_key: "local-purchase" };
    const first = await call(buyer, "x402_recoverable_fetch", input);
    assert.equal(first.error, false);
    assert.equal(first.data.state, "REVIEW");
    assert.equal(ledger.size, 1);
    t.diagnostic("Hosted MCP purchase: simulated settlement saved, provider response dropped.");
    const id = first.data.id;
    const repeats = await Promise.all(Array.from({ length: 6 }, () => call(buyer, "x402_recoverable_fetch", input)));
    for (const repeat of repeats) assert.equal(repeat.data.id, id);
    assert.equal((await call(other, "x402_recovery_status", { id })).error, true);
    assert.equal((await call(buyer, "x402_recoverable_fetch", { ...input, max_amount: "0.6" })).error, true);
    const dashboardBefore = await fetch(api + "/recovery", { headers: { Cookie: cookie } });
    assert.equal(dashboardBefore.status, 200);
    assert.equal((await dashboardBefore.json() as { purchases: Array<{ id: string; state: string }> }).purchases[0]?.state, "REVIEW");
    const recovered = await call(buyer, "x402_reconcile", { id });
    assert.equal(recovered.data.state, "COMPLETE");
    assert.deepEqual(recovered.data.result.response, catalog);
    assert.equal((await call(buyer, "x402_recovery_status", { id })).data.resultDigest, recovered.data.resultDigest);
    await call(buyer, "x402_reconcile", { id });
    const stats = await call(catalogMcp, "provider_stats");
    assert.deepEqual(stats.data, { payments: 1, proofRequests: 2 });
    assert.equal(await prisma.transaction.count({ where: { userId: user.id, action: "x402_fetch" } }), 1);
    const dashboardAfter = await fetch(api + "/recovery", { headers: { Cookie: cookie } });
    const data = await dashboardAfter.json() as { purchases: Array<Record<string, unknown>> };
    assert.equal(data.purchases[0]?.id, id);
    assert.equal(data.purchases[0]?.state, "COMPLETE");
    assert.ok(!("resultJson" in data.purchases[0]) && !("paymentKey" in data.purchases[0]));
    assert.equal((await fetch(api + "/recovery")).status, 401);
    assert.equal((await fetch(api + "/recovery", { headers: { Cookie: cookie, Origin: "https://untrusted.example" } })).status, 403);
    t.diagnostic("Recovery COMPLETE; PostgreSQL has one transaction, provider confirms one simulated payment, dashboard updated.");

    const normal = await call(buyer, "x402_recoverable_fetch", { ...input, idempotency_key: "normal-purchase" });
    assert.equal(normal.data.state, "COMPLETE");
    assert.deepEqual(normal.data.result.response, catalog);
    assert.equal(ledger.size, 2);
    const overLimit = await call(buyer, "x402_recoverable_fetch", {
      ...input, max_amount: "0.1", idempotency_key: "over-limit",
    });
    assert.equal(overLimit.data.state, "REVIEW");
    assert.equal(ledger.size, 2);
    const limitedPolicy = await prisma.policy.create({ data: {
      userId: user.id, name: "restricted test", rulesJson: { ...rules, perTxMax: "0.1" },
    } });
    const limitedSession = await session(limitedPolicy.id);
    const limited = await connect(api, limitedSession.token); clients.push(limited);
    const rejected = await call(limited, "x402_recoverable_fetch", { ...input, idempotency_key: "policy-reject" });
    assert.equal(rejected.data.state, "REVIEW");
    assert.equal(ledger.size, 2);
    assert.equal(await prisma.transaction.count({ where: { userId: user.id } }), 2);
    await prisma.aiSession.update({ where: { id: otherSession.id }, data: { status: "revoked" } });
    const revoked = await fetch(api + "/mcp", {
      method: "POST", headers: { Authorization: "Bearer " + otherSession.token, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(revoked.status, 403);
    t.diagnostic("Normal purchase succeeded; amount cap, policy rejection and revoked session blocked extra payments.");

    if (process.env.PAY3_TEST_WEB === "1") {
      const portProbe = createNetServer();
      await new Promise<void>(resolve => portProbe.listen(0, "127.0.0.1", resolve));
      const address = portProbe.address();
      assert.ok(address && typeof address !== "string");
      const port = address.port;
      await new Promise<void>(resolve => portProbe.close(() => resolve()));
      const webUrl = "http://127.0.0.1:" + port;
      web = spawn(process.execPath, [
        "../../node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port),
      ], {
        cwd: "apps/web", env: { ...process.env, NODE_ENV: "development",
          API_PROXY_ORIGIN: api, NEXT_PUBLIC_API_URL: "/api", NEXT_TELEMETRY_DISABLED: "1" },
        stdio: "ignore",
      });
      let ready = false;
      for (let i = 0; i < 100; i++) {
        if (web.exitCode !== null) throw new Error("Next.js exited before becoming ready");
        try {
          const page = await fetch(webUrl + "/dashboard/recovery", { signal: AbortSignal.timeout(15000) });
          if (page.ok) {
            const html = await page.text();
            assert.ok(html.includes("Dashboard — Pay3") && html.includes("dashboard_recovery_page"), "Recovery route must render");
            ready = true; break;
          }
        } catch (error) { if (i === 99) throw error; }
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      assert.ok(ready, "Next.js dashboard did not start");
      const proxyChallenge = await fetch(webUrl + "/api/auth/challenge", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publicKey: wallet.publicKey() }),
      });
      assert.equal(proxyChallenge.status, 200);
      const c = await proxyChallenge.json() as { nonce: string; message: string };
      const proxyLogin = await fetch(webUrl + "/api/auth/verify", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publicKey: wallet.publicKey(), nonce: c.nonce,
          signature: wallet.sign(hashSep53Message(c.message)).toString("base64") }),
      });
      assert.equal(proxyLogin.status, 200);
      const proxyCookie = proxyLogin.headers.getSetCookie().find(v => v.startsWith("pay3_recovery_owner="))?.split(";")[0];
      assert.ok(proxyCookie, "Signed cookie must pass through Next.js");
      const proxyData = await fetch(webUrl + "/api/recovery", { headers: { Cookie: proxyCookie } });
      assert.equal(proxyData.status, 200);
      const purchases = (await proxyData.json() as { purchases: Array<{ id: string; state: string }> }).purchases;
      assert.ok(purchases.some(p => p.id === id && p.state === "COMPLETE"));
      t.diagnostic("Next.js recovery page, wallet-login cookie and dashboard API proxy verified.");
      if (process.env.PAY3_TEST_BROWSER === "1") {
        const { checkRecoveryBrowser } = await import("./helpers/local-browser.js");
        await checkRecoveryBrowser(webUrl, proxyLogin.headers.getSetCookie(), id);
        t.diagnostic("Headless Chrome rendered the signed-in recovery dashboard and refreshed it.");
      }
    }
  } finally {
    if (web && web.exitCode === null) {
      const exited = once(web, "exit");
      web.kill("SIGTERM");
      await exited;
    }
    await Promise.all(clients.map(client => client.close()));
    for (const server of servers.reverse()) await close(server);
    await prisma.$disconnect();
  }
});
