# BIZsuit Cloudflare Migration

This is a separate migration workspace. The existing Python/FastAPI backend and the `main` branch remain unchanged.

## Target architecture

- Cloudflare Workers + Hono: HTTP API runtime
- Cloudflare D1: relational data
- Cloudflare KV: short-lived cache and rate-limit support where appropriate
- Cloudflare R2: uploaded files and images
- Cloudflare Cron Triggers: scheduled jobs

## Important compatibility notes

The current backend uses FastAPI, SQLAlchemy async sessions, PostgreSQL-specific row-level security, asyncpg, Redis, background asyncio workers, and local OCR libraries. These cannot be copied directly into a Worker. Each feature must be ported and tested deliberately.

D1 is SQLite-compatible, not PostgreSQL. Tenant isolation must be enforced in every data-access path and tested before production use. The existing PostgreSQL RLS policy must not be assumed to carry over.

## Status

- [x] Isolated `cloudflare-migration` branch created from `main`.
- [x] Worker/Hono project scaffold added.
- [x] D1, KV, and R2 binding placeholders added.
- [x] Root and health endpoints added.
- [ ] Inventory every existing API route, model, schema, permission, and migration.
- [ ] Design and review D1 schema before migrating any data.
- [ ] Port authentication, password hashing, JWT, refresh tokens, and session revocation.
- [ ] Port tenant isolation and authorization checks.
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
