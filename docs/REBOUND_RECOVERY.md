# Rebound recovery pilot

The opt-in MCP REST endpoints add durable recovery to PAY3's existing x402 flow.
They use PAY3's session policy and transfer engine. The existing x402 endpoint
continues to operate as before.

## Local setup

1. Generate the Prisma client and apply the new migration to a **local test database**.
2. Set `PAY3_RECOVERY_URLS` to exact, trusted, read-only provider URLs. Their
   hosts must also pass PAY3's `X402_ALLOWED_HOSTS` check.
3. Use an active MCP session with `x402_fetch` permission. The session policy
   must allow the quoted payment.

```bash
npm run db:generate
# Against a disposable local database only:
npm run db:push
npm run test:recovery
```

The included migration is for databases with the existing PAY3 schema. Review it
before applying it to an established environment.

## API

All routes require the existing MCP bearer token.

- `POST /mcp/x402-recovery` accepts `url`, decimal `maxAmount`, and an
  `idempotencyKey` of 1–128 letters, digits, underscores or hyphens.
- `GET /mcp/x402-recovery/:id` returns the saved state and result.
- `POST /mcp/x402-recovery/:id/reconcile` retrieves the original result with the
  recorded transaction proof. It never invokes the transfer engine.

Repeating a key with a different URL or limit returns 409. A crash or uncertain
payment leaves the record in review. Recovery requires a successful PAY3
transaction belonging to the same user and session. Completed results are
stored with a SHA-256 digest and replayed from storage.

## Limits

This pilot supports PAY3's existing Stellar transaction-hash proof format.
The provider must support replaying the original result with that proof and
must make the configured GET endpoint safe to repeat. Arbitrary x402 providers
are not guaranteed to support recovery. No fresh payment is made when the
original outcome is unknown. Response bodies are limited to 250 KiB.

The hosted and stdio MCP servers expose `x402_recoverable_fetch`,
`x402_recovery_status`, and `x402_reconcile`. The dashboard displays the latest
50 purchase states at **More → Payment recovery**.

Set `PAY3_RECOVERY_SESSION_KEY` to a random secret of at least 32 characters
on the API to enable the dashboard's signed, HTTP-only wallet-login cookie.
Sign in again after setting the key. The cookie expires after one hour.
The dashboard shows metadata only. Reconciliation uses the originating MCP
session. Set `WEB_ORIGIN` to the dashboard origin when using a separate API.

A live Testnet purchase and provider-specific replay still need verification
before release.

## Verification

The recovery core tests cover duplicate requests, changed intent, lost responses,
unknown settlement, session isolation and bounded JSON bodies.

An optional PostgreSQL test is available at
`apps/api/test/recovery-postgres.test.ts`. Set both `DATABASE_URL` and
`PAY3_TEST_DATABASE_URL` to the same disposable local database whose name
starts with `pay3_recovery_test`, and set `DIRECT_URL` to the same URL.
After generating the client and preparing that database, run
`node --import tsx apps/api/test/recovery-postgres.test.ts`.

The existing API TypeScript build reports Stellar SDK type conflicts in
`onchain-session.ts` and `swap-service.ts` on the base branch as well.

## Local MCP-to-MCP recovery test

Run `npm run test:mcp-recovery` from the repository root after installing
dependencies. The test connects an MCP client to a PAY3 test server and a
catalog provider MCP server using the SDK's in-memory transports. The provider
also exposes a loopback x402 HTTP endpoint.

The test simulates a transfer, drops the first paid HTTP response, retries the
same purchase key, and reconciles using the original proof. It asserts that
the provider returns the original result, only one simulated payment exists,
changed intent is rejected, and a different session cannot read the purchase.

The test uses an in-memory store and simulated transfer executor. It requires
no wallet, database, Testnet funds, or deployed MCP server. It does not verify
Stellar settlement or the production session policy. For database concurrency,
run the separate PostgreSQL test described above.

## Production release

1. Run the recovery tests, PostgreSQL migration test, API typecheck, and web
   production build in a staging environment. Use a staging Stellar Testnet
   account for an explicitly authorized settlement and response-loss test.
2. Review the production database migration history and take a backup. Apply
   the reviewed `20261219000000_recovery_purchase` migration before releasing
   the API. Existing PAY3 databases may have been initialized with db push.
   Reconcile Prisma migration history first if necessary. Avoid
   `db push --accept-data-loss` on production.
3. Set a fresh random `PAY3_RECOVERY_SESSION_KEY` of at least 32 characters on
   the API. Set `PAY3_RECOVERY_URLS` to the exact trusted HTTPS provider URLs
   and `X402_ALLOWED_HOSTS` to their hosts. The provider must support repeat
   reads using the original Stellar proof. Keep the network configuration and
   existing encryption key unchanged.
4. Deploy the API bundle and generated Prisma client, then the web dashboard.
   The existing Vercel deploy script can replace production environment values.
   Review its configuration before using it. It does not provision the new
   recovery settings automatically.
5. With a dedicated active MCP test session, set `PAY3_API_URL` and
   `PAY3_MCP_TOKEN` securely in your shell and run
   `node scripts/smoke-recovery.mjs`. This checks tool discovery and an unknown
   status ID without requesting payment. Sign in again to check the dashboard.

Rollback the application to the prior release if needed. The additive recovery
table can remain in place while reviewing any outstanding purchases. Never
delete recovery records to retry a payment.

## Full local end-to-end test

The local runner creates a randomly named disposable PostgreSQL database,
initializes its schema, runs the hosted HTTP MCP test, and drops that database.
It requires a local PostgreSQL account with permission to create databases.
It refuses non-loopback database hosts and accepts only `postgres`,
`pay3_local`, or `pay3_recovery_test*` as the connection database.

```bash
npm run db:generate
export PAY3_TEST_POSTGRES_URL='postgresql://USER:PASSWORD@127.0.0.1:5432/postgres'
npm run test:local-e2e
```

To include the Next.js dashboard and an isolated headless Chrome session, run

```bash
PAY3_TEST_WEB=1 PAY3_TEST_BROWSER=1 npm run test:local-e2e
```

Set `PAY3_CHROME_BIN` if Chrome is installed outside
`/usr/bin/google-chrome`. The browser test uses a temporary profile and removes
it afterward. Stop any existing Next.js dev server in this checkout before
running the web test, since Next.js locks its dev build directory.

The test uses the real hosted MCP transport, authentication, recovery service,
PostgreSQL store, x402 HTTP flow, wallet-login verification, and dashboard.
The transfer executor records a simulated successful transaction locally.
It never signs or submits a Stellar transaction. The test also checks duplicate
requests, session isolation, rejected limits and policies, and revoked tokens.

A [local browser screenshot](images/recovery-local-e2e.png) shows the completed
and review states from the isolated test. All identities and payments in the
screenshot are simulated.
