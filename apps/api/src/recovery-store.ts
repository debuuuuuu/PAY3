import { prisma } from "@pay3/database";
import type { RecoveryStore } from "./recovery-core.js";

export const recoveryStore: RecoveryStore = {
  async claim(record) {
    const inserted = await prisma.recoveryPurchase.createMany({ data: [record], skipDuplicates: true });
    const stored = await prisma.recoveryPurchase.findUnique({
      where: { userId_sessionId_requestKey: {
        userId: record.userId, sessionId: record.sessionId, requestKey: record.requestKey,
      } },
    });
    if (!stored) throw new Error("Recovery claim could not be stored");
    return { record: stored, created: inserted.count === 1 };
  },
  find(scope, id) {
    return prisma.recoveryPurchase.findFirst({ where: { id, ...scope } });
  },
  async complete(id, resultJson, resultDigest) {
    await prisma.recoveryPurchase.updateMany({
      where: { id, state: { not: "COMPLETE" } },
      data: { state: "COMPLETE", resultJson, resultDigest, failureCode: null },
    });
    return prisma.recoveryPurchase.findUniqueOrThrow({ where: { id } });
  },
  async review(id, failureCode) {
    await prisma.recoveryPurchase.updateMany({
      where: { id, state: { not: "COMPLETE" } }, data: { state: "REVIEW", failureCode },
    });
    return prisma.recoveryPurchase.findUniqueOrThrow({ where: { id } });
  },
  async payment(record) {
    const tx = await prisma.transaction.findFirst({
      where: { idempotencyKey: record.paymentKey, userId: record.userId,
        sessionId: record.sessionId, action: "x402_fetch", status: "SUCCESS" },
      select: { stellarTransactionHash: true },
    });
    return tx?.stellarTransactionHash ? { hash: tx.stellarTransactionHash } : null;
  },
};
