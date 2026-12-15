# D1 Architecture Decision Record

**Status:** Proposed baseline for the migration branch; review against the complete schema and tests before production use.

## Decision: one shared D1 database

Use one shared D1 database for the BIZsuit control plane and tenant business data. Every tenant-owned row must carry an explicit `tenant_id`, including records that currently inherit scope through a parent in PostgreSQL. This is the most practical fit for the free/cardless Cloudflare target and avoids attempting to create/manage one D1 database per business.

This is an architectural change from the current backend:
- `TenantConfig.db_url` and per-tenant PostgreSQL routing are not carried forward as live connection routing. Preserve the field only as migration metadata until legacy deployments are retired; never use it to connect a Worker to PostgreSQL.
- Global tables (for example `global_vendors`, `global_users`, `plans`, platform settings and platform audit logs) remain platform-scoped.
- Business tables are shared and always filtered by the authenticated `tenant_id`.
- The Worker derives tenant identity from a verified access token and a live membership/session check. It must never trust a tenant ID supplied only in request JSON, query parameters, or headers.
- Every repository method takes a tenant context explicitly. No unscoped tenant repository method is exposed to route handlers.

## Tenant-safe relational model

For each tenant-owned table:
1. Store `tenant_id TEXT NOT NULL` alongside the record ID.
2. Include tenant_id in unique constraints and lookup indexes where tenant identity is part of the logical key.
3. Use composite parent references such as `(tenant_id, parent_id)` to prevent a child row from referencing another tenant's parent. Parent tables need a matching unique key on `(tenant_id, id)`.
4. Include `tenant_id = ?` in every SELECT, UPDATE and DELETE predicate, even where the record ID is globally unique.
5. Validate that all referenced records (staff, products, locations, orders, customers, offers, etc.) belong to the same tenant before writes.
6. Test cross-tenant ID substitution against every child relationship and every write path.

Tables currently marked with PostgreSQL `child_rls` (notably product_variants, order_items, payments and tax_class_rates) must receive explicit tenant_id in the D1 design. Parent-inherited scope alone is not an acceptable replacement for RLS.

## Type mapping policy (subject to full migration reconciliation)

| Existing PostgreSQL concept | D1 representation |
|---|---|
| UUID | TEXT, canonical lowercase UUID string |
| Boolean | INTEGER constrained to 0/1 |
| JSON / JSONB | TEXT containing validated JSON |
| Numeric / Decimal | INTEGER minor units where currency arithmetic is required; otherwise canonical decimal TEXT with decimal-safe arithmetic |
| Date | TEXT in YYYY-MM-DD |
| DateTime | TEXT in normalized UTC ISO-8601 form |
| Time | TEXT in HH:MM:SS |
| String / Text | TEXT |
| Integer | INTEGER |

Do not use JavaScript floating-point arithmetic for money. Preserve precision and the source scale of every monetary field. Currency and decimal-scale policy must be configurable; LKR is the existing payroll default, not a global assumption for every tenant.

## Authentication and sessions

- Preserve the distinction between a global login (`global_users`) and tenant membership (`users` / TenantUser).
- Password hashes must remain compatible with existing accounts or have a secure, tested rehash-on-login migration. Do not silently invalidate existing passwords.
- Verify JWT signature, algorithm, issuer/audience policy, expiry and token type. Keep access and refresh token purposes separate.
- Validate the session ID, revocation state, global user active state, tenant status, membership active state, and tenant session version on protected requests.
- KV may accelerate revocation checks, but correctness-critical revocation and session-version state must be persisted in D1. Cache failures must not silently restore revoked access.
- Rate limits must be designed to avoid relying on eventually consistent KV for strict one-time or financial controls.

## Cloudflare service responsibilities

- **Workers + Hono:** HTTP routing, validation, authentication, authorization and orchestration.
- **D1:** authoritative relational data and transactional business operations.
- **KV:** disposable cache only; never the source of truth for stock, balances, payment state, one-time code consumption or tenant authorization.
- **R2:** images, documents and other binary uploads; store object keys and metadata in D1.
- **Cron Triggers:** scheduled subscription checks and cleanup. Make jobs idempotent and safe to retry.
- **Queues / Durable Objects:** evaluate for durable email delivery, long-running jobs, rate coordination, and concurrency-sensitive counters. Do not assume background work can run after a Worker response.

## Compatibility items that require explicit redesign

- PostgreSQL RLS, database roles and `SET LOCAL` tenant scope do not exist in D1.
- Dedicated per-tenant databases are replaced by shared D1 tenant partitioning.
- Redis locks, rate limits, password-reset codes and session revocation need D1/KV/DO-specific designs. Single-use codes and revocation must be atomic and persistent.
- FastAPI dependencies, Pydantic schemas, SQLAlchemy relationships and async sessions must be ported into explicit Hono middleware, validators and repositories.
- Email worker and subscription scheduler become Queue/Cron workflows.
- RapidOCR, pytesseract and local Tesseract/Sinhala language assets cannot be copied into a Worker unchanged. Preserve the feature in the scope and evaluate on-device or a separately hosted OCR service; do not remove OCR silently.
- Any region-specific GST/India assumptions need reconciliation with the intended country/currency/tax configuration model before porting.

## Release gates

No production data migration, DNS cutover, mobile API URL change, or main-branch merge until all are true:
- Every final ORM model and all 67 Alembic revisions are reconciled into a reviewed D1 schema.
- D1 schema migrations apply cleanly to a fresh database and upgrade fixture databases.
- Cross-tenant access tests cover every route, relation and mutation.
- Authentication compatibility tests cover existing password hashes, token refresh, logout, password reset and device revocation.
- POS transaction tests cover concurrent invoice/counter allocation, stock deduction, payment settlement, offline sync idempotency and append-only audit records.
- Route parity tests cover the existing mobile app's API contract.
- Staging deployment, backups, restore rehearsal and data reconciliation pass.

## Current scope boundary

This ADR records the proposed architecture; it does not claim that the schema, authentication, route port, OCR, email, or deployment is implemented. The empty initial SQL migration remains intentionally empty until schema reconciliation is complete.


## Implemented shared utilities and initial scaffold tests

- Added `src/lib/decimal.ts` with BigInt-backed scaled-decimal parsing, formatting, addition and comparison. It rejects excess precision rather than silently rounding. Callers must pass the scale defined by the specific field/currency contract.
- Added Vitest as a development dependency and a `test` script.
- Added unit tests for decimal exactness, negative values, large values, malformed input and precision rejection.
- Added Hono scaffold tests for D1 health success/degradation, structured 404 trace IDs and preservation of a valid supplied trace ID.

These are source additions only. The repository's CI/runtime has not yet installed dependencies or executed typecheck/tests in this environment; do not describe the tests as passing until they are run.
