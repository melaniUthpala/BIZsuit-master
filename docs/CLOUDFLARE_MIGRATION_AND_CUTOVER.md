# Cloudflare cutover, PostgreSQL migration and production runbook

This runbook is intentionally a gated procedure. The Worker routes in this branch are code changes only: they do not migrate production records, provision Cloudflare resources, or switch a live client to D1.

## 1. Required inputs and owners

Before a production migration, collect these through the project owner (never commit them):
- PostgreSQL connection URL and a maintenance window.
- Cloudflare account access, the intended production D1 database ID, Worker name, and production hostname.
- A private R2 bucket name for media.
- Resend API key and a verified sender address/domain if customer email delivery is required.
- Approved frontend production API base URL and exact allowed web origins.
- A verified backup destination and a named rollback decision-maker.

Do not copy credentials into GitHub issues, PR comments, source files, or chat transcripts.

## 2. Current D1 schema and data migration

1. Freeze writes or put the current application into a maintenance/read-only window. Record the UTC cutover time.
2. Take a PostgreSQL custom-format backup and verify it can be listed and restored to a temporary database:
   `pg_dump --format=custom --no-owner --no-acl "$SOURCE_DATABASE_URL" --file=postgres-before-cutover.dump`
   `pg_restore --list postgres-before-cutover.dump`
3. Apply all checked-in D1 migrations to a *new empty staging D1 database*, never the live database first:
   `cd cloudflare-api`
   `npx wrangler d1 migrations apply bizsuit-db --remote --env staging`
4. The D1 schema is not a data migration. Build and review an explicit source-to-target mapping for every tenant-owned table. Preserve primary keys, tenant IDs, foreign keys, order/payment history, audit records, tax snapshots, loyalty balances, attendance, leave, payroll, offers and email logs. Resolve PostgreSQL-only types (UUID, NUMERIC, timestamps, JSON/JSONB, booleans, arrays) explicitly; do not silently stringify monetary values or discard JSON.
5. Export from a consistent PostgreSQL snapshot. Import parent tables before child tables, with foreign-key checks enabled for validation. Keep original IDs wherever possible so historical references remain stable.
6. Password hashes from the legacy FastAPI/bcrypt path are not guaranteed to be accepted by the Worker PBKDF2 verifier. Do not copy them and assume login works. Use a tested password-reset/rehash campaign or a verified dual-verifier migration before enabling Worker authentication. Revoke old sessions and issue new sessions after cutover.
7. Compare per-table row counts, per-tenant counts, financial totals by date/currency, order/payment reconciliation, inventory balances, customer points, payroll totals, foreign-key orphans, duplicate unique keys and sample records. A mismatch blocks cutover.
8. Run the application against staging D1 with real anonymized/approved test data and complete the smoke checklist below. Obtain business-owner sign-off.
9. Repeat the export from the final write freeze, import into the approved production D1 database, run the same reconciliation, then switch the frontend API URL. Keep the old PostgreSQL service and backup intact during the rollback window.

Never run an import against a database containing production records unless the migration owner has confirmed the target ID and backup. Re-running a non-idempotent import can duplicate or overwrite business data.

## 3. Worker configuration

Set environment-specific values in Cloudflare, not in committed source:
- `APP_ENV=production`
- `APP_NAME=BIZsuit`
- `ALLOWED_ORIGINS` to the exact comma-separated production origins (no wildcard).
- Secret `JWT_SECRET` (at least 32 unpredictable characters).
- Secret `RESEND_API_KEY` and variable `EMAIL_FROM` only after sender verification.
- D1 binding `DB` to the approved production database.
- KV binding `CACHE` only where a route actually needs it.
- R2 binding `MEDIA` to a private bucket named `MEDIA`; do not enable public bucket access by default.

Example commands after the production resources have been provisioned and reviewed:
`npx wrangler secret put JWT_SECRET --env production`
`npx wrangler secret put RESEND_API_KEY --env production`
`npx wrangler deploy --env production`

