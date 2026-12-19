import { createHmac, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";

const COOKIE = "pay3_recovery_owner";
const TTL = 60 * 60 * 1000;

function sign(payload: string): string | null {
  const secret = process.env.PAY3_RECOVERY_SESSION_KEY;
  if (!secret || secret.length < 32) return null;
  return createHmac("sha256", secret).update("pay3-recovery-owner:" + payload).digest("base64url");
}

// Called only after a verified wallet signature or a verified QR claim.
export function setRecoveryOwner(res: Response, userId: string) {
  const payload = Buffer.from(JSON.stringify({ userId, exp: Date.now() + TTL })).toString("base64url");
  const signature = sign(payload);
  if (!signature) return;
  res.cookie(COOKIE, payload + "." + signature, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
    path: "/", maxAge: TTL,
  });
}

export function clearRecoveryOwner(res: Response) {
  res.clearCookie(COOKIE, { path: "/" });
}

export function recoveryOwner(req: Request): string | null {
  const token = req.cookies?.[COOKIE];
  if (typeof token !== "string" || token.length > 2048) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  const expected = sign(payload);
  if (!expected) return null;
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof data.userId === "string" && data.userId.length > 0 &&
      typeof data.exp === "number" && data.exp > Date.now() ? data.userId : null;
  } catch { return null; }
}
