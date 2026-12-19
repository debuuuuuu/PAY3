import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateRecoveryIntent, startRecovery, reconcileRecovery, RecoveryError,
  type RecoveryRecord, type RecoveryStore,
} from "../src/recovery-core.js";
import { readBoundedJson } from "../src/x402.js";

const scope = { userId: "user", sessionId: "session" };
const url = "https://example.com/catalog";
const input = { url, maxAmount: "0.25", idempotencyKey: "catalog-v1" };
const hash = "a".repeat(64);
const intent = () => validateRecoveryIntent(input, [url]);

function memoryStore() {
  const records = new Map<string, RecoveryRecord>();
  let paid: { hash: string } | null = null;
  const store: RecoveryStore = {
    async claim(value) {
      const old = [...records.values()].find(r => r.userId === value.userId &&
        r.sessionId === value.sessionId && r.requestKey === value.requestKey);
      if (old) return { record: old, created: false };
      const record = { ...value, id: String(records.size + 1) };
      records.set(record.id, record);
      return { record, created: true };
    },
    async find(s, id) {
      const r = records.get(id);
      return r && r.userId === s.userId && r.sessionId === s.sessionId ? r : null;
    },
    async complete(id, resultJson, resultDigest) {
      const r = records.get(id)!;
      if (r.state !== "COMPLETE") Object.assign(r, { state: "COMPLETE", resultJson, resultDigest, failureCode: null });
      return r;
    },
    async review(id, failureCode) {
      const r = records.get(id)!;
      if (r.state !== "COMPLETE") Object.assign(r, { state: "REVIEW", failureCode });
      return r;
    },
    async payment() { return paid; },
  };
  return { store, records, setPaid: () => { paid = { hash }; } };
}

test("validates exact allowlisted endpoints and positive decimal limits", () => {
  assert.equal(intent().url, url);
  for (const bad of [
    { ...input, url: "https://example.com/other" },
    { ...input, url: "https://example.com/catalog?token=secret" },
    { ...input, maxAmount: "NaN" }, { ...input, maxAmount: "0" },
    { ...input, idempotencyKey: "" },
  ]) assert.throws(() => validateRecoveryIntent(bad, [url]), RecoveryError);
});

test("concurrent identical requests invoke payment once and changed intent conflicts", async () => {
  const { store } = memoryStore();
  let calls = 0;
  const pay = async () => { calls++; return { hash, response: { value: 1 } }; };
  await Promise.all(Array.from({ length: 20 }, () => startRecovery(store, scope, intent(), pay)));
  assert.equal(calls, 1);
  await assert.rejects(startRecovery(store, scope,
    validateRecoveryIntent({ ...input, maxAmount: "0.20" }, [url]), pay),
    (error: unknown) => error instanceof RecoveryError && error.status === 409);
  assert.equal(calls, 1);
});

test("lost response recovers original payment without paying again", async () => {
  const { store, setPaid } = memoryStore();
  let calls = 0;
  const record = await startRecovery(store, scope, intent(), async () => { calls++; throw Error("lost"); });
  assert.equal(record.state, "REVIEW");
  setPaid();
  const recovered = await reconcileRecovery(store, scope, record.id, async (endpoint, proof) => {
    assert.equal(endpoint, url);
    assert.equal(proof, hash);
    return { value: 1 };
  });
  assert.equal(recovered.state, "COMPLETE");
  assert.equal(calls, 1);
  await reconcileRecovery(store, scope, record.id, async () => { throw Error("must use saved result"); });
});

test("unknown settlement stays in review and other sessions cannot retrieve it", async () => {
  const { store } = memoryStore();
  const record = await startRecovery(store, scope, intent(), async () => null);
  let reads = 0;
  const read = async () => { reads++; return {}; };
  assert.equal((await reconcileRecovery(store, scope, record.id, read)).state, "REVIEW");
  assert.equal(reads, 0);
  await assert.rejects(reconcileRecovery(store, { ...scope, sessionId: "other" }, record.id, read), RecoveryError);
});

test("failed retrieval never creates a new payment and corrupted results require review", async () => {
  const { store, records, setPaid } = memoryStore();
  const record = await startRecovery(store, scope, intent(), async () => null);
  setPaid();
  assert.equal((await reconcileRecovery(store, scope, record.id, async () => { throw Error(); })).state, "REVIEW");
  await reconcileRecovery(store, scope, record.id, async () => ({ value: 1 }));
  records.get(record.id)!.resultJson = "{}";
  await assert.rejects(reconcileRecovery(store, scope, record.id, async () => ({})), RecoveryError);
});

test("paid result bodies are bounded and must be valid JSON", async () => {
  await assert.rejects(readBoundedJson(new Response("x".repeat(251 * 1024))));
  await assert.rejects(readBoundedJson(new Response("not json")));
  assert.deepEqual(await readBoundedJson(Response.json({ ok: true })), { ok: true });
});
