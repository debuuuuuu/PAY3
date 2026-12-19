import { createHash, randomUUID } from "node:crypto";

export type RecoveryScope = { userId: string; sessionId: string };
export type RecoveryRecord = RecoveryScope & {
  id: string; requestKey: string; intentDigest: string; url: string; maxAmount: string;
  paymentKey: string; state: string; resultJson: string | null; resultDigest: string | null;
  failureCode: string | null;
};
export type RecoveryStore = {
  claim: (record: Omit<RecoveryRecord, "id">) => Promise<{ record: RecoveryRecord; created: boolean }>;
  find: (scope: RecoveryScope, id: string) => Promise<RecoveryRecord | null>;
  complete: (id: string, resultJson: string, resultDigest: string) => Promise<RecoveryRecord>;
  review: (id: string, code: string) => Promise<RecoveryRecord>;
  payment: (record: RecoveryRecord) => Promise<{ hash: string } | null>;
};

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
export class RecoveryError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export function validateRecoveryIntent(input: unknown, allowedUrls: string[]) {
  if (!input || typeof input !== "object") throw new RecoveryError("Invalid request", 400);
  const { url, maxAmount, idempotencyKey } = input as Record<string, unknown>;
  if (typeof url !== "string" || typeof maxAmount !== "string" || typeof idempotencyKey !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(idempotencyKey) ||
      !/^(?:0|[1-9]\d{0,5})(?:\.\d{1,7})?$/.test(maxAmount) || Number(maxAmount) <= 0) {
    throw new RecoveryError("url, positive decimal maxAmount and idempotencyKey are required", 400);
  }
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new RecoveryError("Invalid URL", 400); }
  const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if ((parsed.protocol !== "https:" && !(process.env.NODE_ENV !== "production" && local && parsed.protocol === "http:")) ||
      parsed.username || parsed.password || parsed.search || parsed.hash || !allowedUrls.includes(parsed.href)) {
    throw new RecoveryError("Recovery endpoint is not allowlisted", 403);
  }
  const intent = { url: parsed.href, maxAmount };
  return { ...intent, requestKey: sha256(idempotencyKey), intentDigest: sha256(JSON.stringify(intent)) };
}

export function encodeResult(value: unknown) {
  const json = JSON.stringify(value);
  if (!json || Buffer.byteLength(json, "utf8") > 256 * 1024) throw new Error("Result exceeds recovery limit");
  return { json, digest: sha256(json) };
}

export async function startRecovery(
  store: RecoveryStore, scope: RecoveryScope, intent: ReturnType<typeof validateRecoveryIntent>,
  pay: (paymentKey: string) => Promise<{ hash: string; response: unknown } | null>,
) {
  const { record, created } = await store.claim({
    ...scope, ...intent, paymentKey: "rebound_" + randomUUID(), state: "IN_FLIGHT",
    resultJson: null, resultDigest: null, failureCode: null,
  });
  if (record.intentDigest !== intent.intentDigest) throw new RecoveryError("Idempotency key has a different intent", 409);
  if (!created) return record;
  try {
    const paid = await pay(record.paymentKey);
    if (!paid || !/^[a-f0-9]{64}$/i.test(paid.hash)) return await store.review(record.id, "PAYMENT_OR_DELIVERY_UNCONFIRMED");
    const result = encodeResult({ paymentTxHash: paid.hash, response: paid.response });
    return await store.complete(record.id, result.json, result.digest);
  } catch {
    // The transfer may have been submitted. Never invoke pay again for this record.
    return store.review(record.id, "PAYMENT_OR_DELIVERY_UNCONFIRMED");
  }
}

export async function reconcileRecovery(
  store: RecoveryStore, scope: RecoveryScope, id: string,
  readPaid: (url: string, hash: string) => Promise<unknown>,
) {
  const record = await store.find(scope, id);
  if (!record) throw new RecoveryError("Recovery record not found", 404);
  if (record.state === "COMPLETE") {
    if (!record.resultJson || sha256(record.resultJson) !== record.resultDigest) {
      throw new RecoveryError("Saved result needs review", 409);
    }
    return record;
  }
  const payment = await store.payment(record);
  if (!payment || !/^[a-f0-9]{64}$/i.test(payment.hash)) {
    return store.review(id, "SETTLEMENT_UNCONFIRMED");
  }
  try {
    // This callback only retrieves the original result with the existing proof.
    const response = await readPaid(record.url, payment.hash);
    const result = encodeResult({ paymentTxHash: payment.hash, response });
    return await store.complete(id, result.json, result.digest);
  } catch {
    return store.review(id, "PAID_RESULT_UNAVAILABLE");
  }
}
