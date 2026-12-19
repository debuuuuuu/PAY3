import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import { RecoveryError } from "./recovery-core.js";

type Intent = { url: string; maxAmount: string; idempotencyKey: string };
type Handlers = {
  start: (input: Intent) => Promise<unknown>;
  status: (id: string) => Promise<unknown>;
  reconcile: (id: string) => Promise<unknown>;
};

export function registerRecoveryTools(server: McpServer, handlers: Handlers) {
  async function result(action: () => Promise<unknown>) {
    try {
      return { content: [{ type: "text" as const, text: JSON.stringify(await action()) }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text" as const,
        text: JSON.stringify({ error: error instanceof RecoveryError ? error.message : "Recovery request failed" }) }] };
    }
  }
  server.registerTool("x402_recoverable_fetch", {
    description: "Opt-in recoverable x402 purchase. May pay within session policy and max_amount. Reuse the same idempotency key when retrying.",
    inputSchema: {
      url: z.string().describe("Exact allowlisted recovery URL"),
      max_amount: z.string().describe("Maximum XLM as a decimal"),
      idempotency_key: z.string().describe("Stable key for this purchase"),
    },
  }, async ({ url, max_amount, idempotency_key }) =>
    result(() => handlers.start({ url, maxAmount: max_amount, idempotencyKey: idempotency_key })));
  server.registerTool("x402_recovery_status", {
    description: "Read the status and saved result of a recovery purchase for this session.",
    inputSchema: { id: z.string().describe("Recovery purchase ID") },
  }, async ({ id }) => result(() => handlers.status(id)));
  server.registerTool("x402_reconcile", {
    description: "Retrieve a paid result using existing payment proof. Never initiates another payment.",
    inputSchema: { id: z.string().describe("Recovery purchase ID") },
  }, async ({ id }) => result(() => handlers.reconcile(id)));
}
