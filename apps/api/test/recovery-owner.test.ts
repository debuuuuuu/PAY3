import { test } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { recoveryOwner, setRecoveryOwner } from "../src/recovery-owner.js";

test("recovery owner cookie requires a configured key and rejects tampering and expiry", () => {
  const previous = process.env.PAY3_RECOVERY_SESSION_KEY;
  let token = "";
  const res = { cookie(_name: string, value: string) { token = value; } } as unknown as Response;
  const req = () => ({ cookies: { pay3_recovery_owner: token } }) as Request;
  try {
    delete process.env.PAY3_RECOVERY_SESSION_KEY;
    setRecoveryOwner(res, "owner");
    assert.equal(token, "");
    process.env.PAY3_RECOVERY_SESSION_KEY = "test-only-secret-".repeat(3);
    setRecoveryOwner(res, "owner");
    assert.equal(recoveryOwner(req()), "owner");
    const original = token;
    token = original.slice(0, -2) + "xx";
    assert.equal(recoveryOwner(req()), null);
    token = original;
    const now = Date.now;
    try {
      Date.now = () => now() + 61 * 60 * 1000;
      assert.equal(recoveryOwner(req()), null);
    } finally { Date.now = now; }
  } finally {
    if (previous === undefined) delete process.env.PAY3_RECOVERY_SESSION_KEY;
    else process.env.PAY3_RECOVERY_SESSION_KEY = previous;
  }
});
