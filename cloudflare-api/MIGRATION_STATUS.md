# BIZsuit Cloudflare Migration

This is a separate migration workspace. The existing Python/FastAPI backend and the main branch remain unchanged.

## Target architecture

Architecture decision recorded in [ARCHITECTURE_DECISION.md](./ARCHITECTURE_DECISION.md): proposed single shared D1 database with explicit tenant_id on every tenant-owned row. This replaces per-tenant PostgreSQL database routing and PostgreSQL RLS; it is a deliberate architecture change, not a drop-in backend swap.
- Cloudflare Workers + Hono: HTTP API runtime
- Cloudflare D1: relational data
- Cloudflare KV: short-lived cache and rate-limit support where appropriate
- Cloudflare R2: uploaded files and images
- Cloudflare Cron Triggers: scheduled jobs

## Important compatibility notes
The current backend uses FastAPI, SQLAlchemy async sessions, PostgreSQL-specific row-level security, asyncpg, Redis, background asyncio workers, and local OCR libraries. These cannot be copied directly into a Worker. Each feature must be ported and tested deliberately.

D1 is SQLite-compatible, not PostgreSQL. Tenant isolation must be enforced in every data-access path and tested before production use. The existing PostgreSQL RLS policy must not be assumed to carry over.

## Schema and migration investigation
- The main branch contains 67 Alembic revision files, numbered 0001 through 0067.
- The inspected latest chain is sequential: 0064 revises 0063, 0065 revises 0064, 0066 revises 0065, and 0067 revises 0066.
- Revision 0064 creates tenant-scoped attendance_records and indexes (tenant_id, staff_id, work_date).
- Revision 0065 creates tenant-scoped leave_requests and indexes (tenant_id, staff_id, start_date, end_date).
- Revision 0066 creates tenant-scoped payroll_entries, including LKR currency default, decimal salary/overtime/bonus/deduction fields, and a unique key on (tenant_id, staff_id, period_start, period_end).
- Revision 0067 adds the staff.self permission to the built-in cashier, waiter, and kitchen roles.
- Sales models confirm order_items and payments are child records whose tenant scope is inherited through orders; a D1 port must validate the parent order tenant on every read/write.
- Existing migration logic includes PostgreSQL-specific operations, including RLS, role grants/revokes, interval/date arithmetic, JSON casts, and PostgreSQL functions. The original migration scripts cannot simply be replayed against D1.
- The inspected orders migration has a unique (tenant_id, code) constraint and a (tenant_id, created_at) index. order_items has a parent-order relationship and an order_id index.
- backend/alembic/env.py builds migrations from Base.metadata and injects PostgreSQL RLS policy SQL for new tenant tables. That mechanism is PostgreSQL-specific and is not a D1 migration generator.

This is a partial migration audit, not yet a complete schema specification. Actual upgrade bodies have now been inspected for 0024–0047, 0048–0067 with gaps noted in the audit file; initial table-creation revisions and final ORM-vs-migration reconciliation remain. Do not fill migrations/0001_initial.sql until that work is complete.

