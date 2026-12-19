import { Router } from "express";
import { prisma } from "@pay3/database";
import { recoveryOwner } from "../recovery-owner.js";

export const recoveryRouter = Router();
recoveryRouter.get("/", async (req, res) => {
  const origin = req.get("Origin");
  const allowed = new Set([process.env.WEB_ORIGIN ?? "http://localhost:3000"]);
  if (process.env.NODE_ENV !== "production") allowed.add("http://127.0.0.1:3000");
  res.vary("Origin");
  if (origin && !allowed.has(origin)) {
    res.status(403).json({ error: "Origin not allowed" });
    return;
  }
  const userId = recoveryOwner(req);
  res.set("Cache-Control", "no-store");
  if (!userId) {
    res.status(401).json({ error: "Sign in again to view payment recovery." });
    return;
  }
  const purchases = await prisma.recoveryPurchase.findMany({
    where: { userId }, orderBy: { createdAt: "desc" }, take: 50,
    select: { id: true, state: true, failureCode: true, resultDigest: true, createdAt: true },
  });
  res.json({ purchases });
});