The current wrangler file contains a development D1 database ID. Do not point production at that database. Add the actual production database ID and bucket binding in the deployment environment after the account owner confirms them.

## 4. Email and media

- Verify the Resend sender domain and SPF/DKIM records before sending real customer messages.
- Test template preview and test-send against a controlled mailbox; verify failed sends are logged.
- The Worker email endpoints support template editing, preview, test send and logs. Automated receipt, welcome, loyalty, offer-announcement and reminder event delivery is not yet wired to a durable/retryable provider workflow; customer marketing consent must be honored before campaign delivery. Do not announce that automated transactional campaigns are active until that integration is implemented and tested.
- R2 objects are tenant-prefixed and fetched through authenticated Worker routes. Configure lifecycle/retention, maximum sizes, malware scanning policy, backup/restore and a media migration plan before moving existing photos/documents. This branch does not bulk-copy existing media from PostgreSQL/local storage.

## 5. Frontend API cutover audit

Before switching the app, check every API call in `frontend/src/api` against the Worker route list and verify payload/response contracts, not just route existence. The current parity branch includes platform lifecycle and subscription operations, owner watch/request workflows, tax-class and global tax-preset management, channel/brand administration, AI menu extraction (including the legacy upload alias), attendance/leave/payroll, and private media handlers. Inbound aggregator integration webhooks are not yet ported. Automated email event hooks are not yet wired. Any unverified endpoint must remain on the FastAPI origin.

Use a staging build with the Worker base URL. Exercise login, refresh, logout, staff CRUD, roles, module toggles, settings, product/category CRUD, inventory, customer CRUD, table assignment, order create/edit/pay/cancel, online/QR orders, offline sync, reports, attendance, leave, payroll, email templates, media upload/download, and tenant isolation. Confirm that no frontend screen silently falls back to a stale persisted API URL.

## 6. Smoke tests and monitoring

- `GET /health` reports database ok.
- Business login, token refresh, revoked session rejection and staff deactivation work.
- Cross-tenant read/write attempts return 403/404 and never disclose data.
- Orders/payments and offline sync are idempotent and reconcile to the source.
- Currency and timezone settings match each business; no country-specific tax rules are assumed globally.
- R2 uploads are private, tenant-isolated and size/type constrained.
- Email test sends reach the verified mailbox and provider failures are visible.
- Worker logs, D1 query errors, rate limits and error rates are monitored through the rollback window.

## 7. Rollback

1. Stop writes to the new Worker and capture its logs and D1 backup.
2. Switch the frontend API base URL back to the still-running FastAPI service.
3. If any writes occurred on D1 after cutover, reconcile/export those writes before accepting new PostgreSQL writes; never simply discard them.
4. Keep D1 and R2 snapshots for forensic comparison. Document the incident and repeat staging validation before another cutover attempt.

## 8. Current completion boundary

The consolidated PR contains substantial Worker route parity and automated CI checks, but it is not a completed migration. The FastAPI/PostgreSQL backend remains the live system of record and the production mobile API URL has not been changed. Still required: final ORM/Alembic-to-D1 schema reconciliation; repeatable PostgreSQL export/import and financial/inventory/loyalty/payroll reconciliation; inbound aggregator webhook parity with HMAC and idempotency; full frontend/mobile endpoint contract tests; durable automated email event delivery; R2 provisioning and bulk media copy; staging deployment, backup/restore and rollback rehearsal. These steps require owner-approved staging/production resources and must not be improvised against the live database.


### Aggregator webhook implementation note (2026-12-17)
The Worker now accepts HMAC-signed unpaid aggregator orders with tenant/channel idempotency, product matching, channel pricing/commission, optional KOT creation and KV rate limiting. The signature remains `hex(HMAC-SHA256(webhook_secret, raw_request_body))`, matching the FastAPI contract. Because prepaid orders require complete invoice/payment/stock/loyalty/offer settlement, requests with `prepaid:true` (and omitted `prepaid`, which defaults to true in the source API) are rejected. Use `prepaid:false` only for unpaid order intake. This is a guarded partial port, not full aggregator parity or production cutover approval.
