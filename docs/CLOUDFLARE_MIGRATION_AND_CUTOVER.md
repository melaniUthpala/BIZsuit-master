# Cloudflare migration and cutover guide

**Current state — 18 December 2026:** Cloudflare is deployed for isolated staging and the Android review build. Production cutover is not complete.

## Current staging architecture

- Cloudflare Workers + Hono: API runtime.
- Cloudflare D1: staging relational database.
- Cloudflare KV: current staging media/cache implementation.
- Worker name: `bizsuit-api-staging`.
- Staging API: `https://bizsuit-api-staging.melaniuthpala97.workers.dev/api/v1`.

The staging workflow does not require the developer's PC, local Docker backend or Tailscale tunnel to remain online. The Android review build points to this staging API.

## Verified staging evidence

GitHub Actions run #30 (`50217961548`) passed staging checks for registration/login, catalog, order workflows, cash payment/invoice, KV media upload/download/delete and tenant-scoped media isolation, then generated the APK and AAB.

## Legacy system retained

The Python/FastAPI/PostgreSQL/Redis backend remains the legacy/local backend and production data source. Keep its migrations and source intact until the D1 schema/data migration, reconciliation and rollback are complete.

## Staging versus production

| Area | Staging | Production |
|---|---|---|
| Worker | `bizsuit-api-staging` | Not cut over |
| Database | `bizsuit-staging-db` | Separate production D1 required |
| Media/cache | KV staging namespace | Separate production KV/resources required |
| Mobile API | Staging URL | Existing production URL unchanged |
| Data | Staging/test data | Existing PostgreSQL data not yet migrated |
| Release | Review APK/AAB | Not approved |

## Production migration checklist

1. Reconcile all ORM fields, Alembic revisions, D1 columns, indexes, constraints and tenant relationships.
2. Implement repeatable PostgreSQL export and D1 import with deterministic ordering and exact decimal/JSON conversion.
3. Reconcile row counts and financial, inventory, loyalty, attendance and payroll totals per tenant.
4. Detect orphaned records and verify tenant isolation.
5. Plan legacy password-hash conversion/reset and session invalidation.
6. Configure and test email and external provider workflows.
7. Create production-only Cloudflare resources and secrets.
8. Verify backups and rehearse restore and rollback.
9. Obtain owner approval before changing the production app API URL.

## Media decision

KV is the verified staging media path for the current modest-size workflow. R2 appears in earlier target-design notes but must not be represented as currently provisioned or required by the staging test. Evaluate R2 separately if production media volume, object lifecycle or backup requirements exceed the KV design.

## Safety

Never migrate production data without a verified backup and reconciliation report. Never use staging credentials or data in production. Never remove the legacy backend until the rollback window is formally closed.
