import { RecoveryError } from "../recovery-core.js";
import { startX402Recovery, getX402Recovery, reconcileX402Recovery } from "../recovery-service.js";
import { Router } from "express";
import { requireMcpAuth, type McpAuthedRequest } from "../middleware/mcp-auth.js";
import {
  mcpGetBalance,
  mcpGetHistory,
  mcpGetSwapQuote,
  mcpExecuteSwap,
  mcpTransfer,
  mcpX402Fetch,
} from "../mcp-service.js";

export const mcpRouter = Router();

mcpRouter.use(requireMcpAuth);

mcpRouter.get("/balance", async (req, res) => {
  const { userId, sessionId } = req as McpAuthedRequest;
  const asset = req.query.asset ? String(req.query.asset) : null;
  const result = await mcpGetBalance({ userId, sessionId }, asset);
  res.status(result.status).json(result.body);
});

mcpRouter.post("/transfer", async (req, res) => {
  const { userId, sessionId } = req as McpAuthedRequest;
  const result = await mcpTransfer(
    { userId, sessionId },
    {
      recipient: String(req.body?.recipient ?? ""),
      asset: req.body?.asset ? String(req.body.asset) : "XLM",
      amount: String(req.body?.amount ?? ""),
      idempotencyKey: req.body?.idempotencyKey
        ? String(req.body.idempotencyKey)
        : undefined,
    }
  );
  res.status(result.status).json(result.body);
});

mcpRouter.get("/history", async (req, res) => {
  const { userId, sessionId } = req as McpAuthedRequest;
  const result = await mcpGetHistory({ userId, sessionId });
  res.status(result.status).json(result.body);
});

mcpRouter.post("/swap-quote", async (req, res) => {
  const { userId, sessionId } = req as McpAuthedRequest;
  const tradeRaw = req.body?.tradeType ?? req.body?.trade_type;
  const result = await mcpGetSwapQuote(
    { userId, sessionId },
    {
      assetIn: String(req.body?.assetIn ?? req.body?.asset_in ?? ""),
      assetOut: String(req.body?.assetOut ?? req.body?.asset_out ?? ""),
      amount: String(req.body?.amount ?? ""),
      tradeType:
        tradeRaw != null && tradeRaw !== "" ? String(tradeRaw) : undefined,
    }
  );
  res.status(result.status).json(result.body);
});

mcpRouter.post("/swap", async (req, res) => {
  const { userId, sessionId } = req as McpAuthedRequest;
  const tradeRaw = req.body?.tradeType ?? req.body?.trade_type;
  const slipRaw = req.body?.slippageBps ?? req.body?.slippage_bps;
  const result = await mcpExecuteSwap(
    { userId, sessionId },
    {
      assetIn: String(req.body?.assetIn ?? req.body?.asset_in ?? ""),
      assetOut: String(req.body?.assetOut ?? req.body?.asset_out ?? ""),
      amount: String(req.body?.amount ?? ""),
      tradeType:
        tradeRaw != null && tradeRaw !== "" ? String(tradeRaw) : undefined,
      slippageBps:
        slipRaw != null && slipRaw !== "" ? Number(slipRaw) : undefined,
      idempotencyKey: req.body?.idempotencyKey
        ? String(req.body.idempotencyKey)
        : req.body?.idempotency_key
          ? String(req.body.idempotency_key)
          : undefined,
    }
  );
  res.status(result.status).json(result.body);
});

mcpRouter.post("/x402-fetch", async (req, res) => {
  const { userId, sessionId } = req as McpAuthedRequest;
  const result = await mcpX402Fetch(
    { userId, sessionId },
    {
      url: String(req.body?.url ?? ""),
      maxAmount:
        req.body?.maxAmount != null
          ? String(req.body.maxAmount)
          : req.body?.max_amount != null
            ? String(req.body.max_amount)
            : undefined,
      idempotencyKey: req.body?.idempotencyKey
        ? String(req.body.idempotencyKey)
        : req.body?.idempotency_key
          ? String(req.body.idempotency_key)
          : undefined,
    }
  );
  res.status(result.status).json(result.body);
});

// Opt-in recovery API. Reconciliation never initiates a transfer.
mcpRouter.post("/x402-recovery", async (req, res) => {
  const { userId, sessionId } = req as McpAuthedRequest;
  try {
    const result = await startX402Recovery({ userId, sessionId }, req.body);
    res.status(result.state === "COMPLETE" ? 200 : 202).json(result);
  } catch (error) {
    res.status(error instanceof RecoveryError ? error.status : 500)
      .json({ error: error instanceof RecoveryError ? error.message : "Recovery request failed" });
  }
});

mcpRouter.get("/x402-recovery/:id", async (req, res) => {
  const { userId, sessionId } = req as unknown as McpAuthedRequest;
  try {
    res.json(await getX402Recovery({ userId, sessionId }, String(req.params.id)));
  } catch (error) {
    res.status(error instanceof RecoveryError ? error.status : 500)
      .json({ error: error instanceof RecoveryError ? error.message : "Recovery lookup failed" });
  }
});

mcpRouter.post("/x402-recovery/:id/reconcile", async (req, res) => {
  const { userId, sessionId } = req as unknown as McpAuthedRequest;
  try {
    const result = await reconcileX402Recovery({ userId, sessionId }, String(req.params.id));
    res.status(result.state === "COMPLETE" ? 200 : 202).json(result);
  } catch (error) {
    res.status(error instanceof RecoveryError ? error.status : 500)
      .json({ error: error instanceof RecoveryError ? error.message : "Recovery reconciliation failed" });
  }
});
