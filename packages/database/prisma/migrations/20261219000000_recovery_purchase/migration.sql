CREATE TABLE "RecoveryPurchase" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "intentDigest" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "maxAmount" TEXT NOT NULL,
    "paymentKey" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'IN_FLIGHT',
    "resultJson" TEXT,
    "resultDigest" TEXT,
    "failureCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RecoveryPurchase_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RecoveryPurchase_state_check" CHECK ("state" IN ('IN_FLIGHT', 'REVIEW', 'COMPLETE'))
);
CREATE UNIQUE INDEX "RecoveryPurchase_paymentKey_key" ON "RecoveryPurchase"("paymentKey");
CREATE UNIQUE INDEX "RecoveryPurchase_userId_sessionId_requestKey_key" ON "RecoveryPurchase"("userId", "sessionId", "requestKey");
CREATE INDEX "RecoveryPurchase_userId_createdAt_idx" ON "RecoveryPurchase"("userId", "createdAt");
ALTER TABLE "RecoveryPurchase" ADD CONSTRAINT "RecoveryPurchase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RecoveryPurchase" ADD CONSTRAINT "RecoveryPurchase_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AiSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