## Status
- [x] Isolated cloudflare-migration branch created from main.
- [x] Worker/Hono project scaffold added.
- [x] D1, KV, and R2 binding placeholders added.
- [x] Root and health endpoints added.
- [x] Model registry and model-module inventory recorded.
- [x] Full Alembic revision directory enumerated (67 files).
- [x] Inspected the latest attendance, leave, payroll, and staff-permission revisions.
- [x] Inspected sales order and order-item schema details.
- [x] Enumerate and classify all 67 Alembic revisions in ALEMBIC_AUDIT.md.
- [x] Inventory route decorators across 23 backend API modules in API_ROUTE_INVENTORY.md.
- [x] Inspect all registered ORM model modules and record the proposed D1 tenant-isolation architecture in ARCHITECTURE_DECISION.md.
- [x] Replace scaffold wildcard CORS with an origin allowlist and add trace IDs/security response headers; runtime/typecheck verification is still pending.
- [x] Inspect actual Alembic upgrade bodies for revisions 0024–0025, 0028–0030, 0033–0034, 0041–0046, and 0048–0059; document added columns, foreign keys, defaults, data backfills, permission changes, and record-immutability rules (partial; remaining revisions and final ORM comparison still pending).
- [x] Inspect actual upgrade bodies for revisions 0026–0027, 0031–0032, 0035–0040, 0047, 0056, and 0060–0067; record table columns, defaults, constraints, indexes, and RLS behavior. Initial create revisions and final ORM-vs-migration comparison are still outstanding.
- [ ] Design and review D1 schema before migrating any data.
- [ ] Port authentication, password hashing, JWT, refresh tokens, and session revocation; see AUTH_PORT_DESIGN.md for verified compatibility constraints.
- [ ] Port tenant isolation and authorization checks.
- [x] Add initial read-only D1 tenant-scoped query primitives for tables with explicit tenant_id and child rows scoped through tenant-owned parents; add tests for bound tenant predicates, invalid tenant IDs, SQL identifier injection, tenant override rejection, and parent-tenant scoping. These helpers are not yet wired into auth middleware or feature routes.
- [ ] Port POS, inventory, orders, catalog, reports, kitchen, tables, CRM, taxes, offers, subscriptions, attendance, leave, payroll, and offline sync.
- [ ] Replace Redis-dependent flows with KV/Durable Objects/D1 as appropriate.
- [ ] Move file storage to R2.
- [ ] Replace or redesign OCR and background email workflows.
- [ ] Add automated tests and mobile integration tests.
- [ ] Deploy a staging Worker and verify before changing the app API URL.

## Safety rules
- Do not delete or rewrite the existing backend during migration.
- Do not point the production mobile app at this scaffold until all required routes and tests pass.
- Never commit secrets, production credentials, or database contents.
- Do not migrate or overwrite production data without a verified backup and reconciliation plan.

### Latest verified progress
- [x] Directly inspect and document email templates/logs, global tax presets/rates, tenant tax classes/rates, global subscription offers, product version history, attendance, leave, and payroll migration bodies.
- [x] Record payroll exact decimal precision, currency default, and unique staff-period key.
- [ ] Complete initial table-creation revision review and compare every final ORM model field against the full migration chain.


### Latest source review (additional)
- [x] Read all 13 ORM model modules directly and record the attendance updated_at schema drift for resolution.
- [x] Read auth/security, tenant routing, auth service, device sessions, offline sync, and POS settlement logic; document bcrypt compatibility, multi-business membership, session revocation, sync idempotency, and transactional stock/payment behavior.
- [ ] Inspect initial table-creation migration bodies and complete the final ORM-to-Alembic field/constraint reconciliation.
- [ ] Implement and test the Worker auth/session/repository layers; no feature route is considered ported yet.

- [x] Inspect initial table-creation upgrade bodies 0002–0023 and document baseline global, tenant, catalog, sales, inventory and platform tables.

### Worker implementation progress
- [x] Add BigInt-backed exact decimal helpers; reject excess precision and avoid JS Number arithmetic.
- [x] Add Vitest runner and unit tests for decimal behavior.
- [x] Add scaffold health, error response and trace-ID tests.
- [x] GitHub Actions run 49639661925 (commit deff5100dcbef7ef7eb3b26095b10c6726dc6280) completed successfully: dependency install, TypeScript typecheck, and scaffold/unit tests passed. This validates the scaffold only, not feature/API parity.
- [ ] Implement D1 schema only after final field/constraint reconciliation; initial SQL remains a placeholder.


### Latest verification (tenant query primitives)
- [x] Commit 0c677774b6fd7f35e02e6a2bcc1436bc9ceaf813 passed GitHub Actions run 49640660041: dependency installation, production dependency audit, TypeScript typecheck, and unit tests all succeeded.
- [x] Initial tenant-scoped D1 read helpers and their unit tests are present under src/lib/tenant-db.ts and src/lib/tenant-db.test.ts.
- [ ] Integrate these primitives only after verified authentication middleware supplies tenantId from the validated session; add tenant-safe write/update/delete helpers and cross-tenant mutation tests before any business route is considered ported.


## Current implementation status — consolidated PR #71 (2026-12-17)

This section supersedes the older scaffold-only checklist above where they conflict. It describes code present on `feat/cloudflare-cutover-completion-batch`; it does **not** certify production readiness.

