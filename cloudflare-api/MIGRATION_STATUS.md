# Cloudflare migration status

**Last verified: 18 December 2026.** This file supersedes the earlier scaffold-only status notes below.

## Current state

The Cloudflare backend is implemented and deployed as an isolated staging environment. The active staging architecture is:

- Cloudflare Workers running the Hono API.
- Cloudflare D1 database: `bizsuit-staging-db`.
- Cloudflare KV for the current staging media/cache implementation.
- Staging Worker: `bizsuit-api-staging`.
- Staging API: `https://bizsuit-api-staging.melaniuthpala97.workers.dev/api/v1`.

The current staging media path uses KV. R2 is not a prerequisite for the verified staging workflow described here; any remaining R2 references in older design notes are target/future design unless a later implementation explicitly provisions and verifies it.

## Verified staging behaviour

The successful GitHub Actions staging run #30 (ID `50217961548`) verified:

- Registration and login.
- Product/category operations.
- Order creation and order updates.
- Cash payment and invoice flow.
- Media upload, download and delete through KV.
- Tenant-scoped media isolation.
- Staging test-data cleanup.
- Android APK and AAB generation after staging checks.

The generated Android artifacts point to staging. A successful staging test does not establish production readiness.

## Legacy backend

The Python/FastAPI/PostgreSQL/Redis implementation and its Alembic migration history remain in the repository. They are the legacy/local backend and the source track for production data migration. Do not delete or overwrite them during the Cloudflare migration.

## Production migration — not complete

The following must be completed and evidenced before production cutover:

1. Reconcile the complete ORM model/schema against all Alembic revisions and the D1 schema.
2. Build a repeatable PostgreSQL snapshot export and D1 import process.
3. Validate row counts, tenant ownership, parent/child references, exact monetary values, inventory, loyalty, attendance and payroll totals; detect orphans.
4. Take and verify backups; rehearse restore and rollback.
5. Complete mobile/API contract coverage and remaining provider/email workflows.
6. Deploy isolated production Worker/D1/KV resources and production-only secrets.
7. Run production-like smoke, tenant-isolation and financial reconciliation tests.
8. Obtain explicit owner approval before switching the production app API URL.

## Operational notes

- Do not use production credentials or data in staging.
- Do not commit secrets, tokens, exported customer data or database dumps.
- Password-reset email delivery requires the appropriate email provider configuration; staging email delivery is not assumed active unless its secrets are configured and a real delivery test passes.
- The current staging media implementation is KV-backed and intended for modest media usage; verify storage limits, retention and backup strategy before production-scale media workloads.

## Historical migration investigation

The remainder of this document records the original Alembic/schema investigation and earlier implementation milestones. Treat any old checklist or statement that the Worker is only a scaffold, that staging is not deployed, or that R2 is already the active staging media store as superseded by the current status above. Historical notes remain useful for understanding the migration rationale and outstanding schema reconciliation work.
