import { randomUUID } from "node:crypto";

const base = process.env.PAY3_API_URL;
const token = process.env.PAY3_MCP_TOKEN;
if (!base || !token) {
  console.error("Set PAY3_API_URL and PAY3_MCP_TOKEN. This check never initiates a payment.");
  process.exit(1);
}
const url = new URL(base);
if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
  console.error("Use HTTPS or a loopback HTTP API.");
  process.exit(1);
}
async function rpc(method, params, id) {
  const response = await fetch(base.replace(/\/$/, "") + "/mcp", {
    method: "POST", signal: AbortSignal.timeout(20000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  if (!response.ok) throw Error("MCP HTTP " + response.status);
  const body = await response.json();
  if (body.error) throw Error("MCP request failed: " + method);
  return body.result;
}
try {
  await rpc("initialize", {
    protocolVersion: "2025-03-26", capabilities: {},
    clientInfo: { name: "pay3-recovery-smoke", version: "1.0.0" },
  }, 1);
  const list = await rpc("tools/list", {}, 2);
  const names = new Set(list.tools.map(tool => tool.name));
  for (const name of ["x402_recoverable_fetch", "x402_recovery_status", "x402_reconcile"]) {
    if (!names.has(name)) throw Error("Missing tool: " + name);
  }
  console.log("OK recovery tools listed");
  const status = await rpc("tools/call", {
    name: "x402_recovery_status", arguments: { id: "smoke-" + randomUUID() },
  }, 3);
  if (!status.isError) throw Error("Unknown recovery ID unexpectedly succeeded");
  const message = status.content?.find(item => item.type === "text")?.text ?? "";
  if (!message.includes("Recovery record not found")) throw Error("Unexpected status response");
  console.log("OK authenticated status lookup rejects unknown ID");
  console.log("No payment requested.");
} catch (error) {
  console.error("FAIL", error instanceof Error ? error.message : "MCP smoke failed");
  process.exitCode = 1;
}