### Code-level Worker routes now present
- [x] Business authentication/session validation, tenant membership checks, role permissions, refresh/logout/session lifecycle and password reset routes.
- [x] Catalog, inventory, orders/payments/KOT, customers, tables, kitchen, offline sync, public ordering and reports route families.
- [x] Business access/roles/staff/settings/modules, channels/brands, tax classes, offers and email-template administration.
- [x] Attendance, leave and payroll endpoints. Payroll monetary calculations use BigInt-backed minor units to avoid binary floating-point arithmetic.
- [x] Owner request workflow and owner-only watch report/timeline.
- [x] Platform business lifecycle, plans, subscription offers/requests, quote/renewal records, demo/development access, owner password reset, session controls, tax presets, jobs and audit routes.
- [x] Business subscription status/quote/payment request routes and configurable expiry enforcement.
- [x] Daily subscription-check Cron configured for 01:00 Asia/Colombo; manual platform trigger remains available.
- [x] Workers AI menu extraction, including the legacy single-image `/ai/upload-menu` response alias.
- [x] Tenant-prefixed authenticated R2 media upload/read/delete handlers; actual R2 binding and bucket provisioning remain outstanding.

### Current automated verification
Latest successful implementation-code CI run `50022887161` on commit `3dc2100df558991e178f9b0e497cfc92b507d116` passed D1 migration validation, production dependency audit, TypeScript typecheck, and unit tests. Documentation-only follow-up commits do not change the tested implementation. CI does not validate live Cloudflare bindings, PostgreSQL data transfer, provider delivery, or full client/server contract parity.

### Still incomplete — do not switch production
- [ ] Complete final ORM-vs-all-67-Alembic schema reconciliation, including every column, constraint, index, default, trigger/immutability rule and tenant relationship. The checked-in D1 schema must not be assumed equivalent just because its migration applies to SQLite.
- [ ] Implement and independently verify a repeatable PostgreSQL snapshot export → D1 import pipeline with parent-first ordering, exact decimal/JSON conversion, row-count checks, per-tenant checks, financial/inventory/loyalty/payroll reconciliation and orphan detection.
- [x] Add signed inbound aggregator/channel webhook intake with HMAC verification, tenant-scoped product/customer resolution, channel pricing, rate limiting and external-order idempotency.
- [ ] Complete prepaid aggregator invoice/payment/stock/loyalty/offer settlement parity and verify real-provider onboarding/webhooks.
- [ ] Complete frontend/mobile endpoint-by-endpoint contract tests. The production API URL remains unchanged.
- [ ] Wire transactional email events (receipts, welcome, loyalty, offer announcements and reminders) through a durable/retryable provider workflow, respecting customer marketing consent. Current email routes support template editing, preview, test send, logs, and online-order accepted/rejected notifications; durable retries and receipt/welcome/loyalty/offer/reminder event coverage remain incomplete.
- [ ] Provision and test the private R2 bucket, media bulk copy, retention, malware scanning and restore.
- [ ] Deploy an isolated staging Worker with staging-only D1/KV/R2/secrets, run smoke and cross-tenant tests, backup/restore and rollback rehearsal.
- [ ] Obtain owner approval before production data import, API-origin switch or production deployment.

The FastAPI/PostgreSQL backend remains the live system of record. No production database, credentials, live Worker deployment or mobile API-origin change has been performed by this PR.


### Aggregator webhook status (2026-12-17)
- [x] Add a tenant-scoped public Worker endpoint for signed aggregator order intake at `POST /api/v1/integrations/{channel}/orders/{tenant_id}`.
- [x] Verify the FastAPI-compatible HMAC-SHA256 signature over the raw request body, enforce request-size limits, and apply per-tenant/channel KV rate limits (fail closed if KV is unavailable).
- [x] Resolve products by tenant-scoped product ID, SKU/barcode or exact case-insensitive name; honor channel availability and explicit channel prices, match the FastAPI whole-rupee markup rounding, calculate commission, resolve/create a tenant customer by phone, and create an order, token and optional KOT when auto-accept is enabled.
- [x] Add a unique tenant/channel/external-order index for retry-safe duplicate detection and tests for signature, channel, prepaid guard and valid unpaid order intake.
- [ ] Prepaid aggregator orders are intentionally rejected until Worker invoice, payment, stock, loyalty and offer settlement is brought to parity. Send `prepaid:false` for supported unpaid intake. This is not full aggregator parity and must not be represented as such.
- [ ] External partner onboarding/credentials and real-provider end-to-end webhook tests remain required.
