import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "@pay3/database";
import { recoveryStore } from "../src/recovery-store.js";
import { startRecovery, reconcileRecovery, validateRecoveryIntent } from "../src/recovery-core.js";

const url = process.env.PAY3_TEST_DATABASE_URL;
test("PostgreSQL arbitrates duplicate recovery claims and isolates sessions", { skip: !url }, async () => {
  const target = new URL(url!);
  assert.ok(["127.0.0.1", "localhost"].includes(target.hostname) &&
    target.pathname.startsWith("/pay3_recovery_test"), "A disposable local test database is required");
  assert.equal(process.env.DATABASE_URL, url, "DATABASE_URL must match the test database");
  const user = await prisma.user.create({ data: {} });
  try {
    const session = await prisma.aiSession.create({ data: { userId: user.id, clientType: "test" } });
    const scope = { userId: user.id, sessionId: session.id };
    const endpoint = "https://example.com/catalog";
    const intent = validateRecoveryIntent({ url: endpoint, maxAmount: "0.25", idempotencyKey: randomUUID() }, [endpoint]);
    let calls = 0;
    const pay = async () => { calls++; return null; };
    const results = await Promise.all(Array.from({ length: 20 }, () => startRecovery(recoveryStore, scope, intent, pay)));
    assert.equal(calls, 1);
    assert.equal(new Set(results.map(r => r.id)).size, 1);
    const record = results[0];
    assert.equal(await recoveryStore.find({ ...scope, sessionId: "other" }, record.id), null);
    const reviewed = await reconcileRecovery(recoveryStore, scope, record.id, async () => {
      throw new Error("No payment exists");
    });
    assert.equal(reviewed.state, "REVIEW");
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.$disconnect();
  }
});
