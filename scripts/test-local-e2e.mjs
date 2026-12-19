import { PrismaClient } from "@prisma/client";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const raw = process.env.PAY3_TEST_POSTGRES_URL;
if (!raw) {
  console.error("Set PAY3_TEST_POSTGRES_URL to a local PostgreSQL database with CREATEDB permission.");
  process.exit(1);
}
const adminUrl = new URL(raw);
if (!["127.0.0.1", "localhost"].includes(adminUrl.hostname) ||
    !/^\/(postgres|pay3_local|pay3_recovery_test[a-z0-9_]*)$/.test(adminUrl.pathname)) {
  throw new Error("Only a local PostgreSQL test or postgres database is allowed.");
}
const name = "pay3_recovery_test_" + randomBytes(6).toString("hex");
const testUrl = new URL(adminUrl);
testUrl.pathname = "/" + name;
const admin = new PrismaClient({ datasourceUrl: adminUrl.href });
let created = false;
try {
  await admin.$executeRawUnsafe('CREATE DATABASE "' + name + '"');
  created = true;
  const env = {
    ...process.env, DATABASE_URL: testUrl.href, DIRECT_URL: testUrl.href,
    PAY3_TEST_DATABASE_URL: testUrl.href, PAY3_LOCAL_E2E: "1",
    PAY3_RECOVERY_SESSION_KEY: randomBytes(32).toString("hex"),
    NODE_ENV: "test", WEB_ORIGIN: "http://127.0.0.1:3000",
  };
  const push = spawnSync(process.execPath, [
    "node_modules/prisma/build/index.js", "db", "push",
    "--schema", "packages/database/prisma/schema.prisma", "--skip-generate",
  ], { env, encoding: "utf8" });
  if (push.status !== 0) throw new Error("Could not initialize disposable test schema.");
  const result = spawnSync(process.execPath, [
    "--import", "tsx", "--test", "apps/api/test/local-mcp-e2e.test.ts",
  ], { env, stdio: "inherit" });
  if (result.status !== 0) process.exitCode = result.status ?? 1;
} finally {
  if (created) await admin.$executeRawUnsafe('DROP DATABASE "' + name + '"');
  await admin.$disconnect();
}
