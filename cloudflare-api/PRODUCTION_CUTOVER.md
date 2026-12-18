# Cloudflare API production cutover runbook

This runbook is a controlled deployment checklist for the BIZsuit Cloudflare Worker and D1 database. It does not perform a deployment or copy production data. Do not switch a live business until the API parity, data reconciliation, backup and smoke-test gates below are complete.

## 1. Current deployment resources

The Worker configuration is in `cloudflare-api/wrangler.toml`.

- Worker: `bizsuit-api`
- D1 database binding: `DB` (`bizsuit-db`)
- KV binding: `CACHE`
- Worker entry point: `cloudflare-api/src/index.ts`
- D1 migrations: `cloudflare-api/migrations/`

Confirm these resources belong to the intended Cloudflare account before running any remote command:

```powershell
cd cloudflare-api
npx wrangler whoami
npx wrangler d1 list
npx wrangler kv namespace list
```

Stop if the account, database name, database ID or KV namespace does not match the intended environment.

## 2. Required secrets and environment configuration

Never commit production secrets to Git.

Set the JWT signing secret:

```powershell
npx wrangler secret put JWT_SECRET
```

If transactional email is enabled, configure the provider key and sender:

```powershell
npx wrangler secret put RESEND_API_KEY
```

Configure `EMAIL_FROM`, `ALLOWED_ORIGINS`, `APP_ENV=production`, and any required timezone using the Cloudflare Worker Variables settings or the Wrangler environment configuration. `ALLOWED_ORIGINS` must be an explicit comma-separated list of trusted web origins; do not use a wildcard. Keep development origins out of production.

The `CACHE` KV binding is used for best-effort public order throttling and tenant-scoped private image storage. Verify the configured namespace is the production namespace, not a development namespace.

## 3. Database backup and migration gate

Before any remote migration:

1. Confirm the target D1 database ID from the Cloudflare dashboard and Wrangler output.
2. Export/backup the existing PostgreSQL source database and retain a restorable copy outside the application repository.
3. Export the current D1 database too if it already contains data.
4. Restore the PostgreSQL backup into a staging environment and compare tenant, product, customer, order, payment, inventory and staff totals.
5. Prepare and review a separate PostgreSQL-to-D1 data transformation/import. The schema migration files create the D1 schema; they do not migrate PostgreSQL business records.
6. Validate the import against a disposable D1 database first, including UUIDs, decimal amounts, timestamps, foreign keys, tenant ownership, payment history, stock movements and invoice counters.
7. Obtain explicit owner approval for the production maintenance window and rollback plan.

Inspect pending D1 migrations:

```powershell
npx wrangler d1 migrations list bizsuit-db --remote
```

Only after backup, staging validation and approval, apply schema migrations:

```powershell
npx wrangler d1 migrations apply bizsuit-db --remote
```

Do not treat a successful schema migration as proof that business data has been imported.

## 4. Deploy and verify the Worker

Run the Cloudflare API checks locally before deployment:

```powershell
npm ci
npm run typecheck
npm test
```

Deploy only after the checks pass and all required secrets/vars are configured:

```powershell
npx wrangler deploy
```

Verify the deployed Worker health endpoint:

```powershell
curl https://<worker-host>/health
```

Expected health response must report `status: ok` and `database: ok`. Also verify CORS rejects untrusted origins and accepts only the configured production web origin.

## 5. Frontend connection

The Expo build-time API setting is `EXPO_PUBLIC_API_URL`. Set it to the deployed Worker API base, including `/api/v1`, before creating a production web/mobile build.

Example format (replace with the actual Worker hostname):

```text
EXPO_PUBLIC_API_URL=https://<worker-host>/api/v1
```

The app also supports a user-selected server URL in preferences. A build-time URL change does not override an already saved server URL on an installed device.

Do not switch every live client to Cloudflare until the route/response/permission parity audit is complete. In particular, verify authentication/session lifecycle, catalog, staff permissions, orders/payments, offers, loyalty, inventory, reports, public ordering, offline sync, email and any file/media storage workflows.

