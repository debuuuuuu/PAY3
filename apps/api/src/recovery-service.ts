import { recoveryStore } from "./recovery-store.js";
import { assertAllowedFetchUrl } from "./x402-service.js";
import { mcpX402Fetch } from "./mcp-service.js";
import { readRecoveryResult } from "./recovery-read.js";
import {
  RecoveryError, sha256, reconcileRecovery, startRecovery, validateRecoveryIntent,
  type RecoveryRecord, type RecoveryScope, type RecoveryStore,
} from "./recovery-core.js";

function allowedUrls() {
  return (process.env.PAY3_RECOVERY_URLS ?? "").split(",").map(s => s.trim()).filter(Boolean).map(s => {
    try { return new URL(s).href; } catch { return ""; }
  }).filter(Boolean);
}

export function publicRecovery(record: RecoveryRecord) {
  if (record.state === "COMPLETE" && (!record.resultJson || sha256(record.resultJson) !== record.resultDigest)) {
    throw new RecoveryError("Saved result needs review", 409);
  }
  return {
    id: record.id, state: record.state, failureCode: record.failureCode,
    resultDigest: record.resultDigest,
    result: record.state === "COMPLETE" && record.resultJson ? JSON.parse(record.resultJson) : undefined,
  };
}

export function createRecoveryService(deps: {
  store: RecoveryStore;
  allowedUrls: () => string[];
  fetchPaid: typeof mcpX402Fetch;
}) {
  return {
    async start(scope: RecoveryScope, input: unknown) {
      const intent = validateRecoveryIntent(input, deps.allowedUrls());
      assertAllowedFetchUrl(intent.url);
      const record = await startRecovery(deps.store, scope, intent, async paymentKey => {
        const result = await deps.fetchPaid(scope, {
          url: intent.url, maxAmount: intent.maxAmount, idempotencyKey: paymentKey, recoveryMode: true,
        });
        const body = result.body as { paid?: boolean; paymentTxHash?: string; response?: unknown };
        if (result.status !== 200 || !body.paid || !body.paymentTxHash) return null;
        return { hash: body.paymentTxHash, response: body.response };
      });
      return publicRecovery(record);
    },
    async status(scope: RecoveryScope, id: string) {
      const record = await deps.store.find(scope, id);
      if (!record) throw new RecoveryError("Recovery record not found", 404);
      return publicRecovery(record);
    },
    async reconcile(scope: RecoveryScope, id: string) {
      return publicRecovery(await reconcileRecovery(deps.store, scope, id,
        (url, hash) => readRecoveryResult(url, hash, deps.allowedUrls())));
    },
  };
}

export type RecoveryService = ReturnType<typeof createRecoveryService>;
export const recoveryService = createRecoveryService({ store: recoveryStore, allowedUrls, fetchPaid: mcpX402Fetch });
export const startX402Recovery = recoveryService.start;
export const getX402Recovery = recoveryService.status;
export const reconcileX402Recovery = recoveryService.reconcile;