## 6. Smoke-test checklist

Use a dedicated staging tenant and test accounts. Do not use a real customer's account or live payment.

- [ ] Owner login, token refresh, logout and revoked-session rejection
- [ ] Tenant isolation for every read and write route
- [ ] Product/category create, edit, deactivate and variant pricing
- [ ] POS order creation, tax-free new-bill pricing, discount and payment settlement
- [ ] Cash change, partial payment, invoice numbering and receipt data
- [ ] Table occupancy, separate bills, KOT lifecycle and kitchen status
- [ ] Inventory adjustment, sale deduction, return and low-stock report
- [ ] Customer create/update/search, loyalty earn/redeem and offer redemption
- [ ] ONLINE and QR public menu/order, order status and unverified UPI claim flow
- [ ] Offline pull, offline push, retry/idempotency and conflict behavior
- [ ] Staff attendance, leave and payroll workflows if enabled
- [ ] Email delivery, CORS, rate limits, logs and error handling
- [ ] Backup restore rehearsal and rollback rehearsal

Record the request/response result and database evidence for each test. A green CI run alone is not a production smoke test.

## 7. Cutover and rollback

1. Announce a short write freeze for the source API.
2. Take a final source database backup and record source row counts / financial totals.
3. Apply the approved final delta import to D1 and reconcile orders, payments, inventory and invoice counters.
4. Run the smoke tests against Cloudflare.
5. Switch a small staging/pilot tenant first; monitor errors and business totals.
6. Switch production clients only after owner sign-off.
7. Keep the original API and its backup intact during the agreed rollback window.

Rollback means pointing clients back to the original API and reconciling any writes made after cutover. Do not simply restore an old database snapshot over newer transactions. Document the exact reconciliation owner and stop-write procedure before starting.

## 8. Known scope limits

The current Cloudflare implementation is an incremental migration, not yet a verified full replacement for FastAPI. Public ONLINE/QR order submission, offline offers/loyalty parity, complete frontend endpoint parity, media/file storage, PostgreSQL data import and live production cutover must each be verified before declaring the migration complete.


## 9. Staging-gated Android review build

The repository's `Build Android APK` workflow is intentionally separate from production cutover. Relevant pushes to `main` run the staging pipeline before an APK is produced:

1. Run Worker typecheck, unit tests and staging-smoke script syntax validation.
2. Use the already-provisioned isolated staging KV namespace for private media storage; no R2 bucket or card details are required.
3. Apply pending schema migrations only to `bizsuit-staging-db` using `wrangler.staging.toml`.
4. Deploy only `bizsuit-api-staging` and configure its JWT secret.
5. Check the staging Worker/D1 health response.
6. Run registration, catalog, order, payment, KV-backed image upload/download/delete and cross-tenant media smoke tests.
7. Build and upload the Android APK/AAB only if all previous steps pass.

The review APK uses `https://bizsuit-api-staging.melaniuthpala97.workers.dev/api/v1`; it does not depend on a developer PC, local Docker backend or Tailscale Funnel. It is a staging/demo build, not a production cutover.

The staging pipeline requires GitHub Actions secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and `BIZSUIT_JWT_SECRET`. Live staging password-reset email delivery additionally requires `RESEND_API_KEY` and `EMAIL_FROM`. If those email secrets are absent, the pipeline warns and the reset email feature remains disabled in staging.

The GitHub-hosted APK job uses a temporary signing key and deliberately does not publish that private key as a public artifact. Configure a protected persistent signing key before producing update APKs that must install over an earlier review build.

This pipeline must never be repointed at `bizsuit-db` or the production Worker as a shortcut. Production remains gated by the backup, PostgreSQL-to-D1 data import, reconciliation, owner approval and rollback procedure above.

The APK workflow sets Android `versionCode` and the artifact suffix from the monotonically increasing GitHub Actions run number; no manual version input is required.

The Worker workflows install dependencies with `npm install` because this repository intentionally does not commit a `cloudflare-api/package-lock.json`; do not configure npm cache or `npm ci` against a missing lockfile.
